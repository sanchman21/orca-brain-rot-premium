// What each tab of the panel asks for, put together from Substack (./substack/), the sign-in
// (./login.ts) and what is kept in the plugin's storage: the reading history, saved posts, read
// marks, the local follow list, the settings and which posts were already shown.
//
// For You and Explore are batches (./pool.ts) drawn from many Substack sources (./sources.ts): a
// page of posts at first, more as the reader scrolls, and a refresh brings posts not shown before.
// Every tab shows only posts in English, and paid ones only when the settings ask for them
// (./filters.ts).

import type { BrpArticle, BrpCard, BrpCategory, BrpComment, BrpExplore, BrpExploreMode, BrpFeed, BrpFollowing, BrpFollowRow, BrpLibrary, BrpLiked, BrpPostRef, BrpPub, BrpRestacked, BrpSaved, BrpSettings, BrpSource, BrpThread } from 'orca'
import { allowed, DEFAULT_SETTINGS, foreignPub, settingsOf } from './filters.ts'
import type { Login } from './login.ts'
import { Pool, type Candidate, type Task } from './pool.ts'
import { postScore, pubWeights, remember, trendScore, type Read } from './recs.ts'
import { Planner, WEIGHT } from './sources.ts'
import { countComments, dedupe, isHome, refusalOf, slugOf, SubstackApi } from './substack/api.ts'
import { HttpError, type Polite } from './substack/http.ts'
import { feedUrl, parseRss } from './substack/rss.ts'

export type Store = {
  get(key: string): Promise<unknown>
  set(key: string, value: never): Promise<unknown>
}

const K = { history: 'history', saved: 'saved', read: 'read', follows: 'follows', seen: 'seen', settings: 'settings' } as const
const DAY = 86_400_000
const READ_MAX = 3000
const SAVED_MAX = 500
const FOLLOW_TTL = 30 * 60_000
const LATEST_PER_PUB = 3
const MAX_FOLLOW_ROWS = 40
const POPULAR_CATEGORIES = /^(culture|technology|business)$/i

/** Posts in the first page of a batch, and in each page after. */
export const PAGE = 40
export const MORE = 30
/** Posts fetched ahead, behind the page just served, so the next one comes at once. */
const AHEAD = 30
/** The longest a page waits for Substack when it has posts to show already. */
const PAGE_WAIT_MS = 8_000
/** Substack asking to slow down: the task is tried once more later. */
const slowDown = (err: unknown) => err instanceof HttpError && (err.status === 429 || err.status === 503)
/** A refresh after this long asks Substack again from the start; sooner, it serves what is already waiting. */
export const BATCH_TTL = 20 * 60_000
/** Posts shown are remembered this long (up to SEEN_MAX of them) and not shown again. */
const SEEN_DAYS = 45
const SEEN_MAX = 5000
/** How many subscriptions, and newsletters read here, have their recommendations followed. */
const RECS_FROM_SUBS = 10
const READ_PUBS = 8
/** Explore's trending looks back this far. */
const TRENDING_DAYS = 21

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const isPub = (v: unknown): v is BrpPub => isObj(v) && typeof v.base === 'string' && typeof v.name === 'string'
const isCard = (v: unknown): v is BrpCard => isObj(v) && typeof v.key === 'string' && typeof v.title === 'string' && isPub(v.pub)
const isRead = (v: unknown): v is Read => isObj(v) && typeof v.key === 'string' && typeof v.at === 'number' && typeof v.ms === 'number' && isPub(v.pub)

const signedOut = (err: unknown) => err instanceof HttpError && (err.status === 401 || err.status === 403)
/** A failure in a few words for the panel: Substack's status when it answered, else that it didn't. */
const reasonOf = (err: unknown) => (err instanceof HttpError ? `HTTP ${err.status}` : 'no answer')

/** Top-level comments per page of a thread. */
export const COMMENTS_PAGE = 20
/** The longest comment sent; Substack's own box takes about this much. */
export const COMMENT_MAX = 10_000
/** What the panel shows, and the reader is signed out with, when a write finds the session gone. */
export const SESSION_ENDED = 'Your Substack session ended. Sign in again to like or comment.'

/** A write the panel can show as is: why it did not happen, in a sentence. */
export class Refused extends Error {
  constructor(
    message: string,
    readonly signedOut = false,
  ) {
    super(message)
  }
}

