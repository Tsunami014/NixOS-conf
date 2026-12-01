import { Plugin, usePlugin } from "@opencode/plugin/tui"
import { For } from "solid-js"
import { spawn } from "node:child_process"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { ensureDir, readState, ROOT, writeState } from "./shared"

type Summary = {
  request: number
  kind: string
  model: string
  total: number
  system: number
  tools: number
  messages: number
  counts: { system: number; tools: number; messages: number }
  rows: { label: string; chars: number }[]
  text: string
}

const tok = (chars: number) => Math.round(chars / 4)
const fmt = (n: number) => n.toLocaleString("en-US")
const short = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s)

type PaneProps = {
  title: string
  lines: string[]
  copyAll: string
  copyPath?: string
  copy: (text: string, what: string) => void
}

// Big scrollable pane. Keys: y = copy everything, p = copy the path, arrows/PgUp/PgDn = scroll, Esc = close.
function Pane(props: PaneProps) {
  const ctx = usePlugin()
  const termHeight = ((ctx.renderer as any)?.height as number | undefined) ?? 36
  const height = Math.max(8, Math.min(props.lines.length + 1, termHeight - 10))

  ctx.keymap.layer(() => ({
    mode: "global",
    priority: 100,
    commands: [
      { id: "prompt-log.copy-all", bind: "y", run: () => props.copy(props.copyAll, "everything") },
      ...(props.copyPath
        ? [{ id: "prompt-log.copy-path", bind: "p", run: () => props.copy(props.copyPath!, "path") }]
        : []),
    ],
  }))

  return (
    <box flexDirection="column" padding={1} gap={1}>
      <text fg={ctx.theme.text.base}>{props.title}</text>
      <scrollbox focused height={height}>
        <For each={props.lines}>{(line) => <text fg={ctx.theme.text.base}>{line || " "}</text>}</For>
      </scrollbox>
      <text fg={ctx.theme.text.base}>
        {`y = copy everything${props.copyPath ? "   p = copy path" : ""}   ↑/↓ PgUp/PgDn = scroll   Esc = close`}
      </text>
    </box>
  )
}

