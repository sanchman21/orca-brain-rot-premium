// Brain Rot Premium's worker. Orca starts it when the panel first asks and transpiles this file as
// it loads: no build step. The panel has no network, so everything Substack goes through here:
//   - src/substack/: Substack's endpoints (api.ts) and RSS (rss.ts), behind one polite fetcher;
//   - src/login.ts: the one-time sign-in in a tab of Orca's browser, kept in encrypted secrets;
//   - src/recs.ts: For You made here from the reading history, when Substack's own is not to be had;
//   - src/service.ts: what each tab asks for.
// Nothing here depends on the workspace or chat on screen: the panel is the same everywhere.
import type { BrpCard, BrpPostRef, BrpPub } from 'orca'
import type { OrcaWorkerApi } from 'orca/worker'
import { cliOf, orcaBins } from './cli.ts'
import { Images } from './images.ts'
import { Login } from './login.ts'
import { Service } from './service.ts'
import { isHome, originOf } from './substack/api.ts'
import { Polite } from './substack/http.ts'
import { inFocused } from './tabs.ts'

const bad = (message: string) => Object.assign(new Error(message), { code: 'invalid_params' })

function cardOf(v: unknown): BrpCard {
  const c = v as BrpCard
  if (!c || typeof c !== 'object' || typeof c.key !== 'string' || typeof c.url !== 'string' || !c.pub || typeof c.pub.base !== 'string') throw bad('not a post')
  return c
}

function pubOf(v: unknown): BrpPub {
  const p = v as BrpPub
  if (!p || typeof p !== 'object' || typeof p.base !== 'string' || typeof p.name !== 'string' || !/^https:\/\//.test(p.base)) throw bad('not a newsletter')
  return p
}

const id = (v: unknown, what: string): number => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) throw bad(`not a ${what}`)
  return v
}

/** Where a post's likes and comments live. `home` gets the session cookie, so it must be a *.substack.com address. */
export function refOf(v: unknown): BrpPostRef {
  const r = v as BrpPostRef
  if (!r || typeof r !== 'object' || typeof r.url !== 'string' || typeof r.base !== 'string') throw bad('not a post')
  if (originOf(r.base) !== r.base || !r.base.startsWith('https://')) throw bad('not a post')
  if (r.home !== null && !isHome(r.home)) throw bad('not a Substack address')
  return { url: webUrl(r.url), base: r.base, home: r.home, postId: id(r.postId, 'post'), pubId: r.pubId === null ? null : id(r.pubId, 'newsletter') }
}

function webUrl(v: unknown): string {
  const s = String(v ?? '')
  try {
    const u = new URL(s)
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString()
  } catch {
    // below
  }
  throw bad('not a web address')
}

let stop: (() => void) | null = null