export class Service {
  readonly api: SubstackApi
  /** How long a page waits for Substack when it has posts to show already. */
  pageWaitMs = PAGE_WAIT_MS

  constructor(
    private readonly http: Polite,
    private readonly store: Store,
    private readonly login: Login,
    private readonly log: (message: string) => void,
    private readonly now: () => number = Date.now,
  ) {
    this.api = new SubstackApi(http)
  }

  // ---------- the local library ----------

  private async list<T>(key: string, ok: (v: unknown) => v is T): Promise<T[]> {
    const v = await this.store.get(key).catch(() => null)
    return Array.isArray(v) ? v.filter(ok) : []
  }

  async history(): Promise<Read[]> {
    return this.list(K.history, isRead)
  }

  async library(): Promise<BrpLibrary> {
    const [saved, follows, readRaw] = await Promise.all([this.list(K.saved, isCard), this.list(K.follows, isPub), this.store.get(K.read).catch(() => null)])
    const read: Record<string, number> = {}
    if (isObj(readRaw)) for (const [k, v] of Object.entries(readRaw)) if (typeof v === 'number') read[k] = v
    return { saved, read, follows }
  }

  async recordRead(card: BrpCard, ms: number): Promise<void> {
    if (!isCard(card) || !(ms >= 0)) return
    this.opened.add(card.key)
    const next = remember(await this.history(), { key: card.key, pub: card.pub, at: this.now(), ms: Math.min(ms, 3 * 3600_000) })
    await this.store.set(K.history, next as never)
  }

  async mark(card: BrpCard, change: { read?: boolean; saved?: boolean }): Promise<BrpLibrary & { note: string | null }> {
    const lib = await this.library()
    if (change.read !== undefined) {
      const read = { ...lib.read }
      if (change.read) {
        read[card.key] = this.now()
        this.opened.add(card.key)
      }
      else delete read[card.key]
      const keys = Object.entries(read).sort((a, b) => b[1] - a[1]).slice(0, READ_MAX)
      lib.read = Object.fromEntries(keys)
      await this.store.set(K.read, lib.read as never)
    }
    let note: string | null = null
    if (change.saved !== undefined) {
      const rest = lib.saved.filter(c => c.key !== card.key)
      lib.saved = change.saved ? [card, ...rest].slice(0, SAVED_MAX) : rest
      await this.store.set(K.saved, lib.saved as never)
      note = await this.saveOnSubstack(card, change.saved)
    }
    return { ...lib, note }
  }

  // ---------- Saved ----------

  /** Substack's id for each post seen in the reader's Saved list, so unsaving needs no lookup. */
  private savedIds = new Map<string, number>()

  /**
   * The Saved tab. Signed in, the reader's Saved list on Substack, then the posts bookmarked only
   * here, each once. When Substack's list can't be read, the bookmarks kept here, with why.
   */
  async saved(refresh = false): Promise<BrpSaved> {
    if (refresh) this.http.forget('/api/v1/reader/saved')
    const local = (await this.library()).saved
    const cookie = await this.login.cookie()
    if (!cookie) {
      return { source: 'local', cards: local, note: 'Sign in to Substack to see your Substack saves here too.', at: this.now() }
    }
    try {
      const remote = await this.api.saved(cookie)
      for (const s of remote) this.savedIds.set(s.card.key, s.postId)
      const cards = dedupe([...remote.map(s => s.card), ...local])
      return { source: 'substack', cards, note: null, at: this.now() }
    } catch (err) {
      if (signedOut(err)) {
        await this.sessionEnded()
        return { source: 'local', cards: local, note: 'Your Substack session ended, so these are only the posts saved here. Sign in again for your Substack saves.', at: this.now() }
      }
      this.log(`brain-rot-premium: reading the Substack saves failed: ${err}`)
      return { source: 'local', cards: local, note: `Substack's saved posts could not be read (${reasonOf(err)}), so these are only the posts saved here.`, at: this.now() }
    }
  }

