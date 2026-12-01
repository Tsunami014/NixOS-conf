import { Plugin } from "@opencode/plugin"
import { appendFileSync } from "node:fs"
import {
  CFG,
  NUDGE,
  buildBrief,
  checkResearchInput,
  clip,
  countAssistantText,
  estimateTokens,
  lastReport,
  pruneMessages,
  reportOk,
} from "./lib.js"

// Agents this plugin manages.
const LOOP_AGENTS = new Set(["work"]) // gets finish + auto-continue + research
const PRUNE_AGENTS = new Set(["work", "helper"]) // old tool output is pruned for these
const NOTE_AGENTS = new Set(["work", "helper"]) // can call note
const OWN_TOOLS = ["finish", "note", "research"]

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (...a) => {
  if (!CFG.debug) return
  try {
    appendFileSync("/tmp/work-loop.log", `${new Date().toISOString()} ${a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")}\n`)
  } catch {}
}
const warn = (...a) => console.error("[work-loop]", ...a)

export default Plugin.define({
  id: "work-loop",
  async setup(ctx) {
    // ---- per-session state (memory only) ----
    const finished = new Set() // sessions where finish was called this turn
    const tracked = new Set() // work sessions that really have the finish tool
    const nudgeTimes = new Map() // sessionID -> [timestamps]
    const notes = new Map() // sessionID -> string[]
    const lastUser = new Map() // sessionID -> last real user text
    const prune = new Map() // sessionID -> { masked:Set }
    const researchCalls = new Map() // sessionID -> [timestamps]
    const researchCache = new Map() // sessionID -> Map(key -> report)

    const pruneState = (sid) => {
      if (!prune.has(sid)) prune.set(sid, { masked: new Set() })
      return prune.get(sid)
    }
    const recent = (map, sid, windowMs) => {
      const now = Date.now()
      const list = (map.get(sid) ?? []).filter((t) => now - t < windowMs)
      map.set(sid, list)
      return list
    }

    // ---------- tools ----------
    await ctx.tool.transform((editor) => {
      editor.add({
        name: "finish",
        description:
          "Call this when the task is done, blocked, or you need an answer only the user can give. Required before your final message. Not accepted without evidence.",
        input: {
          type: "object",
          properties: {
            status: { type: "string", enum: ["done", "blocked", "question"] },
            evidence: {
              type: "string",
              description:
                "done: the check you ran and its real result. blocked: what you tried, with exact errors. question: the choice only the user can make.",
            },
          },
          required: ["status", "evidence"],
          additionalProperties: false,
        },
        options: { codemode: false },
        execute: async (input, context) => {
          const status = String(input?.status ?? "")
          const evidence = String(input?.evidence ?? "").trim()
          if (!["done", "blocked", "question"].includes(status) || evidence.length < 15) {
            return {
              content:
                "Not accepted. Give status (done, blocked or question) and evidence: the check you ran and its real output, or what you tried with exact errors. Then call finish again, or keep working.",
            }
          }
          finished.add(context.sessionID)
          nudgeTimes.delete(context.sessionID)
          log("finish", context.sessionID, status)
          return { content: "Recorded. Now write your final message to the user. Plain text, no more tool calls." }
        },
      })

      editor.add({
        name: "note",
        description:
          "Save facts you will need later: exact paths, file:line, names, error text. One short line per fact. Old tool output is removed from your memory automatically; your notes are not.",
        input: {
          type: "object",
          properties: { facts: { type: "string", description: "The facts, one per line." } },
          required: ["facts"],
          additionalProperties: false,
        },
        options: { codemode: false },
        execute: async (input, context) => {
          const facts = String(input?.facts ?? "").trim()
          if (!facts) return { content: "Nothing to note." }
          const list = notes.get(context.sessionID) ?? []
          list.push(clip(facts, 600))
          notes.set(context.sessionID, list)
          return { content: "Noted." }
        },
      })

      editor.add({
        name: "research",
        description:
          "Ask a read-only investigator ONE specific question about files you already located. It reads in its own context and returns a short report with evidence, so your context stays small. Use it when answering would need reading more than 3 files or a long log. Not for finding things: locate with rg/ls first.",
        input: {
          type: "object",
          properties: {
            question: { type: "string", description: "One specific question." },
            where: { type: "string", description: "Exact paths to look in (files or folders you already found)." },
            known: { type: "string", description: "What you already tried or learned, with exact lines. Optional." },
          },
          required: ["question", "where"],
          additionalProperties: false,
        },
        options: { codemode: false },
        execute: async (input, context) => runResearch(input, context),
      })
    })

    // ---------- research (synchronous child session) ----------
    async function createChild(parentID, title) {
      let created
      try {
        created = await ctx.session.create({ title, parentID })
      } catch (e) {
        log("create with parentID failed", String(e))
        created = await ctx.session.create({ title })
      }
      const id = created?.id ?? created?.sessionID ?? created?.info?.id ?? created?.data?.id
      if (!id) throw new Error("session.create returned no id")
      return id
    }

    async function waitForReply(childID, deadline, prevCount) {
      await sleep(1000)
      while (Date.now() < deadline) {
        let waited = false
        await Promise.race([
          ctx.session.wait({ sessionID: childID }).then(() => (waited = true)),
          sleep(Math.max(1, deadline - Date.now())),
        ])
        const msgs = await ctx.session.context({ sessionID: childID })
        if (waited && countAssistantText(msgs) > prevCount) return { msgs, timedOut: false }
        await sleep(1000)
      }
      try {
        await ctx.session.interrupt({ sessionID: childID, resume: false })
      } catch {}
      return { msgs: await ctx.session.context({ sessionID: childID }), timedOut: true }
    }

    async function runResearch(input, context) {
      const sid = context.sessionID
      const bad = checkResearchInput(input ?? {})
      if (bad) return { content: bad }

      const key = `${input.question.trim().toLowerCase()}|${input.where.trim().toLowerCase()}`
      const cache = researchCache.get(sid) ?? new Map()
      researchCache.set(sid, cache)
      if (cache.has(key)) return { content: "Already answered. Report from before:\n" + cache.get(key) }

      const calls = recent(researchCalls, sid, CFG.researchWindowMs)
      if (calls.length >= CFG.researchMaxCalls)
        return { content: `Not run: ${CFG.researchMaxCalls} research calls already used recently. Work from the reports you have, or read the next file yourself.` }
      calls.push(Date.now())

      try {
        await context.progress?.({ status: "research: reading in a separate context" })
        const childID = await createChild(sid, `research: ${clip(input.question, 60)}`)
        await ctx.session.switchAgent({ sessionID: childID, agent: "helper" })
        const brief = buildBrief({
          question: input.question,
          where: input.where,
          known: input.known,
          userRequest: lastUser.get(sid),
          notes: notes.get(sid),
        })
        const deadline = Date.now() + CFG.researchTimeoutMs
        await ctx.session.prompt({ sessionID: childID, text: brief })
        let { msgs, timedOut } = await waitForReply(childID, deadline, 0)
        let report = lastReport(msgs)

        if (!timedOut && !reportOk(report)) {
          await ctx.session.prompt({
            sessionID: childID,
            text: "Your last message was not in the required shape. Reply now with ANSWER:, EVIDENCE:, CHECKED:, UNSURE: and nothing else. No tool calls.",
          })
          ;({ msgs, timedOut } = await waitForReply(childID, deadline, countAssistantText(msgs)))
          report = lastReport(msgs)
        }

        if (!report)
          return { content: `research ended without a report${timedOut ? " (timed out)" : ""}. Ask a narrower question or read the file yourself in small pieces. Child session: ${childID}` }
        const out = clip(report, CFG.reportMaxChars)
        const header = timedOut ? "PARTIAL (timed out) " : reportOk(report) ? "" : "UNSTRUCTURED "
        if (!timedOut && reportOk(report)) cache.set(key, out)
        return { content: `${header}research report:\n${out}\n\nThis is a claim. Confirm the key fact with one tool call of your own before relying on it.` }
      } catch (e) {
        warn("research failed:", e)
        return { content: `research is unavailable (${clip(String(e?.message ?? e), 200)}). Do the reading yourself in small pieces (rg -n, then sed -n 'A,Bp') and save facts with note.` }
      }
    }

    // ---------- hooks ----------
    await ctx.session.hook("prompt", (event) => {
      try {
        const sid = event.sessionID
        const text = event.prompt?.text
        if (sid && typeof text === "string" && text.trim()) {
          lastUser.set(sid, text)
          finished.delete(sid)
          nudgeTimes.delete(sid)
        }
      } catch (e) {
        log("prompt hook error", String(e))
      }
    })

    await ctx.session.hook("context", (event) => {
      try {
        const sid = event.sessionID
        const agent = event.agent

        // Show our tools only to the agents that should have them.
        for (const name of OWN_TOOLS) {
          const allowed = name === "note" ? NOTE_AGENTS.has(agent) : LOOP_AGENTS.has(agent)
          if (!allowed && event.tools) delete event.tools[name]
        }

        if (LOOP_AGENTS.has(agent)) {
          if (event.tools?.finish) tracked.add(sid)
          else {
            tracked.delete(sid)
            warn("finish tool is not visible to agent", agent, "- auto-continue is off for this session")
          }
        }

        if (PRUNE_AGENTS.has(agent) && Array.isArray(event.messages)) {
          const st = pruneState(sid)
          const before = CFG.debug ? estimateTokens(event.messages) : 0
          let copy
          try {
            copy = structuredClone(event.messages)
          } catch {
            copy = undefined
          }
          let changed = 0
          if (copy) {
            changed = pruneMessages(copy, st)
            if (changed) {
              try {
                event.messages = copy
              } catch {
                changed = pruneMessages(event.messages, st) // in place
              }
            }
          } else {
            changed = pruneMessages(event.messages, st)
          }
          if (CFG.debug) log("context", { agent, sid, tokensBefore: before, tokensAfter: estimateTokens(event.messages), pruned: changed, masked: st.masked.size })
        }
      } catch (e) {
        warn("context hook error:", e)
      }
    })

    // ---------- auto-continue ----------
    const abort = new AbortController()
    async function onIdle(sid) {
      if (!sid || !tracked.has(sid)) return
      if (finished.has(sid)) {
        finished.delete(sid)
        nudgeTimes.delete(sid)
        return
      }
      const times = recent(nudgeTimes, sid, CFG.nudgeWindowMs)
      if (times.length >= CFG.maxNudges) {
        warn(`auto-continue stopped after ${CFG.maxNudges} nudges in ${CFG.nudgeWindowMs / 60000} min for ${sid}`)
        return
      }
      times.push(Date.now())
      log("nudge", sid, times.length)
      await sleep(300)
      try {
        await ctx.session.synthetic({ sessionID: sid, text: NUDGE })
      } catch (e) {
        log("synthetic failed, using prompt", String(e))
        await ctx.session.prompt({ sessionID: sid, text: NUDGE })
      }
    }

    void (async () => {
      try {
        for await (const ev of ctx.event.subscribe({ signal: abort.signal })) {
          if (ev?.type !== "session.execution.succeeded") continue
          const sid = ev?.data?.sessionID ?? ev?.sessionID ?? ev?.properties?.sessionID
          onIdle(sid).catch((e) => warn("auto-continue error:", e))
        }
      } catch (e) {
        if (!abort.signal.aborted) warn("event stream ended:", e)
      }
    })()

    return () => abort.abort()
  },
})
