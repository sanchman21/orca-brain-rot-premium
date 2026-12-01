import type { BrpLogin } from 'orca'
import { assert, test } from 'orca/testing'
import type { Cli, CliAnswer } from '../src/cli.ts'
import { COOKIE_SECRET, COOKIE_URL, cookieHeader, GIVE_UP_MS, listed, Login, NOTE_CLOSED, NOTE_TIMEOUT, tabGone } from '../src/login.ts'

test('the session cookie is found among the tab cookies', () => {
  assert.equal(cookieHeader([{ name: 'substack.lli', value: '0', domain: '.substack.com' }]), null)
  assert.equal(
    cookieHeader([
      { name: 'visit_id', value: 'v', domain: '.substack.com' },
      { name: 'substack.sid', value: 's%3Aabc', domain: '.substack.com' },
      { name: 'substack.lli', value: '1', domain: '.substack.com' },
    ]),
    'substack.sid=s%3Aabc; substack.lli=1',
  )
  // a cookie of the same name from another site is not Substack's
  assert.equal(cookieHeader([{ name: 'substack.sid', value: 'x', domain: 'evil.example' }]), null)
})

test('a failure that says the tab is gone is told apart from a slow page', () => {
  assert.equal(tabGone('Browser page 832985a4 was not found'), true)
  assert.equal(tabGone('browser_tab_not_found'), true)
  assert.equal(tabGone('The browser page did not finish loading. Try reloading it.'), false)
  assert.equal(tabGone('the orca CLI timed out'), false)
})

test("Orca's tab list says whether the page is still open", () => {
  assert.equal(listed({ tabs: [{ browserPageId: 'a' }] }, 'a'), true)
  assert.equal(listed({ tabs: [{ browserPageId: 'b' }] }, 'a'), false)
  assert.equal(listed({}, 'a'), null)
})

const SID = [{ name: 'substack.sid', value: 'abc', domain: '.substack.com' }]

/** The workspace the fake CLI says each sign-in tab opened in, as ./tabs.ts reports it. */
const WS = 'identity:local:w1'

/**
 * A fake orca CLI. `cookies` answers each cookie read in turn (a list, or a failure reason);
 * `open` holds the pages Orca's tab list still shows. `workspace` false opens tabs in no known
 * workspace (none was focused).
 */
function rig(cookies: (unknown[] | string)[] = [], workspace = true) {
  const calls: string[][] = []
  const secrets = new Map<string, string>()
  const posts: BrpLogin[] = []
  const logs: string[] = []
  const open = new Set<string>()
  let pages = 0
  let clock = 1_000_000
  let switchOk = true
  let listOk = true
  let hold: Promise<void> | null = null
  const cli: Cli = async (args): Promise<CliAnswer> => {
    calls.push(args)
    if (args[0] === 'tab' && args[1] === 'create') {
      const id = `page-${++pages}`
      open.add(id)
      return workspace ? { ok: true, result: { browserPageId: id }, worktree: WS } : { ok: true, result: { browserPageId: id } }
    }
    if (args[0] === 'tab' && args[1] === 'list') {
      return listOk ? { ok: true, result: { tabs: [...open].map(browserPageId => ({ browserPageId })) } } : { ok: false, reason: 'the orca CLI timed out' }
    }
    if (args[0] === 'tab' && args[1] === 'switch') {
      return switchOk && open.has(args[3]) ? { ok: true, result: {} } : { ok: false, reason: `Browser page ${args[3]} was not found` }
    }
    if (args[0] === 'tab' && args[1] === 'close') {
      open.delete(args[3])
      return { ok: true, result: {} }
    }
    if (args[0] === 'cookie') {
      if (hold) await hold
      if (!open.has(args[3])) return { ok: false, reason: `Browser page ${args[3]} was not found` }
      const next = cookies.shift() ?? []
      return typeof next === 'string' ? { ok: false, reason: next } : { ok: true, result: { cookies: next } }
    }
    return { ok: true, result: {} }
  }
  const login = new Login({
    cli,
    secrets: { get: async k => secrets.get(k) ?? null, set: async (k, v) => void secrets.set(k, v), delete: async k => void secrets.delete(k) },
    post: s => posts.push(s),
    log: m => logs.push(m),
    now: () => clock,
    poll: false,
  })
  return {
    login,
    calls,
    secrets,
    posts,
    logs,
    open,
    tick: (ms: number) => void (clock += ms),
    failSwitch: () => void (switchOk = false),
    failList: () => void (listOk = false),
    /** Holds every cookie read until the returned function is called. */
    holdCookies: () => {
      let release: () => void = () => {}
      hold = new Promise<void>(res => (release = res))
      return () => {
        hold = null
        release()
      }
    },
    created: () => calls.filter(c => c[0] === 'tab' && c[1] === 'create').length,
    lists: () => calls.filter(c => c[0] === 'tab' && c[1] === 'list'),
  }
}

