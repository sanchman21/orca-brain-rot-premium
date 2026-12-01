// Which workspace a new browser tab opens in. The orca CLI's `--worktree active` means "the
// workspace holding the current directory", and a worker runs from Orca's own install folder,
// which is in no workspace. So before a command that names `active` runs, it is pointed at the
// workspace Orca has focused, as the host API's `workspace.readContext` says. That is all
// `workspace:read` is used for: the plugin never lists the other workspaces.

import type { Cli, CliAnswer } from './cli.ts'

/** The focused workspace, by the id `workspace.readContext` gives. */
export type Workspace = { id: string }

/**
 * The `--worktree` selector for a workspace id: `identity:` and `folder:` ids are selectors as
 * they are, and a raw `<repo>::<path>` id is named with `id:`. Null for an id the CLI can't take.
 */
export function selectorOf(ws: Workspace): string | null {
  if (ws.id.startsWith('identity:') || ws.id.startsWith('folder:')) return ws.id
  if (ws.id.includes('::')) return `id:${ws.id}`
  return null
}

/**
 * The CLI, with `--worktree active` replaced by the focused workspace's selector, then `active`
 * itself when none is focused or it fails. An answer that ran in the focused workspace says
 * which (`worktree`), so a later command can stay in that workspace.
 */
export function inFocused(cli: Cli, focused: () => Promise<Workspace | null>): Cli {
  return async (args, timeoutMs) => {
    const at = args.indexOf('--worktree')
    if (at < 0 || args[at + 1] !== 'active') return cli(args, timeoutMs)
    const ws = await focused().catch(() => null)
    const selector = ws ? selectorOf(ws) : null
    let last: CliAnswer | null = null
    if (selector) {
      const next = [...args]
      next[at + 1] = selector
      last = await cli(next, timeoutMs)
      if (last.ok) return { ...last, worktree: selector }
    }
    const fallback = await cli(args, timeoutMs)
    return fallback.ok || !last ? fallback : last
  }
}