export default function activate(orca: OrcaWorkerApi): void {
  const log = (message: string) => orca.log(message)
  // `workspace:read` is only for this: the focused workspace's id, so tabs open where the person is
  const cli = inFocused(cliOf(orcaBins(process.env, process.execPath)), async () => {
    const ctx = await orca.host.call('workspace.readContext', {})
    return ctx?.workspaceId ? { id: ctx.workspaceId } : null
  })
  const http = new Polite()
  const login = new Login({
    cli,
    secrets: orca.secrets,
    post: state => orca.panels.post('brp.login', state),
    log,
  })
  stop = () => login.dispose()
  const service = new Service(http, orca.storage as never, login, log)
  const images = new Images()

  // Each answer is plain JSON; a failure lands in `orca plugin logs` before the panel sees it.
  const handle = <I>(name: string, run: (input: I) => unknown) =>
    orca.panels.handle(name as never, (async (input: I) => {
      try {
        return JSON.parse(JSON.stringify(await run(input)))
      } catch (err) {
        log(`brain-rot-premium: ${name} failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`)
        throw err
      }
    }) as never)

  handle<{ refresh?: boolean; more?: boolean } | undefined>('brp.foryou', input => service.forYou(input?.refresh === true, input?.more === true))
  handle('brp.categories', async () => ({ categories: await service.categories() }))
  handle<{ categoryId: number; mode?: string; refresh?: boolean; more?: boolean }>('brp.explore', ({ categoryId, mode, refresh, more }) => {
    if (!Number.isInteger(categoryId) || categoryId <= 0) throw bad('no such category')
    return service.explore(categoryId, { mode: mode === 'top' ? 'top' : 'trending', refresh: refresh === true, more: more === true })
  })
  handle<{ includePaid?: unknown } | undefined>('brp.settings', input =>
    typeof input?.includePaid === 'boolean' ? service.setSettings({ includePaid: input.includePaid }) : service.settings(),
  )
  handle<{ refresh?: boolean } | undefined>('brp.following', input => service.following(input?.refresh === true))
  handle<{ pub: BrpPub; on: boolean }>('brp.follow', ({ pub, on }) => service.follow(pubOf(pub), on === true))
  handle<{ pub: BrpPub }>('brp.subscribe', async ({ pub }) => {
    const p = pubOf(pub)
    const r = await cli(['tab', 'create', '--url', `${p.base}/subscribe`, '--worktree', 'active', '--focus'], 30_000)
    return r.ok ? { opened: true, note: null } : { opened: false, note: 'Orca would not open a browser tab. Open a workspace and try again.' }
  })
  handle<{ card: BrpCard }>('brp.article', ({ card }) => service.article(cardOf(card)))
  handle<{ ref: BrpPostRef; offset?: number; refresh?: boolean }>('brp.comments', ({ ref, offset, refresh }) =>
    service.comments(refOf(ref), typeof offset === 'number' && offset >= 0 ? offset : 0, refresh === true),
  )
  handle<{ ref: BrpPostRef; commentId?: number; on: boolean }>('brp.like', ({ ref, commentId, on }) =>
    service.like(refOf(ref), commentId === undefined || commentId === null ? null : id(commentId, 'comment'), on === true),
  )
  handle<{ ref: BrpPostRef; on: boolean }>('brp.restack', ({ ref, on }) => service.restack(refOf(ref), on === true))
  handle<{ ref: BrpPostRef; body: string; parentId?: number | null }>('brp.comment', async ({ ref, body, parentId }) => {
    if (typeof body !== 'string') throw bad('no comment')
    return { comment: await service.comment(refOf(ref), body, parentId === undefined || parentId === null ? null : id(parentId, 'comment')) }
  })
  handle<{ ref: BrpPostRef; commentId: number }>('brp.uncomment', async ({ ref, commentId }) => {
    await service.uncomment(refOf(ref), id(commentId, 'comment'))
    return { ok: true }
  })
  handle<{ card: BrpCard; ms: number }>('brp.history', async ({ card, ms }) => {
    await service.recordRead(cardOf(card), Number(ms))
    return { ok: true }
  })
  handle('brp.library', () => service.library())
  handle<{ refresh?: boolean } | undefined>('brp.saved', input => service.saved(input?.refresh === true))
  handle<{ card: BrpCard; read?: boolean; saved?: boolean }>('brp.mark', ({ card, read, saved }) =>
    service.mark(cardOf(card), { read: typeof read === 'boolean' ? read : undefined, saved: typeof saved === 'boolean' ? saved : undefined }),
  )
  handle<{ q: string }>('brp.search', ({ q }) => service.search(String(q ?? '').slice(0, 200)))
  handle<{ urls: string[]; width?: number }>('brp.images', async ({ urls, width }) => ({
    images: await images.many(Array.isArray(urls) ? urls : [], typeof width === 'number' && width > 0 ? width : 640),
  }))
  handle<{ action: 'start' | 'status' | 'logout' }>('brp.login', ({ action }) => {
    if (action === 'start') return login.start()
    if (action === 'logout') {
      http.forget('/api/v1/')
      return login.logout()
    }
    return login.status()
  })
  handle<{ url: string }>('brp.open', async ({ url }) => {
    const r = await cli(['tab', 'create', '--url', webUrl(url), '--worktree', 'active', '--focus'], 30_000)
    return { opened: r.ok }
  })

  // development: `orca plugin dev request . demo.tab --data '{"tab":"explore"}'` switches the open
  // panel's tab, for screenshots
  // (kept in storage too, so a panel opened afterwards starts on it rather than where it was left)
  orca.panels.handle('demo.tab', async input => {
    const tab = (input as { tab?: unknown } | undefined)?.tab
    if (typeof tab === 'string') {
      await orca.storage.set('ui:tab', tab)
      await orca.storage.delete('view:state')
    }
    orca.panels.post('demo.tab', input ?? {})
    return { posted: true }
  })
}

export async function deactivate(): Promise<void> {
  stop?.()
}
