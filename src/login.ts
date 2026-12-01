// Signing in to Substack, once, in a tab of Orca's own browser.
//
// The panel can't show a sign-in page, and the plugin API has no browser, so the worker opens
// substack.com's sign-in page in an Orca browser tab and brings it forward. The person signs in
// there as they would anywhere (email link, password or Google), or is already signed in. Every few
// seconds the worker reads that tab's cookies for https://substack.com through the orca CLI; once
// Substack's session cookie (`substack.sid`) is there it is kept in Orca's encrypted plugin
// secrets, never in storage or a file, and the tab is closed. Signing out forgets the plugin's
// copy; the session in Orca's browser stays until the person signs out of Substack there.
//
// The wait always ends. Orca reads a tab's cookies through the page itself, one command at a time
// per tab, and answers "did not finish loading" (after half a minute or more) while the page is
// busy. A read the worker gives up on still runs in Orca, so reads are never stacked: the next look
// starts only once the last one answered. A closed tab is noticed from the tab list of the
// workspace it opened in (never every workspace's tabs), which does not wait on any page, or else
// from a cookie read that finds the page gone; and after GIVE_UP_MS the wait stops. Whenever it
// stops without a session the panel is back on Sign in.

import type { BrpLogin } from 'orca'
import type { Cli } from './cli.ts'

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {})

export const COOKIE_SECRET = 'substackCookie'
export const SIGN_IN_URL = 'https://substack.com/sign-in?redirect=%2Fhome'
/** The only site whose cookies the sign-in reads. */
export const COOKIE_URL = 'https://substack.com'
export const POLL_MS = 3000
const FIRST_MS = 1500
/** How long the tab list may take. */
const LIST_MS = 12_000
/** How long a cookie read may take: Orca gives up on a busy page after about 35 seconds. */
const READ_MS = 45_000
/** The backstop: the wait stops this long after the tab opened. */
export const GIVE_UP_MS = 2 * 60_000

export const NOTE_WAITING = 'Sign in to Substack in the browser tab that just opened. This panel picks it up by itself.'
export const NOTE_CLOSED = "Sign-in didn't finish: the tab was closed. Try again."
export const NOTE_TIMEOUT = "Sign-in didn't finish in time. Try again."
export const NOTE_NO_TAB = 'Orca would not open a browser tab for the sign-in. Open a workspace and try again.'

export type Secrets = {
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<unknown>
  delete(key: string): Promise<unknown>
}

/** The Cookie header for Substack out of a cookie list, or null when it holds no session. */
export function cookieHeader(cookies: unknown): string | null {
  const list = Array.isArray(cookies) ? cookies.map(obj) : []
  const named = (name: string) => list.find(c => c.name === name && /(^|\.)substack\.com$/i.test(String(c.domain ?? '').replace(/^\./, '')))
  const sid = named('substack.sid')
  if (!sid || typeof sid.value !== 'string' || sid.value === '') return null
  const parts = [`substack.sid=${sid.value}`]
  const lli = named('substack.lli')
  if (lli && typeof lli.value === 'string') parts.push(`substack.lli=${lli.value}`)
  return parts.join('; ')
}

/** Whether a CLI failure says the tab is gone. */
export function tabGone(reason: string): boolean {
  return /not.?found|no (such )?tab|closed|browser_tab_not_found/i.test(reason)
}

/** Whether Orca's tab list still holds the page: true, false, or null when the list is unknown. */
export function listed(result: Obj, pageId: string): boolean | null {
  const tabs = result.tabs
  if (!Array.isArray(tabs)) return null
  return tabs.some(t => obj(t).browserPageId === pageId)
}

export class Login {
  state: BrpLogin = { state: 'out', who: null, note: null }
  private memo: string | null | undefined
  private pageId: string | null = null
  /** The `--worktree` selector the sign-in tab opened in, when known. */
  private worktree: string | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private startedAt = 0
  /** Bumped whenever a wait starts or stops, so a look that finishes late changes nothing. */
  private run = 0
  private listing = false
  private reading = false
  private lastReason: string | null = null

  constructor(
    private readonly deps: {
      cli: Cli
      secrets: Secrets
      post: (state: BrpLogin) => void
      log: (message: string) => void
      now?: () => number
      /** False leaves the polling to the caller (tests call check() themselves). */
      poll?: boolean
    },
  ) {}

  private now() {
    return (this.deps.now ?? Date.now)()
  }

  private set(next: BrpLogin) {
    this.state = next
    this.deps.post(next)
  }

  /** The kept session cookie, or null when signed out. */
  async cookie(): Promise<string | null> {
    if (this.memo === undefined) {
      const v = await this.deps.secrets.get(COOKIE_SECRET).catch(() => null)
      this.memo = typeof v === 'string' && v !== '' ? v : null
      if (this.memo && this.state.state === 'out') this.state = { state: 'in', who: null, note: null }
    }
    return this.memo
  }

  /** The person's name, once Substack has said it. */
  named(who: string | null) {
    if (who && this.state.state === 'in' && this.state.who !== who) this.set({ ...this.state, who })
  }

  async status(): Promise<BrpLogin> {
    await this.cookie()
    // a wait past its backstop ends here too, should its timer have been lost
    if (this.state.state === 'waiting' && this.now() - this.startedAt > GIVE_UP_MS) this.fail(NOTE_TIMEOUT, 'timed out')
    return this.state
  }