  /**
   * Saves a post on Substack too, or takes it off, when signed in. Null when done or signed out;
   * otherwise why not, for the panel.
   */
  private async saveOnSubstack(card: BrpCard, on: boolean): Promise<string | null> {
    const cookie = await this.login.cookie()
    if (!cookie) return null
    const what = on ? 'Saved here, but not on Substack' : 'Removed here, but still saved on Substack'
    let postId = this.savedIds.get(card.key) ?? null
    if (postId === null) {
      try {
        postId = (await this.api.post(card)).ref?.postId ?? null
      } catch (err) {
        this.log(`brain-rot-premium: looking up ${card.url} to save it failed: ${err}`)
      }
    }
    if (postId === null) return `${what}: Substack did not say which post this is.`
    try {
      await this.api.save(postId, on, cookie)
      if (on) this.savedIds.set(card.key, postId)
      else this.savedIds.delete(card.key)
      return null
    } catch (err) {
      if (signedOut(err)) {
        await this.sessionEnded()
        return `${what}: your Substack session ended. Sign in again.`
      }
      this.log(`brain-rot-premium: ${on ? 'saving' : 'unsaving'} ${card.url} on Substack failed: ${err}`)
      return `${what} (${reasonOf(err)}).`
    }
  }

  async follow(pub: BrpPub, on: boolean): Promise<BrpLibrary> {
    const lib = await this.library()
    const rest = lib.follows.filter(p => p.base !== pub.base)
    lib.follows = on ? [pub, ...rest] : rest
    await this.store.set(K.follows, lib.follows as never)
    return lib
  }

  // ---------- settings, and what was shown ----------

  private settingsNow: BrpSettings = DEFAULT_SETTINGS
  private seenMap: Map<string, number> | null = null
  /** Posts opened or marked read: never offered again. */
  private opened = new Set<string>()

  async settings(): Promise<BrpSettings> {
    this.settingsNow = settingsOf(await this.store.get(K.settings).catch(() => null))
    return this.settingsNow
  }

  async setSettings(change: Partial<BrpSettings>): Promise<BrpSettings> {
    const was = await this.settings()
    const next = { ...was }
    if (typeof change.includePaid === 'boolean') next.includePaid = change.includePaid
    await this.store.set(K.settings, next as never)
    this.settingsNow = next
    // the batches on hand were picked under the old setting: the next ask starts new ones
    if (next.includePaid !== was.includePaid) {
      this.batch = null
      this.explores.clear()
    }
    return next
  }

  /** Whether a post may show on any tab under the settings now. */
  allowed(card: BrpCard): boolean {
    return allowed(card, this.settingsNow)
  }

  private async seen(): Promise<Map<string, number>> {
    if (this.seenMap) return this.seenMap
    const raw = await this.store.get(K.seen).catch(() => null)
    const since = this.now() - SEEN_DAYS * DAY
    const m = new Map<string, number>()
    if (Array.isArray(raw)) for (const e of raw) if (Array.isArray(e) && typeof e[0] === 'string' && typeof e[1] === 'number' && e[1] > since) m.set(e[0], e[1])
    this.seenMap = m
    return m
  }

  /** Remembers posts as shown: a later batch, on any tab, leaves them out. */
  private async markSeen(cards: BrpCard[]): Promise<void> {
    if (cards.length === 0) return
    const m = await this.seen()
    const at = this.now()
    for (const c of cards) {
      m.delete(c.key)
      m.set(c.key, at)
    }
    while (m.size > SEEN_MAX) m.delete(m.keys().next().value as string)
    await this.store.set(K.seen, [...m.entries()] as never).catch(err => this.log(`brain-rot-premium: keeping what was shown failed: ${err}`))
  }

  /** What every batch leaves out: shown before, opened or marked read, liked or restacked, or not allowed. */
  private async eligibility(extra: Set<string> = new Set()): Promise<(card: BrpCard) => boolean> {
    const [seen, history, lib] = await Promise.all([this.seen(), this.history(), this.library(), this.settings()])
    for (const h of history) this.opened.add(h.key)
    for (const k of Object.keys(lib.read)) this.opened.add(k)
    return card => !seen.has(card.key) && !this.opened.has(card.key) && !extra.has(card.key) && this.allowed(card)
  }

  /**
   * Takes the next `n` posts of a batch, then fetches ahead in the background so the next page is
   * quick. A page waits at most PAGE_WAIT_MS for Substack when it already has posts to show (Substack
   * asking to slow down pauses every request for a minute): the rest keep coming behind it.
   */
  private async page(pool: Pool, n: number): Promise<void> {
    const filled = pool.fill(n)
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([filled, new Promise<void>(r => (timer = setTimeout(r, this.pageWaitMs)))])
    clearTimeout(timer)
    if (pool.available() === 0) await filled
    await this.markSeen(pool.take(n))
    this.prefetch = pool.fill(AHEAD).catch(err => this.log(`brain-rot-premium: fetching ahead failed: ${err}`))
  }

