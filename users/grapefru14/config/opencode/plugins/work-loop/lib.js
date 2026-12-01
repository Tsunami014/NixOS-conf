// Pure helpers for the work-loop plugin. No opencode imports, so they can be tested with plain node.

const env = (k, d) => {
  const v = Number(process.env[k])
  return Number.isFinite(v) && v > 0 ? v : d
}

export const CFG = {
  // Start pruning old tool output when the message history passes this many tokens (estimate: chars / 4).
  // Set it below your real context window (Ollama num_ctx) and below the point where the model gets slow.
  maxTokens: env("WORKLOOP_MAX_CONTEXT_TOKENS", 12000),
  // Never prune the newest N tool results.
  keepRecent: env("WORKLOOP_KEEP_RECENT", 3),
  // Tool results smaller than this are not worth pruning.
  smallChars: env("WORKLOOP_SMALL_CHARS", 400),
  // Auto-continue: max nudges per rolling window.
  maxNudges: env("WORKLOOP_MAX_NUDGES", 12),
  nudgeWindowMs: env("WORKLOOP_NUDGE_WINDOW_MIN", 20) * 60_000,
  // research tool
  researchTimeoutMs: env("WORKLOOP_RESEARCH_TIMEOUT_S", 240) * 1000,
  researchMaxCalls: env("WORKLOOP_RESEARCH_MAX_CALLS", 4),
  researchWindowMs: env("WORKLOOP_RESEARCH_WINDOW_MIN", 10) * 60_000,
  reportMaxChars: 4500,
  debug: process.env.WORKLOOP_DEBUG === "1",
}

export const clip = (s, n) => {
  s = String(s ?? "")
  return s.length > n ? s.slice(0, n - 1) + "…" : s
}

const asArray = (v) => (Array.isArray(v) ? v : [])

// ---------- message access (defensive: the exact message shape is not documented) ----------

export const roleOf = (m) => String(m?.role ?? m?.type ?? m?.info?.role ?? "")
export const partsOf = (m) => {
  const c = asArray(m?.content)
  return c.length ? c : asArray(m?.parts)
}

export function textOf(m) {
  if (typeof m === "string") return m
  if (typeof m?.text === "string") return m.text
  if (typeof m?.content === "string") return m.content
  return partsOf(m)
    .filter((p) => p && p.type === "text" && typeof p.text === "string")
    .map((p) => p.text)
    .join("\n")
}

export const lastTextOf = (messages, role) => {
  for (let i = asArray(messages).length - 1; i >= 0; i--) {
    const m = messages[i]
    if (roleOf(m) !== role) continue
    const t = textOf(m).trim()
    if (t) return t
  }
  return ""
}

// The newest assistant text that looks like a report; else the newest assistant text.
export function lastReport(messages) {
  const list = asArray(messages)
  let fallback = ""
  for (let i = list.length - 1; i >= 0; i--) {
    if (roleOf(list[i]) !== "assistant") continue
    const t = textOf(list[i]).trim()
    if (!t) continue
    if (reportOk(t)) return t
    if (!fallback) fallback = t
  }
  return fallback
}

export const reportOk = (t) => /ANSWER:/.test(t) && /EVIDENCE:/.test(t) && /CHECKED:/.test(t)

export const countAssistantText = (messages) =>
  asArray(messages).filter((m) => roleOf(m) === "assistant" && textOf(m).trim()).length

// ---------- pruning of old tool output ----------

const STUB_MARK = "[removed to save space:"

// Finds where a tool part keeps its output. Handles the shapes seen in OpenCode 2 and AI-SDK style parts.
function outputRef(p) {
  if (!p || typeof p !== "object") return null
  const t = String(p.type ?? "")
  const isTool = t === "tool" || t === "tool-result" || t === "tool_result" || /^tool-/.test(t)
  if (!isTool || t === "tool-call") return null
  const st = p.state
  if (st && typeof st === "object") {
    if (Array.isArray(st.content)) return { holder: st, key: "content", array: true }
    if (typeof st.output === "string") return { holder: st, key: "output" }
  }
  if (typeof p.output === "string") return { holder: p, key: "output" }
  if (typeof p.result === "string") return { holder: p, key: "result" }
  if (Array.isArray(p.content) && t.includes("result")) return { holder: p, key: "content", array: true }
  return null
}

const outSize = (ref) => {
  const v = ref.holder[ref.key]
  if (ref.array) return v.reduce((n, b) => n + (typeof b?.text === "string" ? b.text.length : JSON.stringify(b ?? "").length), 0)
  return String(v ?? "").length
}