  /**
   * Opens the sign-in tab, or brings the open one forward. Pressing it again while waiting never
   * leaves the person stuck: a tab Orca can no longer switch to is replaced by a new one.
   */
  async start(): Promise<BrpLogin> {
    if (this.state.state === 'waiting' && this.pageId) {
      const page = this.pageId
      const back = await this.deps.cli(['tab', 'switch', '--page', page, '--focus'], 15_000)
      if (back.ok && this.state.state === 'waiting' && this.pageId === page) {
        void this.check()
        return this.state
      }
      this.deps.log(`brain-rot-premium: the sign-in tab is gone (${back.ok ? 'replaced' : back.reason}); opening a new one`)
      this.stop()
    }
    const run = ++this.run
    const made = await this.deps.cli(['tab', 'create', '--url', SIGN_IN_URL, '--worktree', 'active', '--focus'], 30_000)
    if (run !== this.run) return this.state
    const id = made.ok ? String(made.result.browserPageId ?? obj(made.result.tab).browserPageId ?? '') : ''
    if (!id) {
      this.deps.log(`brain-rot-premium: opening the sign-in tab failed: ${made.ok ? 'no page id' : made.reason}`)
      this.set({ state: 'out', who: null, note: NOTE_NO_TAB })
      return this.state
    }
    this.pageId = id
    this.worktree = made.ok ? (made.worktree ?? null) : null
    this.startedAt = this.now()
    this.lastReason = null
    this.set({ state: 'waiting', who: null, note: NOTE_WAITING })
    this.schedule(FIRST_MS)
    return this.state
  }

  private schedule(ms = POLL_MS) {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (this.deps.poll === false) return
    this.timer = setTimeout(() => void this.check(), ms)
  }

  /**
   * One beat of the wait; public for tests. The next beat is set first, so nothing here can end
   * the wait by accident. Each beat asks the tab list of the tab's own workspace whether the tab
   * is still open (fast, so a closed tab ends the wait at once) and reads its cookies, unless the
   * last read is still running.
   */
  async check(): Promise<void> {
    if (this.state.state !== 'waiting' || !this.pageId) return
    if (this.now() - this.startedAt > GIVE_UP_MS) return this.fail(NOTE_TIMEOUT, 'timed out')
    const run = this.run
    const page = this.pageId
    const worktree = this.worktree
    this.schedule()
    await Promise.all([this.watch(run, page, worktree), this.read(run, page)])
  }

  private live(run: number) {
    return run === this.run && this.state.state === 'waiting'
  }

  /** Only the tab's own workspace is listed; with that unknown, the cookie read notices a closed tab. */
  private async watch(run: number, page: string, worktree: string | null) {
    if (this.listing || !worktree) return
    this.listing = true
    try {
      const tabs = await this.deps.cli(['tab', 'list', '--worktree', worktree], LIST_MS)
      if (this.live(run) && tabs.ok && listed(tabs.result, page) === false) this.fail(NOTE_CLOSED, 'tab closed')
    } catch (err) {
      this.deps.log(`brain-rot-premium: listing the browser tabs failed: ${err}`)
    } finally {
      this.listing = false
    }
  }

  private async read(run: number, page: string) {
    if (this.reading) return
    this.reading = true
    try {
      // only the cookies https://substack.com would get; cookieHeader() still keeps only Substack's
      // session, should an Orca that ignores `--url` answer with the page's other cookies too
      const got = await this.deps.cli(['cookie', 'get', '--page', page, '--url', COOKIE_URL], READ_MS)
      if (!this.live(run)) return
      const header = got.ok ? cookieHeader(got.result.cookies) : null
      if (header) return await this.finish(run, page, header)
      if (!got.ok && tabGone(got.reason)) return this.fail(NOTE_CLOSED, 'tab closed')
      if (!got.ok && got.reason !== this.lastReason) {
        this.lastReason = got.reason
        this.deps.log(`brain-rot-premium: reading the sign-in tab's cookies failed, trying again: ${got.reason}`)
      }
    } catch (err) {
      this.deps.log(`brain-rot-premium: reading the sign-in tab's cookies failed: ${err}`)
    } finally {
      this.reading = false
    }
  }

  private async finish(run: number, page: string, header: string) {
    try {
      await this.deps.secrets.set(COOKIE_SECRET, header)
    } catch (err) {
      this.deps.log(`brain-rot-premium: keeping the session failed: ${err}`)
      if (!this.live(run)) return
      this.stop()
      this.set({ state: 'out', who: null, note: 'Orca would not keep the session in its encrypted secrets. Re-approve the plugin and try again.' })
      return
    }
    this.memo = header
    void this.deps.cli(['tab', 'close', '--page', page], 15_000)
    this.stop()
    this.set({ state: 'in', who: null, note: null })
  }

  private fail(note: string, why: string) {
    this.deps.log(`brain-rot-premium: sign-in stopped waiting: ${why}`)
    this.stop()
    this.set({ state: 'out', who: null, note })
  }

  private stop() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.pageId = null
    this.worktree = null
    this.run++
  }

  async logout(note: string | null = null): Promise<BrpLogin> {
    this.stop()
    await this.deps.secrets.delete(COOKIE_SECRET).catch(() => null)
    this.memo = null
    this.set({ state: 'out', who: null, note })
    return this.state
  }

  dispose() {
    this.stop()
  }
}