  private prefetch: Promise<void> = Promise.resolve()

  /** Resolves once fetching ahead has stopped (for tests). */
  settled(): Promise<void> {
    return this.prefetch
  }

  // ---------- For You ----------

  private batch: { pool: Pool; at: number; signedIn: boolean; source: BrpSource; note: string | null } | null = null

  /**
   * For You. The batch stays as it is until `refresh` (or until the sign-in changes); `more` adds
   * the next page. A refresh serves posts not shown before, from what is already waiting when the
   * batch is young, else from a new batch that asks Substack again.
   */
  async forYou(refresh = false, more = false): Promise<BrpFeed> {
    const cookie = await this.login.cookie()
    let b = this.batch
    const sentBefore = this.http.sent
    if (!b || b.signedIn !== (cookie !== null) || (refresh && (this.now() - b.at > BATCH_TTL || !b.pool.more))) {
      b = await this.newBatch(cookie, refresh)
      this.batch = b
      await this.page(b.pool, PAGE)
    } else if (refresh) {
      b.pool.restart()
      await this.page(b.pool, PAGE)
    } else if (more || b.pool.shown.length === 0) {
      await this.page(b.pool, more ? MORE : PAGE)
    }
    if (refresh) this.log(`brain-rot-premium: For You refresh: ${this.http.sent - sentBefore} request(s) sent, ${b.pool.shown.length} posts from ${b.source}${b.note ? ` (${b.note})` : ''}`)
    return { source: b.source, note: b.note, cards: [...b.pool.shown], more: b.pool.more, at: b.at }
  }

  private async newBatch(cookie: string | null, refresh: boolean): Promise<NonNullable<Service['batch']>> {
    if (refresh) {
      this.http.forget('/api/v1/reader/feed')
      this.http.forget('/api/v1/subscriptions')
    }
    const now = this.now()
    const history = await this.history()
    const planner = new Planner(this.api)
    const tasks: Task[] = []
    let note: string | null = null
    let signedIn = false
    if (cookie) {
      // Substack answers the home feed for anyone: with a session it no longer knows, it sends its
      // public mix with a 200, not a 401. Subscriptions do refuse a dead session, so they are asked
      // too (cached, and shared with Following), and the batch counts as the person's own only when
      // the session is not refused.
      const [got, subs] = await Promise.allSettled([this.api.feedPage(cookie), this.api.subscriptions(cookie)])
      if ([got, subs].some(r => r.status === 'rejected' && signedOut(r.reason))) {
        await this.login.logout('Your Substack session ended. Sign in again for your own feed.')
        note = 'Your Substack session ended, so this is not your own feed. Sign in again to get it back.'
      } else {
        signedIn = true
        if (got.status === 'fulfilled') tasks.push(...planner.feed(cookie, got.value))
        else {
          this.log(`brain-rot-premium: the Substack feed failed: ${got.reason}`)
          note = `Substack's home feed did not answer (${reasonOf(got.reason)}), so this is made from your subscriptions and what they recommend.`
        }
        if (subs.status === 'fulfilled') {
          this.login.named(subs.value.who)
          if (subs.value.me) this.me = subs.value.me
          const read = new Map(pubWeights(history, now).map(w => [w.pub.base, w.weight]))
          const top = Math.max(1, ...read.values())
          const ranked = subs.value.pubs.map(p => ({ p, w: WEIGHT.subscribed + 1.5 * ((read.get(p.base) ?? 0) / top) })).sort((a, b) => b.w - a.w)
          for (const { p, w } of ranked) tasks.push(...planner.archive(p, w))
          for (const { p, w } of ranked.slice(0, RECS_FROM_SUBS)) tasks.push(...planner.recs(p, w))
        } else {
          this.log(`brain-rot-premium: the session check failed: ${subs.reason}`)
          note ??= `Substack did not confirm your session (${reasonOf(subs.reason)}); if these look generic, sign in again.`
        }
        if (this.me) tasks.push(...planner.engagedBy(this.me, 'like'), ...planner.engagedBy(this.me, 'restack'))
      }
    }
    // the newsletters read most here, and the ones they recommend
    const read = pubWeights(history, now).slice(0, READ_PUBS)
    const heaviest = read[0]?.weight || 1
    for (const r of read) tasks.push(...planner.archive(r.pub, WEIGHT.read * (0.4 + (0.6 * r.weight) / heaviest), true))
    // the leaderboards of a few broad categories fill in behind
    const cats = await this.categories().catch(() => [] as BrpCategory[])
    for (const c of cats.filter(c => POPULAR_CATEGORIES.test(c.name)).slice(0, 3)) tasks.push(...planner.leaderboard(c.id))
    if (!signedIn) tasks.push(...planner.feed(null, null, WEIGHT.publicFeed))

    const source: BrpSource = signedIn ? 'substack' : read.length > 0 ? 'local' : 'popular'
    if (!signedIn) {
      const names = read.slice(0, 3).map(r => r.pub.name)
      const why =
        source === 'local'
          ? `Picked here from ${names.join(', ')}, the newsletters they recommend, and what is trending.`
          : "Open a few posts and For You learns what you like. Until then, these are trending among Substack's leading newsletters."
      note = note ? `${note} ${why}` : why
    }
    const eligible = await this.eligibility(planner.engaged)
    const pool = new Pool(tasks, { eligible, score: c => postScore(c.card, c.weight, now), perPub: 3, retry: slowDown, log: this.log })
    return { pool, at: now, signedIn, source, note }
  }

