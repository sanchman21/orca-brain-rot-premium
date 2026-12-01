// Substack's web endpoints: the JSON ones substack.com and each newsletter's own site call for
// themselves. None of them is a documented API, so every URL and every field read from them lives
// in this one file. When Substack changes one, this is the file to fix; the rest of the plugin
// sees only BrpPub, BrpCard and BrpArticle.
//
// Signed in (a `cookie` passed), some answer for the person: the home feed, their subscriptions,
// whether they liked a post or comment, and the writes (likes, comments). Everything else is public
// and works the same signed out.
//
// The session cookie belongs to substack.com, so a signed-in request goes only to substack.com or a
// newsletter's own https://<name>.substack.com address, never to a custom domain (isHome).

import type { BrpArticle, BrpCard, BrpCategory, BrpComment, BrpCommentsFor, BrpLiked, BrpPostRef, BrpPub, BrpRestacked, BrpWall } from 'orca'
import { HttpError, type Polite } from './http.ts'

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {})
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

const HOME = 'https://substack.com'
const MIN = 60_000
const HOUR = 60 * MIN

/** How long each kind of answer is kept before Substack is asked again. */
export const TTL = {
  feed: 10 * MIN,
  /** A reader's public likes and restacks. */
  profile: 10 * MIN,
  subscriptions: 30 * MIN,
  categories: 24 * HOUR,
  leaderboard: 6 * HOUR,
  archive: 60 * MIN,
  post: 6 * HOUR,
  recommendations: 24 * HOUR,
  search: 30 * MIN,
  /** A thread, and whether the signed-in reader liked a post: short, as both change as they read. */
  comments: 2 * MIN,
  mine: 2 * MIN,
  /** The reader's Saved list: short, and dropped whenever the panel saves or unsaves. */
  saved: 2 * MIN,
} as const

/** The heart: the one reaction Substack offers. */
export const HEART = '❤'

// ---------- reading Substack's shapes ----------

export function originOf(url: string): string | null {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' || u.protocol === 'http:' ? `https://${u.host}` : null
  } catch {
    return null
  }
}