export default Plugin.define({
  id: "prompt-logger.tui",
  setup(context) {
    const toast = (message: string, variant: "info" | "success" = "info", duration = 4000) =>
      context.ui.toast.show({ title: "Prompt log", message, variant, duration })

    // Clipboard: native tool first, then terminal OSC52 as a fallback.
    async function copyText(text: string): Promise<boolean> {
      const cmds: string[][] =
        process.platform === "darwin"
          ? [["pbcopy"]]
          : process.platform === "win32"
            ? [["clip"]]
            : [["wl-copy"], ["xclip", "-selection", "clipboard"], ["xsel", "--clipboard", "--input"], ["clip.exe"]]
      for (const [cmd, ...args] of cmds) {
        const ok = await new Promise<boolean>((resolve) => {
          try {
            const p = spawn(cmd, args, { stdio: ["pipe", "ignore", "ignore"] })
            p.on("error", () => resolve(false))
            p.on("close", (code) => resolve(code === 0))
            p.stdin.on("error", () => {})
            p.stdin.end(text)
          } catch {
            resolve(false)
          }
        })
        if (ok) return true
      }
      try {
        const fn = (context.renderer as any)?.copyToClipboardOSC52
        if (typeof fn === "function") {
          fn.call(context.renderer, text)
          return true
        }
      } catch {}
      return false
    }

    const doCopy = async (text: string, what: string) => {
      const ok = await copyText(text)
      toast(ok ? `Copied ${what}` : "Copy failed: no clipboard tool found (install wl-clipboard/xclip, or use an OSC52 terminal)", ok ? "success" : "info")
    }

    function openPane(p: Omit<PaneProps, "copy">): Promise<void> {
      return new Promise<void>((resolve) => {
        context.ui.dialog.show(
          () => <Pane {...p} copy={doCopy} />,
          () => resolve(), // fires when the pane closes (Esc)
        )
        // `set` must come after `show`; showing resets the size.
        context.ui.dialog.set({ size: "xlarge", centered: true })
      })
    }

    // Fallback list view (picker): ctrl+y copies the highlighted row without closing; no "current" marker.
    async function listView(title: string, lines: string[], copyAll: string) {
      await context.ui.dialog.select({
        title: `${title}   ctrl+y = copy row, ctrl+k = copy all`,
        options: lines.filter((l) => l.trim()).map((l) => ({ title: l, value: l })),
        actions: [
          { bind: "ctrl+y", title: "Copy row", onTrigger: (v: string) => void doCopy(v.trim(), short(v.trim(), 50)) },
          { bind: "ctrl+k", title: "Copy all", side: "right", selection: "none", onTrigger: () => void doCopy(copyAll, "everything") },
        ],
      })
    }

    async function loadSummary() {
      const st = await readState()
      if (!st.dir) return undefined
      try {
        const s: Summary = JSON.parse(await readFile(join(st.dir, "latest.json"), "utf8"))
        return { s, dir: st.dir }
      } catch {
        return undefined
      }
    }

    function summaryLines(s: Summary, dir: string): string[] {
      const pct = (c: number) => (s.total ? (c / s.total) * 100 : 0)
      const bar = (c: number) => {
        const n = Math.round((pct(c) / 100) * 20)
        return "█".repeat(n) + "░".repeat(20 - n)
      }
      const row = (name: string, c: number, note = "") =>
        `${name.padEnd(12)} ${("~" + fmt(tok(c))).padStart(9)} tok  ${pct(c).toFixed(1).padStart(5)}%  ${bar(c)}  ${note}`
      return [
        `Request #${s.request} (${s.kind})   ${s.model}`,
        "",
        row("TOTAL", s.total),
        row("  system", s.system, `${s.counts.system} parts`),
        row("  tools", s.tools, `${s.counts.tools} tool schemas`),
        row("  messages", s.messages, `${s.counts.messages} messages`),
        "",
        "BIGGEST ITEMS (largest first)",
        `${"tokens".padStart(10)}  ${"share".padStart(6)}  item`,
        ...s.rows.map((r) => `${("~" + fmt(tok(r.chars))).padStart(10)}  ${pct(r.chars).toFixed(1).padStart(5)}%  ${r.label}`),
        "",
        `Full prompt: ${dir}/latest.txt`,
      ]
    }

    async function summaryView(asList = false) {
      const got = await loadSummary()
      if (!got) return void toast("Nothing logged yet. Turn logging on and send a prompt first.")
      const lines = summaryLines(got.s, got.dir)
      const all = lines.join("\n")
      if (asList) return listView(`Last request: ~${fmt(tok(got.s.total))} tokens`, lines, all)
      await openPane({
        title: `Last request: ~${fmt(tok(got.s.total))} tokens`,
        lines,
        copyAll: all,
        copyPath: `${got.dir}/latest.txt`,
      })
    }

    async function whereView() {
      const st = await readState()
      const dir = await ensureDir(st)
      const dirSlash = `${dir}/`
      const lines = [
        `Directory:    ${dirSlash}`,
        `Full prompt:  ${dir}/latest.txt`,
        `Summary:      ${dir}/latest-summary.txt`,
        `JSON:         ${dir}/latest.json`,
        `History:      ${dir}/request-NNNN-<kind>.txt`,
        "",
        "Read it in a terminal:",
        `  less ${dir}/latest.txt`,
        "",
        "Find the newest log dir later:",
        `  ls -dt ${ROOT}/run-*/ | head -1`,
      ]
      await openPane({ title: "Prompt log location", lines, copyAll: lines.join("\n"), copyPath: dirSlash })
    }

    async function setEnabled(on: boolean, showLocation = false) {
      const st = await readState()
      st.enabled = on
      await writeState(st)
      if (on) {
        await ensureDir(st)
        toast("Logging ON. Your next request will be logged.", "success")
        if (showLocation) await whereView()
      } else {
        toast("Logging OFF")
      }
    }

    async function menu() {
      for (;;) {
        const st = await readState()
        const v = await context.ui.dialog.select({
          title: `Prompt log is ${st.enabled ? "ON" : "OFF"}`,
          options: [
            { value: "toggle", title: st.enabled ? "Turn logging OFF" : "Turn logging ON" },
            { value: "summary", title: "Size breakdown of the last request" },
            { value: "where", title: "Where are the logs? (paths)" },
          ],
        })
        if (v === undefined) return // Esc on the menu itself closes everything
        if (v === "toggle") await setEnabled(!st.enabled)
        else if (v === "summary") await summaryView()
        else if (v === "where") await whereView()
      }
    }

    async function handle(arg: string) {
      const a = arg.trim().toLowerCase()
      if (a === "on") return setEnabled(true, true)
      if (a === "off") return setEnabled(false)
      if (a === "where" || a === "path") return whereView()
      if (a === "summary" || a === "last") return summaryView()
      if (a === "list") return summaryView(true)
      return menu()
    }

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "prompt-log",
          title: "Prompt log: toggle / show location",
          group: "Prompt log",
          palette: true,
          slash: { name: "prompt-log", arguments: true },
          run: async (input: unknown) => handle(typeof input === "string" ? input : ""),
        },
      ],
    }))

    // After each finished request while logging is on: a longer-lived toast with the size.
    const stop = context.data.on("session.execution.succeeded", async () => {
      const got = await loadSummary()
      const st = await readState()
      if (!got || !st.enabled) return
      const { s } = got
      toast(`~${fmt(tok(s.total))} tokens (system ${fmt(tok(s.system))}, tools ${fmt(tok(s.tools))}, messages ${fmt(tok(s.messages))}). /prompt-log summary for details`, "info", 10000)
    })
    return () => stop()
  },
})