  // ---------- Explore ----------

  async categories(): Promise<BrpCategory[]> {
    return this.api.categories()
  }

  private explores = new Map<string, { pool: Pool; at: number; pubs: BrpPub[]; category: BrpCategory | null }>()

  /** One category in one mode, as a batch like For You's: `more` adds a page, `refresh` starts a batch of posts not shown before. */
  async explore(categoryId: number, opts: { mode?: BrpExploreMode; refresh?: boolean; more?: boolean } = {}): Promise<BrpExplore> {
    const mode: BrpExploreMode = opts.mode === 'top' ? 'top' : 'trending'
    const key = `${categoryId}:${mode}`
    let b = this.explores.get(key)
    if (!b || (opts.refresh && (this.now() - b.at > BATCH_TTL || !b.pool.more))) {
      if (opts.refresh) {
        this.http.forget('/api/v1/archive')
        this.http.forget(`/api/v1/category/public/${categoryId}/`)
      }
      const cats = await this.categories().catch(() => [] as BrpCategory[])
      const category = cats.find(c => c.id === categoryId) ?? null
      let first: { pubs: BrpPub[]; more: boolean }
      try {
        first = await this.api.leaderboardPage(categoryId, 0)
      } catch (err) {
        this.log(`brain-rot-premium: the ${categoryId} leaderboard failed: ${err}`)
        return { category, mode, cards: [], more: false, pubs: [], note: 'Substack did not answer for this category. Try again in a bit.', at: this.now() }
      }
      const now = this.now()
      const planner = new Planner(this.api, mode === 'top' ? { sort: 'top', archivePage: 6, archiveDepth: 2 } : { sort: 'new', archivePage: 12, archiveDepth: 2 })
      const eligible = await this.eligibility()
      const score = mode === 'top' ? (c: Candidate) => c.card.reactions * (0.5 + 0.5 * c.weight) : (c: Candidate) => trendScore(c.card, now, TRENDING_DAYS) * (0.5 + 0.5 * c.weight)
      const pool = new Pool(planner.leaderboard(categoryId, 1), { eligible, score, perPub: 2, retry: slowDown, log: this.log })
      b = { pool, at: now, pubs: first.pubs.filter(p => !foreignPub(p)).slice(0, 10), category }
      this.explores.delete(key)
      this.explores.set(key, b)
      while (this.explores.size > 8) this.explores.delete(this.explores.keys().next().value as string)
      await this.page(pool, PAGE)
    } else if (opts.refresh) {
      b.pool.restart()
      await this.page(b.pool, PAGE)
    } else if (opts.more || b.pool.shown.length === 0) {
      await this.page(b.pool, opts.more ? MORE : PAGE)
    }
    const note = b.pool.shown.length === 0 && !b.pool.more ? 'Nothing new in this category right now. Refresh in a while.' : null
    return { category: b.category, mode, cards: [...b.pool.shown], more: b.pool.more, pubs: b.pubs, note, at: b.at }
  }

