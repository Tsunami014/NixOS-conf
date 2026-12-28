import { Plugin } from "@opencode/plugin/tui"

// Shown first, in this order, if the command exists. Edit to taste.
const USEFUL: Record<string, string> = {
  go: "Continue the reply (session-tools plugin)",
  "edit-last": "Fix the last reply in your editor (session-tools plugin)",
  undo: "Step back one of your messages",
  redo: "Reverse an undo",
  timeline: "Jump to an earlier message",
  fork: "Branch this session",
  btw: "Side question that stays out of the history",
  compact: "Summarize the session to free up context",
  new: "Start a fresh session",
  sessions: "Switch sessions",
  models: "Change model",
  export: "Save the session as Markdown",
}

const TIPS = [
  ["@", "Type @ in the prompt to mention a file"],
  ["!", "Start the prompt with ! to run a shell command"],
]

export default Plugin.define({
  id: "local.better-help",
  setup(context) {
    async function showHelp() {
      const commands = context.keymap.commands().filter((c) => c.id && c.title && c.id !== "help.show")
      const entry = (c: (typeof commands)[number], category: string, description?: string) => ({
        title: c.slash ? `/${c.slash.name}` : c.title!,
        description: description ?? c.description ?? (c.slash ? c.title : undefined),
        footer: context.keymap.shortcuts(c.id!)[0],
        category,
        value: { id: c.id!, hint: "" },
      })

      const useful = Object.entries(USEFUL).flatMap(([name, description]) => {
        const command = commands.find((c) => c.slash?.name === name)
        return command ? [entry(command, "Useful", description)] : []
      })
      const tips = TIPS.map(([title, description]) => ({
        title: title!,
        description,
        category: "Prompt tips",
        value: { id: "", hint: description! },
      }))
      const custom = (context.data.location.command.list(context.location) ?? []).map((c) => ({
        title: `/${c.name}`,
        description: c.description,
        category: "Project and custom commands",
        value: { id: "", hint: `Type /${c.name} in the prompt to run it` },
      }))
      const rest = commands
        .filter((c) => !(c.slash && c.slash.name in USEFUL))
        .sort((a, b) => (a.group ?? "Other").localeCompare(b.group ?? "Other"))
        .map((c) => entry(c, c.group ?? "Other"))

      const picked = context.ui.dialog.select({
        title: "Help",
        placeholder: "Search commands and shortcuts",
        options: [...useful, ...tips, ...custom, ...rest],
      })
      context.ui.dialog.set({ size: "large" })
      const choice = await picked
      if (!choice) return
      context.ui.dialog.clear()
      if (choice.id) context.keymap.dispatch(choice.id)
      else context.ui.toast.show({ message: choice.hint, variant: "info" })
    }

    context.ui.slot({
      append: "app",
      render() {
        context.keymap.layer(() => ({
          mode: "global",
          priority: 10, // take precedence over the built-in help.show
          commands: [
            {
              id: "help.show",
              title: "Help",
              group: "System",
              palette: true,
              slash: { name: "help" },
              run: () => void showHelp(),
            },
          ],
        }))
        return null
      },
    })
  },
})
