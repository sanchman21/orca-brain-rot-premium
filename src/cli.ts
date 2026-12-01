// The orca CLI, for what the plugin API has no method for: a tab of Orca's own browser, and its
// cookies. Every call is `orca <args> --json` and never throws.

import { execFile } from 'node:child_process'

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {})

/** `worktree` is the `--worktree` selector a command ran with, when ./tabs.ts chose it. */
export type CliAnswer = { ok: true; result: Obj; worktree?: string } | { ok: false; reason: string }
export type Cli = (args: string[], timeoutMs?: number) => Promise<CliAnswer>

/**
 * The worker's environment with the Windows profile folders filled in (Orca starts its worker
 * without APPDATA, which the CLI needs to find the running Orca), less what would make a
 * Node-based program load something else.
 */
export function cliEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out = { ...env }
  const profile = out.USERPROFILE
  if (profile) {
    const base = profile.replace(/[\\/]+$/, '')
    if (!out.APPDATA) out.APPDATA = `${base}\\AppData\\Roaming`
    if (!out.LOCALAPPDATA) out.LOCALAPPDATA = `${base}\\AppData\\Local`
  }
  for (const key of Object.keys(out)) if (/^(NODE_OPTIONS|ELECTRON_RUN_AS_NODE|ELECTRON_NO_ATTACH_CONSOLE)$/i.test(key)) delete out[key]
  return out
}

/**
 * The orca executables to try, the one Orca named first. The worker runs as Orca's own binary
 * (`execPath`), and each platform ships the CLI in a different place beside it:
 *   - macOS:   Orca.app/Contents/MacOS/Orca -> Orca.app/Contents/Resources/bin/orca
 *   - Windows: <install>\Orca.exe           -> <install>\resources\bin\orca.exe
 *   - Linux:   <install>/orca               -> <install>/resources/bin/orca, or ~/.local/bin/orca
 * Then `orca` on PATH, for a CLI the person registered themselves.
 */
export function orcaBins(env: NodeJS.ProcessEnv, execPath: string, platform: NodeJS.Platform = process.platform): string[] {
  const out: string[] = []
  const add = (bin: string | undefined) => {
    if (bin && !out.includes(bin)) out.push(bin)
  }
  add(env.ORCA_CLI_COMMAND)
  if (platform === 'darwin') {
    const app = execPath.match(/^(.*\.app)\/Contents\/MacOS\/[^/]+$/i)
    if (app) add(`${app[1]}/Contents/Resources/bin/orca`)
  } else if (platform === 'win32') {
    const dir = execPath.match(/^(.*)[\\/]orca\.exe$/i)
    if (dir) add(`${dir[1]}/resources/bin/orca.exe`)
    const local = cliEnv(env).LOCALAPPDATA
    if (local) add(`${local.replace(/[\\/]+$/, '')}/Programs/orca/resources/bin/orca.exe`)
  } else {
    const dir = execPath.match(/^(.*)\/orca$/i)
    if (dir) add(`${dir[1]}/resources/bin/orca`)
    if (env.HOME) add(`${env.HOME.replace(/\/+$/, '')}/.local/bin/orca`)
  }
  add('orca')
  return out
}

export function parseJson(text: string): unknown {
  const t = text.trim()
  try {
    return JSON.parse(t)
  } catch {
    const start = t.indexOf('{')
    if (start <= 0) return undefined
    try {
      return JSON.parse(t.slice(start))
    } catch {
      return undefined
    }
  }
}

type Run = (bin: string, args: string[], timeoutMs: number) => Promise<{ code: number; stdout: string; stderr: string }>

const realRun: Run = (bin, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true, encoding: 'utf8', env: cliEnv(process.env) }, (err, stdout, stderr) => {
      if (err === null) return resolve({ code: 0, stdout, stderr })
      const e = err as NodeJS.ErrnoException & { killed?: boolean; code?: unknown }
      if (e.killed === true) return reject(new Error('timed out'))
      if (typeof e.code === 'number') return resolve({ code: e.code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
      reject(err)
    })
  })

export function cliOf(bins: string[], run: Run = realRun): Cli {
  return async (args, timeoutMs = 20_000) => {
    let last: CliAnswer = { ok: false, reason: 'the orca CLI was not found' }
    for (const bin of bins) {
      let out
      try {
        out = await run(bin, [...args, '--json'], timeoutMs)
      } catch (err) {
        last = { ok: false, reason: /timed out/i.test(String(err)) ? 'the orca CLI timed out' : 'the orca CLI could not run' }
        continue
      }
      const body = parseJson(out.stdout) ?? parseJson(out.stderr)
      if (body !== null && typeof body === 'object') {
        const b = obj(body)
        if (out.code === 0 && b.ok !== false) return { ok: true, result: obj(b.result) }
        const e = obj(b.error)
        return { ok: false, reason: String(e.message || e.code || `exit ${out.code}`).slice(0, 300) }
      }
      last = { ok: false, reason: (out.stderr || out.stdout || `exit ${out.code}`).trim().slice(0, 300) }
    }
    return last
  }
}