  // ---------- Following ----------

  /**
   * A followed newsletter's latest posts that may show. Its archive comes first: it says which posts
   * are paid and in what language. RSS (which says neither) is the fallback, its posts checked for
   * language by their titles only.
   */
  private async latest(pub: BrpPub): Promise<{ pub: BrpPub; cards: BrpCard[] }> {
    const fetchMore = LATEST_PER_PUB * 3
    const fits = (cards: BrpCard[]) => cards.filter(c => this.allowed(c)).slice(0, LATEST_PER_PUB)
    const archived = await this.api.archive(pub, 'new', fetchMore).catch(() => [] as BrpCard[])
    if (archived.length > 0) return { pub, cards: fits(archived) }
    try {
      const a = await this.http.get(feedUrl(pub), FOLLOW_TTL, { accept: 'application/rss+xml, application/xml' })
      if (a.status >= 200 && a.status < 300) {
        const parsed = parseRss(a.text, pub, fetchMore)
        return { pub: parsed.pub ?? pub, cards: fits(parsed.cards) }
      }
    } catch {
      // nothing to show for it
    }
    return { pub, cards: [] }
  }

  async following(refresh = false): Promise<BrpFollowing> {
    if (refresh) {
      this.http.forget('/feed')
      this.http.forget('/api/v1/subscriptions')
    }
    const [lib] = await Promise.all([this.library(), this.settings()])
    const cookie = await this.login.cookie()
    let subs: BrpPub[] = []
    let source: BrpFollowing['source'] = 'local'
    let note: string | null = null
    if (cookie) {
      try {
        const got = await this.api.subscriptions(cookie)
        subs = got.pubs
        source = 'substack'
        this.login.named(got.who)
      } catch (err) {
        if (signedOut(err)) {
          await this.login.logout('Your Substack session ended. Sign in again to see your subscriptions.')
          note = 'Your Substack session ended, so this is the list kept here.'
        } else {
          this.log(`brain-rot-premium: subscriptions failed: ${err}`)
          note = "Substack's subscriptions did not answer, so this is the list kept here."
        }
      }
    }
    const subBases = new Set(subs.map(p => p.base))
    const followBases = new Set(lib.follows.map(p => p.base))
    const pubs = [...subs, ...lib.follows.filter(p => !subBases.has(p.base))].slice(0, MAX_FOLLOW_ROWS)
    const rows: BrpFollowRow[] = await Promise.all(
      pubs.map(async p => {
        const { pub, cards } = await this.latest(p)
        return { pub, latest: cards, subscribed: subBases.has(p.base), followed: followBases.has(p.base) }
      }),
    )
    rows.sort((a, b) => (b.latest[0]?.date ?? 0) - (a.latest[0]?.date ?? 0))
    if (rows.length === 0 && !note) note = 'Nothing followed yet. Follow a newsletter from any post or from Explore.'
    return { source, rows, note, at: this.now() }
  }

  // ---------- the reader and search ----------

  /**
   * A post. Signed in, it is asked for again at the post's home with the session: that answer says
   * whether the reader liked it, and holds all of a post only subscribers may read once they are one.
   */
  async article(card: BrpCard): Promise<BrpArticle> {
    const a = await this.api.post(card)
    const cookie = await this.login.cookie()
    const slug = a.slug ?? slugOf(a.url)
    if (!cookie || !a.ref || !isHome(a.ref.home) || !slug) return a
    try {
      const m = await this.api.mine(a.ref, slug, card, cookie)
      const mine = { liked: m.liked, likes: m.likes, restacked: m.restacked, restacks: m.restacks }
      // the body the session got is never less than the public one, unless the answer had none
      const body = m.html !== '' && (a.preview || !m.preview) ? { html: m.html, preview: m.preview, wall: m.wall } : {}
      return { ...a, ...mine, ...body }
    } catch (err) {
      if (signedOut(err)) await this.sessionEnded()
      else this.log(`brain-rot-premium: reading the like on ${a.url} failed: ${err}`)
      return a
    }
  }

  // ---------- likes and comments ----------

  /** The signed-in reader's Substack user id, from the subscriptions answer (cached, shared with Following). */
  private me: number | null = null
  /** The last threads read, parsed, so paging a big one does not parse it again per page. */
  private threads = new Map<string, { at: number; comments: BrpComment[] }>()
  /** Comments being sent right now: the same text twice at once is sent once. */
  private sending = new Set<string>()