test('waiting -> signed in: the tab cookies are kept in secrets and the tab is closed', async () => {
  const r = rig([[], SID])
  const started = await r.login.start()
  assert.equal(started.state, 'waiting')
  assert.deepEqual(r.calls[0].slice(0, 3), ['tab', 'create', '--url'])
  assert.ok(r.calls[0].includes('--focus'))
  await r.login.check()
  assert.equal(r.login.state.state, 'waiting')
  await r.login.check()
  assert.equal(r.login.state.state, 'in')
  assert.equal(r.secrets.get(COOKIE_SECRET), 'substack.sid=abc')
  assert.ok(r.calls.some(c => c[0] === 'tab' && c[1] === 'close'))
  assert.equal(await r.login.cookie(), 'substack.sid=abc')
  assert.equal(r.posts.at(-1)?.state, 'in')
})

test('already signed in on Substack: the first look finishes the sign-in', async () => {
  const r = rig([SID])
  await r.login.start()
  await r.login.check()
  assert.equal(r.login.state.state, 'in')
  assert.equal(r.secrets.get(COOKIE_SECRET), 'substack.sid=abc')
})

test('a page that will not finish loading keeps the wait going, then a later look signs in', async () => {
  const slow = 'The browser page did not finish loading. Try reloading it.'
  const r = rig([slow, 'the orca CLI timed out', slow, SID])
  await r.login.start()
  for (let i = 0; i < 3; i++) await r.login.check()
  assert.equal(r.login.state.state, 'waiting')
  await r.login.check()
  assert.equal(r.login.state.state, 'in')
  // a failing read is logged, so a stuck wait shows in `orca plugin logs`
  assert.ok(r.logs.some(l => l.includes('did not finish loading')))
})

test('waiting -> tab closed -> Sign in again opens a new tab', async () => {
  // the closed tab shows in Orca's tab list, so no cookie read is spent on it
  const r = rig([[], SID])
  await r.login.start()
  await r.login.check()
  r.open.delete('page-1') // the person closes the tab
  await r.login.check()
  assert.equal(r.login.state.state, 'out')
  assert.equal(r.login.state.note, NOTE_CLOSED)
  assert.equal(r.posts.at(-1)?.state, 'out')
  // an ended wait does nothing more
  await r.login.check()
  assert.equal(r.login.state.state, 'out')

  const again = await r.login.start()
  assert.equal(again.state, 'waiting')
  assert.equal(r.created(), 2)
  await r.login.check()
  assert.equal(r.login.state.state, 'in')
})

test('closing the tab ends the wait at once, even while a cookie read hangs', async () => {
  const r = rig([[]])
  await r.login.start()
  const release = r.holdCookies()
  const hung = r.login.check()
  await new Promise(res => setTimeout(res, 0))
  r.open.delete('page-1')
  await r.login.check()
  assert.equal(r.login.state.state, 'out')
  assert.equal(r.login.state.note, NOTE_CLOSED)
  // the hung read was not stacked on: only one ever went to Orca
  assert.equal(r.calls.filter(c => c[0] === 'cookie').length, 1)
  release()
  await hung
  assert.equal(r.login.state.state, 'out')
  assert.equal((await r.login.start()).state, 'waiting')
})