export function slugOf(url: string): string | null {
  try {
    const m = new URL(url).pathname.match(/^\/p\/([^/?#]+)/)
    return m ? decodeURIComponent(m[1]) : null
  } catch {
    return null
  }
}

/** A newsletter from any of Substack's publication shapes. */
export function pubOf(raw: unknown, fallbackBase?: string): BrpPub | null {
  const p = obj(raw)
  const subdomain = str(p.subdomain) || null
  const custom = str(p.custom_domain)
  const base = custom && p.custom_domain_optional !== true ? `https://${custom}` : subdomain ? `https://${subdomain}.substack.com` : (fallbackBase ?? '')
  const name = str(p.name) || str(p.copyright) || (fallbackBase ? fallbackBase.replace(/^https:\/\/(www\.)?/, '').replace(/\.substack\.com$/, '') : '')
  if (!base || !name) return null
  return {
    id: typeof p.id === 'number' ? p.id : null,
    name,
    base,
    subdomain,
    logo: str(p.logo_url) || str(p.logo_url_wide) || null,
    description: (str(p.hero_text) || str(p.description) || '').trim() || null,
    lang: str(p.language) || null,
  }
}

export function isPaid(audience: unknown): boolean {
  return audience === 'only_paid' || audience === 'founding'
}

/**
 * Who the rest of a post is for when Substack cuts it short: paid subscribers, or any subscriber
 * (a free subscription is enough: Substack's `only_subscribers`). Null for a post open to everyone.
 */
export function wallOf(audience: unknown): BrpWall | null {
  if (isPaid(audience)) return 'paid'
  if (audience === 'only_subscribers' || audience === 'only_free') return 'subscribers'
  return null
}

/** Words in a post body, its markup left out. */
export function wordsIn(html: string): number {
  return html
    .replace(/<[^>]*>/g, ' ')
    .split(/\s+/)
    .filter(Boolean).length
}

/** Below this share of the post's word count, a body is the part Substack shows before its wall. */
const WHOLE_SHARE = 0.7

/**
 * Whether Substack sent only the part before the wall. It says so for paid posts; for subscriber-only
 * ones it sends the opening and `free_unlock_required`. When the post's word count is known the body
 * is measured against it, so a reader Substack lets past the wall (a subscriber, signed in) gets the
 * whole post shown as whole.
 */
export function cutShort(rawPost: unknown, html: string): boolean {
  const p = obj(rawPost)
  const wall = wallOf(p.audience)
  if (!wall) return false
  const words = num(p.wordcount)
  if (words > 0) return wordsIn(html) < words * WHOLE_SHARE
  return wall === 'paid' || p.free_unlock_required === true
}

/** A post from Substack's post shape (archive, feed, search and the post itself share it). */
export function cardOf(rawPost: unknown, pub: BrpPub | null): BrpCard | null {
  const p = obj(rawPost)
  const title = str(p.title).trim()
  if (!title || !pub) return null
  const slug = str(p.slug) || null
  const url = str(p.canonical_url) || (slug ? `${pub.base}/p/${slug}` : '')
  if (!url) return null
  const bylines = arr(p.publishedBylines).map(b => str(obj(b).name)).filter(Boolean)
  const date = Date.parse(str(p.post_date))
  return {
    key: url,
    url,
    pub,
    slug: slug ?? slugOf(url),
    title,
    subtitle: str(p.subtitle) || str(p.description) || '',
    author: bylines.join(', ') || pub.name,
    date: Number.isFinite(date) ? date : 0,
    cover: str(p.cover_image) || null,
    paid: isPaid(p.audience),
    reactions: num(p.reaction_count) || Object.values(obj(p.reactions)).reduce<number>((a, b) => a + num(b), 0),
    words: num(p.wordcount),
    lang: str(p.language) || pub.lang || null,
  }
}

/** Posts out of a feed or search answer ({ items: [{ type, post, publication }] }). */
export function cardsOfItems(raw: unknown): BrpCard[] {
  const out: BrpCard[] = []
  for (const item of arr(obj(raw).items)) {
    const it = obj(item)
    if (it.type !== 'post' || !it.post) continue
    const post = obj(it.post)
    const fallback = originOf(str(post.canonical_url)) ?? undefined
    const card = cardOf(post, pubOf(it.publication, fallback))
    if (card) out.push(card)
  }
  return out
}

/** A saved post: the card, and Substack's id for it (what saving and unsaving name). */
export type SavedPost = { card: BrpCard; postId: number }

/**
 * The posts out of a page of the reader's Saved list. substack.com's Saved page reads
 * `/api/v1/reader/saved?filter=posts`, which answers like the home feed ({ items: [{ type: 'post',
 * post, publication }], nextCursor }). The older inbox answer ({ posts, publications }) is read too.
 */
export function savedOf(raw: unknown): { posts: SavedPost[]; cursor: string | null } {
  const j = obj(raw)
  const out: SavedPost[] = []
  const add = (rawPost: unknown, rawPub: unknown) => {
    const post = obj(rawPost)
    const card = cardOf(post, pubOf(rawPub, originOf(str(post.canonical_url)) ?? undefined))
    const postId = num(post.id)
    if (card && postId > 0) out.push({ card, postId })
  }
  for (const item of arr(j.items)) {
    const it = obj(item)
    if (it.type === 'post' && it.post) add(it.post, it.publication)
  }
  const pubs = new Map(arr(j.publications).map(p => [num(obj(p).id), p] as const))
  for (const p of arr(j.posts)) add(p, obj(p).publication ?? pubs.get(num(obj(p).publication_id)))
  const seen = new Set<string>()
  return {
    posts: out.filter(s => (seen.has(s.card.key) ? false : (seen.add(s.card.key), true))),
    cursor: str(j.nextCursor) || str(j.cursor) || null,
  }
}

/** Posts of one newsletter's archive ({ posts } or a bare list). */
export function cardsOfArchive(raw: unknown, pub: BrpPub): BrpCard[] {
  const list = Array.isArray(raw) ? raw : arr(obj(raw).posts)
  const out: BrpCard[] = []
  for (const p of list) {
    const withId = pub.id === null && typeof obj(p).publication_id === 'number' ? { ...pub, id: obj(p).publication_id as number } : pub
    const c = cardOf(p, withId)
    if (c) out.push(c)
  }
  return out
}

export function categoriesOf(raw: unknown): BrpCategory[] {
  return arr(raw)
    .map(obj)
    .filter(c => c.active !== false && c.parent_tag_id == null && (c.type === undefined || c.type === 'category') && c.leaderboard_enabled !== false)
    .map(c => ({ id: num(c.id), name: str(c.name), slug: str(c.slug) }))
    .filter(c => c.id > 0 && c.name !== '')
}

/** The newsletters a subscriptions answer names, whichever of its shapes it uses. */
export function subscriptionsOf(raw: unknown): { pubs: BrpPub[]; who: string | null; me: number | null } {
  const j = obj(raw)
  const seen = new Set<string>()
  const pubs: BrpPub[] = []
  const add = (p: BrpPub | null) => {
    if (p && !seen.has(p.base)) {
      seen.add(p.base)
      pubs.push(p)
    }
  }
  for (const p of arr(j.publications)) add(pubOf(p))
  for (const s of arr(j.subscriptions)) add(pubOf(obj(s).publication))
  const user = obj(j.user)
  return { pubs, who: str(user.name) || null, me: num(user.id) || null }
}

/** A newsletter's own substack.com address: the only kind of host a session cookie is sent to. */
export function isHome(s: unknown): s is string {
  return typeof s === 'string' && /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,62})\.substack\.com$/.test(s) && !/^https:\/\/(www|api|on)\.substack\.com$/.test(s)
}

/** Where a post's signed-in calls go: its newsletter's https://<subdomain>.substack.com. */
export function homeOf(rawPost: unknown, card: BrpCard): string | null {
  const p = obj(rawPost)
  const pubId = num(p.publication_id) || card.pub.id
  for (const b of arr(p.publishedBylines)) {
    for (const u of arr(obj(b).publicationUsers)) {
      const pub = obj(obj(u).publication)
      const home = `https://${str(pub.subdomain).toLowerCase()}.substack.com`
      if (num(pub.id) === pubId && isHome(home)) return home
    }
  }
  if (card.pub.subdomain && isHome(`https://${card.pub.subdomain.toLowerCase()}.substack.com`)) return `https://${card.pub.subdomain.toLowerCase()}.substack.com`
  const origin = originOf(card.url)
  return isHome(origin) ? origin : null
}

export function commentsForOf(v: unknown): BrpCommentsFor {
  if (v === 'only_paid' || v === 'paid' || v === 'founding') return 'paid'
  if (v === 'none' || v === 'nobody' || v === 'no_one' || v === 'disabled') return 'nobody'
  return 'everyone'
}

/** Hearts on a post or comment: its reactions added up, else its reaction count. */
export function likesOf(raw: unknown): number {
  const p = obj(raw)
  const sum = Object.values(obj(p.reactions)).reduce<number>((a, b) => a + num(b), 0)
  return sum || num(p.reaction_count)
}

export function articleOf(raw: unknown, card: BrpCard): BrpArticle {
  const p = obj(raw)
  const fresh = cardOf(p, card.pub) ?? card
  const html = str(p.body_html) || (str(p.truncated_body_text) ? `<p>${escapeHtml(str(p.truncated_body_text))}</p>` : '')
  const paid = isPaid(p.audience) || fresh.paid
  const preview = cutShort(p, html) || (paid && !wallOf(p.audience))
  const postId = num(p.id)
  const ref: BrpPostRef | null =
    postId > 0 ? { url: fresh.url, base: originOf(fresh.url) ?? card.pub.base, home: homeOf(p, card), postId, pubId: num(p.publication_id) || card.pub.id } : null
  return {
    ...fresh,
    key: card.key,
    cover: fresh.cover ?? card.cover,
    paid,
    html,
    preview,
    wall: preview ? (wallOf(p.audience) ?? 'paid') : null,
    ref,
    likes: likesOf(p),
    liked: typeof p.reaction === 'string' && p.reaction !== '',
    commentCount: num(p.comment_count),
    commentsFor: commentsForOf(p.write_comment_permissions),
    restacks: num(p.restacks),
    restacked: p.restacked === true,
  }
}

/** One comment and its replies; null for a shape that is not one. */
export function commentOf(raw: unknown): BrpComment | null {
  const c = obj(raw)
  const id = num(c.id)
  if (id <= 0) return null
  const deleted = c.deleted === true || c.status === 'deleted' || c.status === 'moderator_removed'
  const date = Date.parse(str(c.date))
  return {
    id,
    body: deleted ? '' : str(c.body),
    name: deleted ? '' : str(c.name) || 'Someone',
    handle: str(c.handle) || null,
    photo: str(c.photo_url) || null,
    userId: num(c.user_id) || null,
    date: Number.isFinite(date) ? date : 0,
    likes: likesOf(c),
    liked: typeof c.reaction === 'string' && c.reaction !== '',
    byAuthor: obj(c.metadata).is_author === true,
    deleted,
    replies: commentsOf(c.children),
  }
}

/** A list of comments; a deleted one is kept only when it still has replies. */
export function commentsOf(list: unknown): BrpComment[] {
  return arr(list)
    .map(commentOf)
    .filter((c): c is BrpComment => c !== null && (!c.deleted || c.replies.length > 0))
}

/** A post's thread out of its comments answer ({ comments: [...] }). */
export function threadOf(raw: unknown): BrpComment[] {
  return commentsOf(obj(raw).comments)
}

export function countComments(list: BrpComment[]): number {
  return list.reduce((n, c) => n + (c.deleted ? 0 : 1) + countComments(c.replies), 0)
}

/** What a like or unlike answered: Substack sends back the new reactions, when it sends anything. */
export function likedOf(raw: unknown, on: boolean): BrpLiked {
  const p = obj(raw)
  const has = 'reactions' in p || 'reaction_count' in p
  // the write went through, so the heart is what was asked; only the count is read from the answer
  return { liked: on, likes: has ? likesOf(p) : null }
}

/** What a restack or undo answered: Substack sends back the post, when it sends anything. */
export function restackedOf(raw: unknown, on: boolean): BrpRestacked {
  const p = obj(obj(raw).post)
  // the write went through, so the state is what was asked; only the count is read from the answer
  return { restacked: on, restacks: typeof p.restacks === 'number' ? num(p.restacks) : null }
}

/** Substack's own words for a refusal, when the answer has some. */
export function refusalOf(text: string): string | null {
  try {
    const j = obj(JSON.parse(text))
    const msg = str(j.error) || str(obj(arr(j.errors)[0]).msg) || str(j.message)
    return msg.trim().slice(0, 160) || null
  } catch {
    return null
  }
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] as string)
}