  private async sessionEnded(): Promise<void> {
    if ((await this.login.cookie()) === null) return
    this.me = null
    this.threads.clear()
    await this.login.logout(SESSION_ENDED)
  }

  /**
   * Whether the session still works. Substack answers most reads for anyone, even with a session
   * it no longer knows, so (as For You does) its subscriptions are asked: they refuse a dead one.
   * Null when it could not tell.
   */
  private async alive(cookie: string, fresh = false): Promise<boolean | null> {
    if (fresh) this.http.forget('/api/v1/subscriptions')
    try {
      const got = await this.api.subscriptions(cookie)
      this.login.named(got.who)
      if (got.me) this.me = got.me
      return true
    } catch (err) {
      if (signedOut(err)) {
        await this.sessionEnded()
        return false
      }
      this.log(`brain-rot-premium: the session check failed: ${err}`)
      return null
    }
  }

  /** A page of a post's thread. Signed in, with the post's home known, likes and replies can be sent. */
  async comments(ref: BrpPostRef, offset = 0, refresh = false): Promise<BrpThread> {
    let cookie = await this.login.cookie()
    let note: string | null = null
    if (cookie && !isHome(ref.home)) {
      note = "This newsletter's Substack address is not known here, so liking and commenting are off. Open the original to join in."
      cookie = null
    }
    if (cookie && (await this.alive(cookie)) === false) {
      cookie = null
      note = SESSION_ENDED
    }
    const keyOf = () => `${cookie ? 'in' : 'out'}|${ref.base}|${ref.postId}`
    const key = keyOf()
    if (refresh) {
      this.api.forgetThread(ref)
      this.threads.delete(key)
    }
    let kept = this.threads.get(key)
    // the first page is always read again (from the fetcher's short cache), later pages page that read
    if (!kept || offset === 0 || this.now() - kept.at > 2 * 60_000) {
      let comments: BrpComment[]
      try {
        comments = await this.api.comments(ref, cookie).catch(async err => {
          if (!cookie || !signedOut(err)) throw err
          await this.sessionEnded()
          cookie = null
          note = SESSION_ENDED
          return this.api.comments(ref, null)
        })
      } catch (err) {
        this.log(`brain-rot-premium: comments for ${ref.url} failed: ${err}`)
        throw new Refused(`Substack did not send the comments (${reasonOf(err)}). Try again in a bit.`)
      }
      kept = { at: this.now(), comments }
      this.threads.delete(keyOf())
      this.threads.set(keyOf(), kept)
      while (this.threads.size > 4) this.threads.delete(this.threads.keys().next().value as string)
    }
    const start = Math.max(0, Math.floor(offset))
    const end = start + COMMENTS_PAGE
    return {
      postId: ref.postId,
      comments: kept.comments.slice(start, end),
      offset: start,
      next: end < kept.comments.length ? end : null,
      top: kept.comments.length,
      count: countComments(kept.comments),
      me: cookie ? this.me : null,
      canWrite: cookie !== null,
      note,
      at: kept.at,
    }
  }

  /** The cookie for a write, or a Refused saying why there is none. */
  private async writer(ref: BrpPostRef): Promise<string> {
    const cookie = await this.login.cookie()
    if (!cookie) throw new Refused('Sign in to like or comment.', true)
    if (!isHome(ref.home)) throw new Refused("This newsletter's Substack address is not known here. Open the original to join in.")
    return cookie
  }

  /**
   * Why a write failed, for the panel. A 401 is a dead session. A 403 is too, unless the session
   * still answers: then Substack refused this one write (say, a post only paid subscribers can
   * comment on), and the reader stays signed in.
   */
  private async refusal(err: unknown, what: string, cookie: string): Promise<Refused> {
    if (err instanceof Refused) return err
    if (err instanceof HttpError && (err.status === 401 || (err.status === 403 && (await this.alive(cookie, true)) === false))) {
      await this.sessionEnded()
      return new Refused(SESSION_ENDED, true)
    }
    this.log(`brain-rot-premium: ${what} failed: ${err}`)
    if (err instanceof HttpError) {
      const why = refusalOf(err.body)
      return new Refused(`Substack refused the ${what} (HTTP ${err.status})${why ? `: ${why}` : '.'}`)
    }
    return new Refused(`Substack did not answer, so the ${what} may not have gone through. Refresh the comments to check.`)
  }

