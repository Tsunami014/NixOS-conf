import { access, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

export const ROOT = join(tmpdir(), "opencode-prompt-log")
const STATE = join(ROOT, "state.json")

export type State = { enabled: boolean; dir?: string }

export async function readState(): Promise<State> {
  try {
    return JSON.parse(await readFile(STATE, "utf8"))
  } catch {
    return { enabled: false }
  }
}

export async function writeState(s: State) {
  await mkdir(ROOT, { recursive: true })
  await writeFile(STATE, JSON.stringify(s))
}

// Creates the temp log dir on first use and remembers it in the state file.
export async function ensureDir(s: State): Promise<string> {
  if (s.dir) {
    try {
      await access(s.dir)
      return s.dir
    } catch {}
  }
  await mkdir(ROOT, { recursive: true })
  s.dir = await mkdtemp(join(ROOT, "run-"))
  await writeState(s)
  return s.dir
}

export const whereText = (dir: string) =>
  [
    `Directory:    ${dir}`,
    `Full prompt:  ${dir}/latest.txt`,
    `Summary:      ${dir}/latest-summary.txt`,
    `History:      ${dir}/request-NNNN-<kind>.txt`,
    ``,
    `View it:      less ${dir}/latest.txt`,
    `Newest dir from any terminal:`,
    `  ls -dt ${ROOT}/run-* | head -1`,
  ].join("\n")