// ---------- the calls ----------

/** A page of posts and the cursor of the next, null on the last. */
export type Page = { cards: BrpCard[]; next: string | null }

export class SubstackApi {
  constructor(private readonly http: Polite) {}

  /**
   * The home feed. Signed in it is the person's own For You; signed out it is Substack's popular
   * mix. A few pages are read until there are enough posts (most items are notes).
   */
  async feed(cookie: string | null, want = 20, maxPages = cookie ? 3 : 5): Promise<BrpCard[]> {
    const cards: BrpCard[] = []
    let cursor: string | null = null
    for (let page = 0; page < maxPages && cards.length < want; page++) {
      const got: Page = await this.feedPage(cookie, cursor)
      cards.push(...got.cards)
      cursor = got.next
      if (!cursor) break
    }
    return dedupe(cards)
  }

  /** One page of the home feed, and the cursor of the next (null on the last). */
  async feedPage(cookie: string | null, cursor: string | null = null): Promise<Page> {
    const url = `${HOME}/api/v1/reader/feed${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`
    const j = await this.http.json(url, TTL.feed, cookie ? { cookie } : {})
    return { cards: cardsOfItems(j), next: str(obj(j).nextCursor) || null }
  }

  /**
   * One page of the posts a reader liked or restacked, from their public profile feed (anyone can
   * read it, so no cookie is sent). Notes and comments they liked are left out.
   */
  async profile(userId: number, kind: 'like' | 'restack', cursor: string | null = null): Promise<Page> {
    const url = `${HOME}/api/v1/reader/feed/profile/${userId}?types%5B%5D=${kind}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
    const j = await this.http.json(url, TTL.profile)
    return { cards: cardsOfItems(j), next: str(obj(j).nextCursor) || null }
  }

  /** The person's subscriptions; an HttpError 401 when the cookie no longer signs in. */
  async subscriptions(cookie: string): Promise<{ pubs: BrpPub[]; who: string | null; me: number | null }> {
    return subscriptionsOf(await this.http.json(`${HOME}/api/v1/subscriptions`, TTL.subscriptions, { cookie }))
  }

  async categories(): Promise<BrpCategory[]> {
    return categoriesOf(await this.http.json(`${HOME}/api/v1/categories`, TTL.categories))
  }

  /** A category's leaderboard of newsletters: its first page. */
  async leaderboard(categoryId: number): Promise<BrpPub[]> {
    return (await this.leaderboardPage(categoryId, 0)).pubs
  }

  /** One page (25 or so) of a category's leaderboard, and whether there is another. */
  async leaderboardPage(categoryId: number, page: number): Promise<{ pubs: BrpPub[]; more: boolean }> {
    const j = await this.http.json(`${HOME}/api/v1/category/public/${categoryId}/all?page=${page}`, TTL.leaderboard)
    const pubs = arr(obj(j).publications)
      .map(p => pubOf(p))
      .filter((p): p is BrpPub => p !== null)
    return { pubs, more: obj(j).more === true && pubs.length > 0 }
  }

  /** A newsletter's posts, newest or most liked first. */
  async archive(pub: BrpPub, sort: 'new' | 'top', limit: number): Promise<BrpCard[]> {
    return (await this.archivePage(pub, sort, limit)).cards
  }

  /** One page of a newsletter's archive and the cursor of the next: Substack pages it by cursor, not offset. */
  async archivePage(pub: BrpPub, sort: 'new' | 'top', limit: number, cursor: string | null = null): Promise<Page> {
    const j = await this.http.json(`${pub.base}/api/v1/archive?sort=${sort}&limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, TTL.archive)
    return { cards: cardsOfArchive(j, pub), next: Array.isArray(j) ? null : str(obj(j).nextCursor) || null }
  }

  /** The newsletters a newsletter recommends, in its own order. */
  async recommendations(pub: BrpPub): Promise<BrpPub[]> {
    if (pub.id === null) return []
    const j = await this.http.json(`${HOME}/api/v1/recommendations/from/${pub.id}`, TTL.recommendations)
    return arr(j)
      .map(r => pubOf(obj(r).recommendedPublication))
      .filter((p): p is BrpPub => p !== null)
  }

  /** One post, with its free part (the whole post when it is free). */
  async post(card: BrpCard): Promise<BrpArticle> {
    const base = originOf(card.url) ?? card.pub.base
    const slug = card.slug ?? slugOf(card.url)
    if (!slug) throw new HttpError(404, 'This post has no address Substack knows')
    return articleOf(await this.http.json(`${base}/api/v1/posts/${encodeURIComponent(slug)}`, TTL.post), card)
  }

  /**
   * The post as Substack serves it to the signed-in reader, asked at the post's home: whether they
   * liked or restacked it, and as much of its body as they may read (all of a subscriber-only post
   * once they subscribe, free or paid).
   */
  async mine(ref: BrpPostRef, slug: string, card: BrpCard, cookie: string): Promise<BrpArticle> {
    return articleOf(await this.http.json(`${signedHome(ref)}/api/v1/posts/${encodeURIComponent(slug)}`, TTL.mine, { cookie }), card)
  }

  /**
   * A post's whole thread, best first. Substack sends every comment in one answer (thousands on a
   * big post) and pages nothing, so the caller pages it. Signed in it is read at the post's home,
   * so each comment says whether the reader liked it.
   */
  async comments(ref: BrpPostRef, cookie: string | null): Promise<BrpComment[]> {
    const host = cookie ? signedHome(ref) : ref.base
    const j = await this.http.json(`${host}/api/v1/post/${ref.postId}/comments?token=&all_comments=true&sort=best_first`, TTL.comments, cookie ? { cookie } : {})
    return threadOf(j)
  }

  /** Likes (`on`) or unlikes the post, or one of its comments. */
  async like(ref: BrpPostRef, commentId: number | null, on: boolean, cookie: string): Promise<BrpLiked> {
    const home = signedHome(ref)
    const url = commentId ? `${home}/api/v1/comment/${commentId}/reaction` : `${home}/api/v1/post/${ref.postId}/reaction`
    const pub = commentId ? { publication_id: ref.pubId } : {}
    const body = on ? { reaction: HEART, ...pub } : pub
    const answer = await this.http.write(on ? 'POST' : 'DELETE', url, body, { cookie, origin: home })
    if (!commentId) this.http.forget(`${home}/api/v1/posts/`)
    return likedOf(answer, on)
  }

  /**
   * Restacks (`on`) the post to the reader's followers, or undoes it. This is the plain restack
   * substack.com's own Restack button sends, not a cross-post to a newsletter the reader runs.
   */
  async restack(ref: BrpPostRef, on: boolean, cookie: string): Promise<BrpRestacked> {
    const answer = await this.http.write(on ? 'POST' : 'DELETE', `${HOME}/api/v1/restack/feed`, { postId: ref.postId, commentId: null }, { cookie, origin: HOME })
    if (isHome(ref.home)) this.http.forget(`${ref.home}/api/v1/posts/`)
    return restackedOf(answer, on)
  }

  /** Posts a comment, or a reply to `parentId`. Null when Substack took it but sent nothing readable back. */
  async comment(ref: BrpPostRef, text: string, parentId: number | null, cookie: string): Promise<BrpComment | null> {
    const home = signedHome(ref)
    const body: Record<string, unknown> = { body: text, token: '', publication_id: ref.pubId }
    if (parentId) body.parent_id = parentId
    const answer = await this.http.write('POST', `${home}/api/v1/post/${ref.postId}/comment`, body, { cookie, origin: home })
    this.forgetThread(ref)
    return commentOf(answer)
  }

  /** Deletes one of the reader's own comments. */
  async deleteComment(ref: BrpPostRef, commentId: number, cookie: string): Promise<void> {
    const home = signedHome(ref)
    await this.http.write('DELETE', `${home}/api/v1/comment/${commentId}`, { publication_id: ref.pubId }, { cookie, origin: home })
    this.forgetThread(ref)
  }

  forgetThread(ref: BrpPostRef) {
    this.http.forget(`/api/v1/post/${ref.postId}/comments`)
  }

  /**
   * The reader's Saved list on Substack (their reading list), newest first, a few pages of it.
   * Signed in only; an HttpError 401 when the cookie no longer signs in.
   */
  async saved(cookie: string, maxPages = 5): Promise<SavedPost[]> {
    const out: SavedPost[] = []
    let cursor = ''
    for (let page = 0; page < maxPages; page++) {
      const url = `${HOME}/api/v1/reader/saved?filter=posts${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
      const got = savedOf(await this.http.json(url, TTL.saved, { cookie }))
      out.push(...got.posts)
      if (!got.cursor || got.posts.length === 0) break
      cursor = got.cursor
    }
    const seen = new Set<string>()
    return out.filter(s => (seen.has(s.card.key) ? false : (seen.add(s.card.key), true)))
  }

  /** Saves (`on`) a post to the reader's Saved list on Substack, or takes it off. */
  async save(postId: number, on: boolean, cookie: string): Promise<void> {
    await this.http.write(on ? 'POST' : 'DELETE', `${HOME}/api/v1/posts/saved`, { post_id: postId }, { cookie, origin: HOME })
    this.http.forget('/api/v1/reader/saved')
  }

  async search(q: string): Promise<BrpCard[]> {
    const j = await this.http.json(`${HOME}/api/v1/top/search?query=${encodeURIComponent(q)}&page=0`, TTL.search)
    return dedupe(cardsOfItems(j))
  }
}

/** The post's home, checked again here: a signed-in request never goes anywhere else. */
function signedHome(ref: BrpPostRef): string {
  if (!isHome(ref.home)) throw new HttpError(400, 'This post does not say which Substack newsletter it belongs to')
  return ref.home
}

export function dedupe(cards: BrpCard[]): BrpCard[] {
  const seen = new Set<string>()
  return cards.filter(c => (seen.has(c.key) ? false : (seen.add(c.key), true)))
}