  async like(ref: BrpPostRef, commentId: number | null, on: boolean): Promise<BrpLiked> {
    const cookie = await this.writer(ref)
    try {
      const r = await this.api.like(ref, commentId, on, cookie)
      // the kept thread still has the old heart: drop it, so the next page reads it fresh
      if (commentId) for (const k of this.threads.keys()) if (k.endsWith(`|${ref.postId}`)) this.threads.delete(k)
      return r
    } catch (err) {
      throw await this.refusal(err, commentId ? 'like on that comment' : 'like', cookie)
    }
  }

  /**
   * Restacks the post to the reader's followers, or undoes it. Restacking is the reader's own act
   * on substack.com, so the post's home need not be known; one at a time per post.
   */
  async restack(ref: BrpPostRef, on: boolean): Promise<BrpRestacked> {
    const cookie = await this.login.cookie()
    if (!cookie) throw new Refused('Sign in to restack.', true)
    const key = `restack|${ref.postId}`
    if (this.sending.has(key)) throw new Refused('That restack is already being sent.')
    this.sending.add(key)
    try {
      return await this.api.restack(ref, on, cookie)
    } catch (err) {
      throw await this.refusal(err, on ? 'restack' : 'undo of the restack', cookie)
    } finally {
      this.sending.delete(key)
    }
  }

  async comment(ref: BrpPostRef, text: string, parentId: number | null): Promise<BrpComment> {
    const body = text.trim()
    if (body === '') throw new Refused('Write something first.')
    if (body.length > COMMENT_MAX) throw new Refused(`That is longer than Substack takes (${COMMENT_MAX.toLocaleString('en')} characters).`)
    const cookie = await this.writer(ref)
    const key = `${ref.postId}|${parentId ?? ''}|${body}`
    if (this.sending.has(key)) throw new Refused('That comment is already being sent.')
    this.sending.add(key)
    try {
      const posted = await this.api.comment(ref, body, parentId, cookie)
      this.threads.clear()
      if (posted?.userId) this.me = posted.userId
      // Substack took it but sent back nothing readable: show what was sent until the next load
      return posted ?? { id: -Date.now(), body, name: this.login.state.who ?? 'You', handle: null, photo: null, userId: this.me, date: this.now(), likes: 0, liked: false, byAuthor: false, deleted: false, replies: [] }
    } catch (err) {
      throw await this.refusal(err, parentId ? 'reply' : 'comment', cookie)
    } finally {
      this.sending.delete(key)
    }
  }

  /** Deletes a comment, only when the thread read here says it is the reader's own. */
  async uncomment(ref: BrpPostRef, commentId: number): Promise<void> {
    const cookie = await this.writer(ref)
    if (this.me === null) await this.alive(cookie)
    const find = (list: BrpComment[]): BrpComment | null => {
      for (const c of list) {
        if (c.id === commentId) return c
        const inner = find(c.replies)
        if (inner) return inner
      }
      return null
    }
    let mine: BrpComment | null = null
    for (const t of this.threads.values()) mine ??= find(t.comments)
    if (!mine) mine = find(await this.api.comments(ref, cookie).catch(() => [] as BrpComment[]))
    if (!mine || this.me === null || mine.userId !== this.me) throw new Refused('Only your own comments can be deleted here.')
    try {
      await this.api.deleteComment(ref, commentId, cookie)
      this.threads.clear()
    } catch (err) {
      throw await this.refusal(err, 'delete', cookie)
    }
  }

  async search(q: string): Promise<{ cards: BrpCard[]; note: string | null }> {
    const text = q.trim()
    if (text.length < 2) return { cards: [], note: null }
    try {
      await this.settings()
      const found = await this.api.search(text)
      const cards = found.filter(c => this.allowed(c))
      const which = found.length > 0 ? (this.settingsNow.includePaid ? ' in English' : ' that are free and in English') : ''
      return { cards, note: cards.length === 0 ? `No posts on Substack${which} match "${text}".` : null }
    } catch (err) {
      this.log(`brain-rot-premium: search failed: ${err}`)
      return { cards: [], note: 'Substack search did not answer. Try again in a bit.' }
    }
  }
}
