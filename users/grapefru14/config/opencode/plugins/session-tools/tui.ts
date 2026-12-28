import { Plugin } from "@opencode/plugin/tui"
import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

const CONTINUE_TEXT = "Continue from exactly where you left off."

// Same ID layout OpenCode uses: 12 hex chars of time + 14 random chars.
let counter = 0n
function newID(prefix: "ses" | "msg") {
  let value = BigInt(Date.now()) * 0x1000n + (++counter % 0x1000n)
  if (prefix === "ses") value = ~value // session IDs sort newest first
  const time = (value & 0xffffffffffffn).toString(16).padStart(12, "0")
  return `${prefix}_${time}${randomBytes(7).toString("hex")}`
}

export default Plugin.define({
  id: "local.session-tools",
  setup(context) {
    const toast = (message: string, variant: "info" | "success" | "warning" | "error" = "info") =>
      context.ui.toast.show({ message, variant })

    function idleSession() {
      const route = context.ui.router.current()
      if (route.type !== "session") return void toast("Open a session first", "warning")
      if (context.data.session.status(route.sessionID) === "running")
        return void toast("Wait for the reply to finish, or interrupt it", "warning")
      return route.sessionID
    }

    async function editInEditor(value: string) {
      const editor = process.env.VISUAL || process.env.EDITOR
      if (!editor) throw new Error("Set $VISUAL or $EDITOR first")
      const dir = await mkdtemp(path.join(tmpdir(), "oc-edit-"))
      const file = path.join(dir, "reply.md")
      try {
        await writeFile(file, value)
        await context.renderer.suspend()
        try {
          await new Promise<void>((resolve, reject) => {
            const [command, ...args] = editor.split(" ")
            const child = spawn(command!, [...args, file], { stdio: "inherit", shell: process.platform === "win32" })
            child.on("error", reject)
            child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`Editor exited with ${code}`))))
          })
        } finally {
          await context.renderer.resume()
        }
        return await readFile(file, "utf8")
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }

    async function editLast() {
      const sessionID = idleSession()
      if (!sessionID) return
      const data: any = await context.client.experimental.session.export({ sessionID })
      // Importing drops a staged /undo, which would bring the undone messages back.
      if (data.info.revert) return toast("You have a pending /undo. /redo it or send a message first", "warning")

      const hasText = (part: any) => part.type === "text" && part.text.trim()
      const message = data.messages.findLast((m: any) => m.type === "assistant" && m.content.some(hasText))
      if (!message) return toast("No assistant text to edit", "warning")
      const part = message.content.findLast(hasText)

      const edited = await editInEditor(part.text)
      const text = edited.replace(/\r?\n$/, "")
      if (!text.trim() || text === part.text.replace(/\r?\n$/, "")) return toast("No changes made")
      part.text = text
      delete part.native // provider data tied to the old text

      const id = newID("ses")
      const messages = data.messages.map((m: any) => ({ ...m, id: newID("msg") }))
      const title = `${data.info.title ?? "Session"} (edited)`
      await context.client.experimental.session.import({
        info: { ...data.info, id, title },
        messages,
        location: data.info.location,
      })
      await context.data.session.sync(id)
      context.ui.router.navigate({ type: "session", sessionID: id })
      toast("Saved as a copy. The original session is unchanged.", "success")
    }

    async function proceed() {
      const sessionID = idleSession()
      if (!sessionID) return
      await context.client.session.synthetic({
        sessionID,
        text: CONTINUE_TEXT,
        description: "Continue",
        resume: true,
      })
    }

    const guard = (run: () => Promise<unknown>) => async () => {
      try {
        await run()
      } catch (error: any) {
        toast(error?.message ?? String(error), "error")
      }
    }

    context.ui.slot({
      append: "app",
      render() {
        context.keymap.layer(() => ({
          mode: "global",
          commands: [
            {
              id: "local.edit-last",
              title: "Edit last assistant message",
              group: "Session",
              palette: true,
              slash: { name: "edit-last" },
              run: guard(editLast),
            },
            {
              id: "local.proceed",
              title: "Continue the reply",
              group: "Session",
              palette: true,
              slash: { name: "go" },
              run: guard(() => proceed()),
            },
          ],
        }))
        return null
      },
    })
  },
})