test('a closed tab is noticed from the cookie read when the tab list cannot be had', async () => {
  const r = rig([])
  await r.login.start()
  r.open.delete('page-1')
  r.failList()
  await r.login.check()
  assert.equal(r.login.state.state, 'out')
  assert.equal(r.login.state.note, NOTE_CLOSED)
})

test('waiting -> timeout: the wait stops after two minutes and Sign in works again', async () => {
  assert.equal(GIVE_UP_MS, 2 * 60_000)
  const r = rig([])
  await r.login.start()
  await r.login.check()
  assert.equal(r.login.state.state, 'waiting')
  r.tick(GIVE_UP_MS - 1000)
  await r.login.check()
  assert.equal(r.login.state.state, 'waiting')
  r.tick(1001)
  await r.login.check()
  assert.equal(r.login.state.state, 'out')
  assert.equal(r.login.state.note, NOTE_TIMEOUT)
  assert.equal((await r.login.start()).state, 'waiting')
  assert.equal(r.created(), 2)
})

test('the timeout holds even when no look runs: status ends the wait', async () => {
  const r = rig([])
  await r.login.start()
  r.tick(GIVE_UP_MS + 1)
  const s = await r.login.status()
  assert.equal(s.state, 'out')
  assert.equal(s.note, NOTE_TIMEOUT)
})

test('Sign in while waiting brings the tab back, or opens a new one when it is gone', async () => {
  const r = rig([])
  await r.login.start()
  assert.equal((await r.login.start()).state, 'waiting')
  assert.equal(r.created(), 1)
  assert.ok(r.calls.some(c => c[0] === 'tab' && c[1] === 'switch'))

  r.open.delete('page-1')
  r.failSwitch()
  const again = await r.login.start()
  assert.equal(again.state, 'waiting')
  assert.equal(r.created(), 2)
})

test('a look that finishes after the wait ended changes nothing', async () => {
  const r = rig([SID])
  await r.login.start()
  const release = r.holdCookies()
  const pending = r.login.check()
  await new Promise(res => setTimeout(res, 0))
  await r.login.logout()
  release()
  await pending
  assert.equal(r.login.state.state, 'out')
  assert.equal(r.secrets.has(COOKIE_SECRET), false)
})

test("the sign-in reads only substack.com's cookies, and lists only its own workspace's tabs", async () => {
  const r = rig([[], SID])
  await r.login.start()
  await r.login.check()
  await r.login.check()
  assert.equal(r.login.state.state, 'in')
  for (const c of r.calls.filter(c => c[0] === 'cookie')) assert.deepEqual(c.slice(4), ['--url', COOKIE_URL])
  assert.ok(r.lists().length > 0)
  for (const c of r.lists()) assert.deepEqual(c, ['tab', 'list', '--worktree', WS])
})

test('with the workspace unknown, no tab list is read and a closed tab is noticed from the cookie read', async () => {
  const r = rig([[]], false)
  await r.login.start()
  await r.login.check()
  assert.equal(r.login.state.state, 'waiting')
  r.open.delete('page-1')
  await r.login.check()
  assert.equal(r.login.state.state, 'out')
  assert.equal(r.login.state.note, NOTE_CLOSED)
  assert.equal(r.lists().length, 0)
})

test('signing out forgets the cookie', async () => {
  const r = rig([])
  r.secrets.set(COOKIE_SECRET, 'substack.sid=abc')
  assert.equal((await r.login.status()).state, 'in')
  await r.login.logout()
  assert.equal(r.secrets.has(COOKIE_SECRET), false)
  assert.equal(await r.login.cookie(), null)
})
