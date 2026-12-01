import { Plugin } from "@opencode/plugin"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { ensureDir, readState, writeState } from "./shared"

const KINDS = ["context", "compaction"] as const // add "generate" if you want it too
const TOP = 15

const tok = (c: number) => Math.round(c / 4)
const size = (v: unknown): number => {
  if (typeof v === "string") return v.length
  try {
    return JSON.stringify(v)?.length ?? 0
  } catch {
    return 0
  }
}

// Readable renderer: real newlines instead of "\n" escapes.
function body(v: unknown, ind: string): string {
  if (typeof v === "string") return v.split("\n").map((l) => ind + l).join("\n")
  if (v && typeof v === "object") {
    const entries = Array.isArray(v) ? v.map((x, i) => [`[${i}]`, x] as const) : Object.entries(v)
    return entries
      .map(([k, x]) => {
        if (typeof x === "string" && !x.includes("\n")) return `${ind}${k}: ${x}`
        if (x && typeof x === "object") return `${ind}${k}:\n${body(x, ind + "  ")}`
        if (typeof x === "string") return `${ind}${k}:\n${body(x, ind + "  ")}`
        return `${ind}${k}: ${String(x)}`
      })
      .join("\n")
  }
  return ind + String(v)
}

const partLabel = (x: any) =>
  [x?.type ?? x?.role, x?.tool ?? x?.name ?? x?.toolName].filter(Boolean).join(":") || "item"

export default Plugin.define({
  id: "prompt-logger",
  async setup(ctx) {
    // Every launch starts OFF, unless OPENCODE_PROMPT_LOG=1 or the plugin option { enabled: true }.
    const startOn = process.env.OPENCODE_PROMPT_LOG === "1" || ctx.options?.enabled === true
    await writeState({ enabled: startOn })

    let seq = 0

    async function log(kind: string, event: any) {
      const st = await readState()
      if (!st.enabled) return
      try {
        const dir = await ensureDir(st)
        const n = ++seq
        const system: any[] = event.system ?? []
        const messages: any[] = event.messages ?? []
        const tools = Object.entries<any>(event.tools ?? {})

        const rows: { label: string; chars: number }[] = []
        system.forEach((s, i) => rows.push({ label: `system[${i}]`, chars: size(s?.text ?? s) }))
        tools.forEach(([name, t]) => rows.push({ label: `tool-schema:${name}`, chars: size(t) }))
        messages.forEach((m, i) => {
          const role = m?.role ?? m?.type ?? "msg"
          const items = Array.isArray(m?.content) ? m.content : Array.isArray(m?.parts) ? m.parts : undefined
          if (items) items.forEach((p: any, j: number) => rows.push({ label: `msg[${i}] ${role} / ${partLabel(p)} #${j}`, chars: size(p) }))
          else rows.push({ label: `msg[${i}] ${role}`, chars: size(m) })
        })

        const sysChars = system.reduce((a, s) => a + size(s?.text ?? s), 0)
        const toolChars = tools.reduce((a, [, t]) => a + size(t), 0)
        const msgChars = messages.reduce((a, m) => a + size(m), 0)
        const total = sysChars + toolChars + msgChars
        const top = [...rows].sort((a, b) => b.chars - a.chars).slice(0, TOP)

        const summary = [
          `Request #${n} (${kind}) ${new Date().toISOString()}`,
          `model: ${event.model?.providerID ?? "?"}/${event.model?.id ?? "?"}  agent: ${event.agent ?? "-"}`,
          `TOTAL ~${total} chars (~${tok(total)} tokens)`,
          `  system:   ${sysChars} chars (~${tok(sysChars)} tok, ${system.length} parts)`,
          `  tools:    ${toolChars} chars (~${tok(toolChars)} tok, ${tools.length} tools)`,
          `  messages: ${msgChars} chars (~${tok(msgChars)} tok, ${messages.length} msgs)`,
          "",
          `Top ${TOP} biggest items:`,
          ...top.map(
            (r, i) =>
              `${String(i + 1).padStart(2)}. ${String(r.chars).padStart(8)} chars (~${String(tok(r.chars)).padStart(6)} tok, ${total ? ((r.chars / total) * 100).toFixed(1) : 0}%)  ${r.label}`,
          ),
        ].join("\n")

        const sorted = [...rows].sort((a, b) => b.chars - a.chars)
        const json = JSON.stringify({
          request: n,
          kind,
          model: `${event.model?.providerID ?? "?"}/${event.model?.id ?? "?"}`,
          total,
          system: sysChars,
          tools: toolChars,
          messages: msgChars,
          counts: { system: system.length, tools: tools.length, messages: messages.length },
          rows: sorted.slice(0, 60),
          text: summary,
        })

        const full = [
          summary,
          "\n" + "=".repeat(80) + "\nSYSTEM\n" + "=".repeat(80),
          ...system.map((s, i) => `\n--- system[${i}] ---\n${typeof s?.text === "string" ? s.text : body(s, "")}`),
          "\n" + "=".repeat(80) + "\nTOOL SCHEMAS\n" + "=".repeat(80),
          ...tools.map(([name, t]) => `\n--- ${name} ---\n${body(t, "")}`),
          "\n" + "=".repeat(80) + "\nMESSAGES\n" + "=".repeat(80),
          ...messages.map((m, i) => `\n--- msg[${i}] ---\n${body(m, "")}`),
          "",
        ].join("\n")

        const id = String(n).padStart(4, "0")
        await Promise.all([
          writeFile(join(dir, "latest.txt"), full),
          writeFile(join(dir, "latest-summary.txt"), summary),
          writeFile(join(dir, "latest.json"), json),
          writeFile(join(dir, `request-${id}-${kind}.txt`), full),
        ])
      } catch (err) {
        console.error("[prompt-logger] failed:", err)
      }
    }

    for (const kind of KINDS) {
      await ctx.session.hook(kind, (event: any) => log(kind, event))
    }
  },
})