const isStubbed = (ref) => {
  const v = ref.holder[ref.key]
  const s = ref.array ? (typeof v[0]?.text === "string" ? v[0].text : "") : String(v ?? "")
  return s.startsWith(STUB_MARK)
}

function describe(p) {
  const t = String(p.type ?? "")
  const name = p.name ?? p.tool ?? p.toolName ?? t.replace(/^tool-/, "")
  const input = p.state?.input ?? p.input ?? p.args ?? {}
  let brief = ""
  if (input && typeof input === "object") {
    for (const k of ["command", "filePath", "path", "pattern", "query", "url", "prompt"]) {
      if (typeof input[k] === "string" && input[k]) {
        brief = input[k]
        break
      }
    }
  }
  return `${name}${brief ? " " + clip(brief.replace(/\s+/g, " "), 80) : ""}`
}

function setStub(ref, p, size) {
  const text =
    `${STUB_MARK} ${describe(p)} (${size} chars). ` +
    `Facts you saved with note are still above. Re-run a narrow command (rg -n, sed -n 'A,Bp') only if you need more.]`
  ref.holder[ref.key] = ref.array ? [{ type: "text", text }] : text
}

const idOf = (p, m, mi, pi) => p.id ?? p.callID ?? p.callId ?? p.toolCallId ?? `${m?.id ?? mi}:${pi}`

export const estimateTokens = (messages) => {
  try {
    return Math.round(JSON.stringify(messages).length / 4)
  } catch {
    return 0
  }
}

// Replaces old tool output with a one-line stub. Prefix-stable: once a result is pruned it stays pruned,
// and pruning only happens in batches when the history passes maxTokens, so the model's KV/prompt cache
// is rebuilt once per batch instead of on every step.
export function pruneMessages(messages, state, cfg = CFG) {
  const refs = []
  asArray(messages).forEach((m, mi) =>
    partsOf(m).forEach((p, pi) => {
      const ref = outputRef(p)
      if (!ref) return
      refs.push({ p, ref, key: idOf(p, m, mi, pi), size: outSize(ref) })
    }),
  )
  let changed = 0
  const apply = (r) => {
    if (isStubbed(r.ref)) return
    setStub(r.ref, r.p, r.size)
    changed++
  }
  for (const r of refs) if (state.masked.has(r.key)) apply(r)

  if (estimateTokens(messages) > cfg.maxTokens) {
    const tail = new Set(refs.slice(-cfg.keepRecent).map((r) => r.key))
    for (const r of refs) {
      if (tail.has(r.key) || state.masked.has(r.key) || r.size < cfg.smallChars || isStubbed(r.ref)) continue
      state.masked.add(r.key)
      apply(r)
    }
  }
  return changed
}

// ---------- research brief ----------

const PATHISH = /(^|[\s,;(])(~\/|\/|\.\.?\/)[^\s,;)]+/

export function checkResearchInput({ question, where }) {
  if (typeof question !== "string" || question.trim().length < 15)
    return "Not run: `question` must be one specific question (15+ characters)."
  if (typeof where !== "string" || !PATHISH.test(where))
    return "Not run: `where` must contain at least one exact path (a file or folder you already found). Find it yourself first with rg or ls, then call research."
  return null
}

export function buildBrief({ question, where, known, userRequest, notes }) {
  return [
    "You are `helper`, a read-only investigator launched by another AI agent. No human reads this; write plain facts.",
    userRequest ? `The user's original request to that agent:\n${clip(userRequest, 1200)}` : "",
    notes?.length ? `Facts the agent already recorded:\n${notes.slice(-12).map((n) => "- " + clip(n, 300)).join("\n")}` : "",
    `Question: ${question.trim()}`,
    `Where to look: ${where.trim()}`,
    known ? `Already tried or known: ${clip(known, 800)}` : "",
    "Start inside Where; widen only if it has nothing. Answer only the Question.",
    "Reply in exactly this shape, under 30 lines, and nothing else:\nANSWER: one or two lines (or NOT FOUND)\nEVIDENCE: path:line plus the exact lines quoted\nCHECKED: every place and command you tried\nUNSURE: anything you could not verify",
  ]
    .filter(Boolean)
    .join("\n\n")
}

export const NUDGE =
  "[auto-continue] Your last message ended without a tool call and without calling `finish`. " +
  "If the task is complete, blocked, or needs the user's answer: call `finish` now. " +
  "Otherwise make the next tool call now. Do not write what you are about to do; do it."
