// Likes, restacks and comments, against a stand-in for Substack: nothing here reaches the network,
// so no test can like, restack, comment or delete for real.
import type { BrpLogin, BrpPostRef } from 'orca'
import { assert, test } from 'orca/testing'
import { Login } from '../src/login.ts'
import { COMMENTS_PAGE, Refused, Service, SESSION_ENDED } from '../src/service.ts'
import { articleOf, commentOf, commentsForOf, homeOf, isHome, likedOf, refusalOf, restackedOf, threadOf } from '../src/substack/api.ts'
import { HttpError } from '../src/substack/http.ts'
import { card, commentRaw, fullPostRaw, pub, pubRaw } from './fixtures.ts'
import { fakeNet, memoryStore, type Route } from './net.ts'

const NOW = Date.parse('2026-11-27T00:00:00Z')
const HOME = 'https://custom.substack.com'
const BASE = 'https://www.custom.blog'
const REF: BrpPostRef = { url: `${BASE}/p/big-one`, base: BASE, home: HOME, postId: 500, pubId: 35 }
const COOKIE = 'substack.sid=abc'

function rig(routes: Route[], cookie: string | null = COOKIE) {
  const net = fakeNet(routes)
  const seen = net.asked
  const secrets = new Map<string, string>(cookie ? [['substackCookie', cookie]] : [])
  const posts: BrpLogin[] = []
  const login = new Login({
    cli: async () => ({ ok: true, result: {} }),
    secrets: { get: async k => secrets.get(k) ?? null, set: async (k, v) => void secrets.set(k, v), delete: async k => void secrets.delete(k) },
    post: s => posts.push(s),
    log: () => {},
    poll: false,
  })
  const service = new Service(net.http, memoryStore() as never, login, () => {}, () => NOW)
  const writes = () => seen.filter(s => s.method !== 'GET')
  return { service, seen, writes, secrets, posts }
}

const subsOk: Route = [/api\/v1\/subscriptions/, () => ({ body: { publications: [pubRaw(35, 'Custom', 'custom')], user: { id: 77, name: 'Sanch' } } })]
const thread = (n: number, extra: (i: number) => Record<string, unknown> = () => ({})) => ({
  comments: Array.from({ length: n }, (_, i) => commentRaw(i + 1, `Reader${i + 1}`, extra(i + 1))),
  automod_hidden_comments: [],
})
const threadRoute = (body: unknown): Route => [/\/api\/v1\/post\/500\/comments/, () => ({ body })]

// ---------- reading Substack's shapes ----------

test('a comment reads its author, time, hearts, whether you liked it, and its replies', () => {
  const c = commentOf(
    commentRaw(1, 'Priya', {
      reaction: '❤',
      reactions: { '❤': 29 },
      metadata: { is_author: true },
      children: [commentRaw(2, 'Ben'), commentRaw(3, 'Gone', { deleted: true, body: null, name: null })],
    }),
  )
  assert.ok(c)
  assert.equal(c.name, 'Priya')
  assert.equal(c.likes, 29)
  assert.equal(c.liked, true)
  assert.equal(c.byAuthor, true)
  assert.equal(c.userId, 10)
  assert.equal(c.date, Date.parse('2026-11-25T20:18:18.177Z'))
  assert.match(c.body, /second paragraph/)
  // a deleted reply with no replies of its own is left out
  assert.deepEqual(
    c.replies.map(r => r.name),
    ['Ben'],
  )
  assert.equal(commentOf({ body: 'no id' }), null)
})

test('a deleted comment stays when it has replies, without its text', () => {
  const list = threadOf({ comments: [commentRaw(1, 'X', { deleted: true, children: [commentRaw(2, 'Y')] })] })
  assert.equal(list.length, 1)
  assert.equal(list[0].deleted, true)
  assert.equal(list[0].body, '')
  assert.equal(list[0].replies[0].name, 'Y')
})

test('a post knows its id, its newsletter home, its hearts and who may comment', () => {
  const c = card(`${BASE}/p/big-one`, pub('Custom', BASE, 35))
  const a = articleOf(fullPostRaw(), c)
  assert.deepEqual(a.ref, REF)
  assert.equal(a.likes, 209)
  assert.equal(a.liked, false)
  assert.equal(a.commentCount, 44)
  assert.equal(a.commentsFor, 'everyone')
  assert.equal(articleOf(fullPostRaw({ write_comment_permissions: 'only_paid' }), c).commentsFor, 'paid')
  assert.equal(articleOf(fullPostRaw({ reaction: '❤' }), c).liked, true)
  assert.equal(articleOf({ title: 'no id', slug: 'x' }, c).ref, null)
  assert.equal(commentsForOf('none'), 'nobody')
  assert.equal(a.restacks, 17)
  assert.equal(a.restacked, false)
  assert.equal(articleOf(fullPostRaw({ restacked: true }), c).restacked, true)
})

test('the session cookie only ever goes to a *.substack.com address', () => {
  assert.equal(isHome('https://custom.substack.com'), true)
  assert.equal(isHome('https://www.custom.blog'), false)
  assert.equal(isHome('https://substack.com.evil.com'), false)
  assert.equal(isHome('http://custom.substack.com'), false)
  assert.equal(isHome('https://custom.substack.com/x'), false)
  assert.equal(isHome('https://www.substack.com'), false)
  // with no subdomain in the post or the card, and a custom domain, there is no home
  const c = card('https://www.other.blog/p/x', pub('Other', 'https://www.other.blog', 9))
  assert.equal(homeOf({ publication_id: 9 }, c), null)
  assert.equal(homeOf({}, card('https://alpha.substack.com/p/x', pub('A', 'https://alpha.substack.com'))), 'https://alpha.substack.com')
})

test('a like answer gives the new count when it has one', () => {
  assert.deepEqual(likedOf({ reaction: '❤', reactions: { '❤': 11 } }, true), { liked: true, likes: 11 })
  assert.deepEqual(likedOf(null, false), { liked: false, likes: null })
  assert.equal(refusalOf('{"errors":[{"msg":"Only paid subscribers can comment"}]}'), 'Only paid subscribers can comment')
  assert.equal(refusalOf('<html>'), null)
})

test('a restack answer gives the new count when it sends the post back', () => {
  assert.deepEqual(restackedOf({ post: { id: 500, restacks: 18 } }, true), { restacked: true, restacks: 18 })
  assert.deepEqual(restackedOf(null, false), { restacked: false, restacks: null })
})

// ---------- reading a thread ----------

test('signed out, the thread is read from the post own address without a cookie, 20 threads a page', async () => {
  const r = rig([threadRoute(thread(45))], null)
  const first = await r.service.comments(REF)
  assert.equal(first.comments.length, COMMENTS_PAGE)
  assert.equal(first.next, COMMENTS_PAGE)
  assert.equal(first.top, 45)
  assert.equal(first.canWrite, false)
  assert.equal(first.me, null)
  const third = await r.service.comments(REF, 40)
  assert.equal(third.comments.length, 5)
  assert.equal(third.next, null)
  // Substack sends the whole thread once; the pages come from that one answer
  assert.equal(r.seen.length, 1)
  assert.ok(r.seen[0].url.startsWith(`${BASE}/api/v1/post/500/comments`))
  assert.equal(r.seen[0].cookie, undefined)
})

test('signed in, the thread is read at the newsletter home with the cookie, and knows who you are', async () => {
  const r = rig([subsOk, threadRoute(thread(2, i => (i === 2 ? { reaction: '❤', user_id: 77 } : {})))])
  const t = await r.service.comments(REF)
  assert.equal(t.canWrite, true)
  assert.equal(t.me, 77)
  assert.equal(t.comments[1].liked, true)
  const read = r.seen.find(s => s.url.includes('/comments'))
  assert.ok(read?.url.startsWith(`${HOME}/`))
  assert.equal(read?.cookie, COOKIE)
})

test('signed in on a post whose home is unknown, the thread is read-only and the cookie stays home', async () => {
  const r = rig([subsOk, threadRoute(thread(1))])
  const t = await r.service.comments({ ...REF, home: null })
  assert.equal(t.canWrite, false)
  assert.match(t.note ?? '', /Open the original/)
  for (const s of r.seen) if (s.cookie) assert.ok(isHome(new URL(s.url).origin) || new URL(s.url).origin === 'https://substack.com', s.url)
})

test('a dead session found while reading comments signs out with the note, and the thread still shows', async () => {
  const r = rig([[/api\/v1\/subscriptions/, () => ({ status: 401, body: {} })], threadRoute(thread(3))])
  const t = await r.service.comments(REF)
  assert.equal(t.canWrite, false)
  assert.equal(t.note, SESSION_ENDED)
  assert.equal(t.comments.length, 3)
  assert.equal(r.secrets.has('substackCookie'), false)
  assert.equal(r.posts.at(-1)?.state, 'out')
  assert.equal(r.posts.at(-1)?.note, SESSION_ENDED)
})

test('comments Substack fails to send say so', async () => {
  const r = rig([threadRoute('nope')], null)
  await assert.rejects(r.service.comments(REF), (err: unknown) => err instanceof Refused && /did not send the comments/.test(err.message))
})

// ---------- likes ----------

test('a like goes to the newsletter home with the cookie and the heart, and an unlike takes it back', async () => {
  const r = rig([subsOk, [/\/api\/v1\/post\/500\/reaction/, () => ({ body: { reaction: '❤', reactions: { '❤': 210 } } })]])
  const on = await r.service.like(REF, null, true)
  assert.deepEqual(on, { liked: true, likes: 210 })
  const off = await r.service.like(REF, null, false)
  assert.equal(off.liked, false)
  const [w1, w2] = r.writes()
  assert.equal(w1.method, 'POST')
  assert.equal(w1.url, `${HOME}/api/v1/post/500/reaction`)
  assert.deepEqual(w1.body, { reaction: '❤' })
  assert.equal(w1.cookie, COOKIE)
  assert.equal(w1.origin, HOME)
  assert.equal(w2.method, 'DELETE')
})

test('a comment like names the newsletter, as Substack own page does', async () => {
  const r = rig([[/\/api\/v1\/comment\/7\/reaction/, () => ({ body: {} })]])
  await r.service.like(REF, 7, true)
  assert.deepEqual(r.writes()[0].body, { reaction: '❤', publication_id: 35 })
  assert.equal(r.writes()[0].url, `${HOME}/api/v1/comment/7/reaction`)
})

test('signed out, nothing is sent for a like, a comment or a delete', async () => {
  const r = rig([], null)
  await assert.rejects(r.service.like(REF, null, true), (err: unknown) => err instanceof Refused && /Sign in/.test(err.message))
  await assert.rejects(r.service.comment(REF, 'hi', null), (err: unknown) => err instanceof Refused)
  await assert.rejects(r.service.uncomment(REF, 1), (err: unknown) => err instanceof Refused)
  assert.equal(r.seen.length, 0)
})

test('a write is never sent anywhere but a *.substack.com home', async () => {
  const r = rig([])
  await assert.rejects(r.service.like({ ...REF, home: 'https://www.custom.blog' }, null, true), (err: unknown) => err instanceof Refused)
  await assert.rejects(r.service.comment({ ...REF, home: null }, 'hi', null), (err: unknown) => err instanceof Refused)
  assert.equal(r.writes().length, 0)
})

test('a 401 on a like signs out with the note the panel shows, instead of failing quietly', async () => {
  const r = rig([[/reaction/, () => ({ status: 401, body: {} })]])
  await assert.rejects(r.service.like(REF, null, true), (err: unknown) => err instanceof Refused && err.message === SESSION_ENDED && err.signedOut)
  assert.equal(r.secrets.has('substackCookie'), false)
  assert.equal(r.posts.at(-1)?.state, 'out')
  assert.equal(r.posts.at(-1)?.note, SESSION_ENDED)
})

test('a 403 with a live session is a refusal of that write, and the reader stays signed in', async () => {
  const r = rig([subsOk, [/\/comment$/, () => ({ status: 403, body: { errors: [{ msg: 'Only paid subscribers can comment on this post' }] } })]])
  await assert.rejects(r.service.comment(REF, 'hello', null), (err: unknown) => err instanceof Refused && /HTTP 403/.test(err.message) && /paid subscribers/.test(err.message) && !err.signedOut)
  assert.equal(r.secrets.has('substackCookie'), true)
})

test('a 403 with a dead session signs out', async () => {
  const r = rig([
    [/api\/v1\/subscriptions/, () => ({ status: 401, body: {} })],
    [/reaction/, () => ({ status: 403, body: {} })],
  ])
  await assert.rejects(r.service.like(REF, null, true), (err: unknown) => err instanceof Refused && err.message === SESSION_ENDED)
  assert.equal(r.secrets.has('substackCookie'), false)
})

// ---------- restacks ----------

const restackRoute = (status = 200, body: unknown = { post: { id: 500, restacks: 18 } }): Route => [/^https:\/\/substack\.com\/api\/v1\/restack\/feed$/, () => ({ status, body })]

test('signed in, a post says whether you restacked it, read at its home', async () => {
  const r = rig([
    [/^https:\/\/www\.custom\.blog\/api\/v1\/posts\/big-one/, () => ({ body: fullPostRaw() })],
    [/^https:\/\/custom\.substack\.com\/api\/v1\/posts\/big-one/, () => ({ body: fullPostRaw({ restacked: true, restacks: 18, reaction: '❤' }) })],
  ])
  const a = await r.service.article(card(`${BASE}/p/big-one`, pub('Custom', BASE, 35)))
  assert.equal(a.restacked, true)
  assert.equal(a.restacks, 18)
  assert.equal(a.liked, true)
  assert.equal(r.seen.find(s => s.url.startsWith(HOME))?.cookie, COOKIE)
})

test('a restack goes to substack.com with the cookie and the post id, and an undo takes it back', async () => {
  const r = rig([restackRoute()])
  assert.deepEqual(await r.service.restack(REF, true), { restacked: true, restacks: 18 })
  assert.deepEqual(await r.service.restack(REF, false), { restacked: false, restacks: 18 })
  const [w1, w2] = r.writes()
  assert.equal(w1.method, 'POST')
  assert.equal(w1.url, 'https://substack.com/api/v1/restack/feed')
  assert.deepEqual(w1.body, { postId: 500, commentId: null })
  assert.equal(w1.cookie, COOKIE)
  assert.equal(w1.origin, 'https://substack.com')
  assert.equal(w2.method, 'DELETE')
  assert.deepEqual(w2.body, { postId: 500, commentId: null })
})

test('a restack does not need the newsletter home: it is the reader own act on substack.com', async () => {
  const r = rig([restackRoute()])
  await r.service.restack({ ...REF, home: null }, true)
  assert.equal(r.writes().length, 1)
  assert.ok(r.seen.every(s => s.url.startsWith('https://substack.com/')))
})

test('signed out, nothing is sent for a restack', async () => {
  const r = rig([restackRoute()], null)
  await assert.rejects(r.service.restack(REF, true), (err: unknown) => err instanceof Refused && /Sign in to restack/.test(err.message) && err.signedOut)
  assert.equal(r.seen.length, 0)
})

test('the same restack pressed twice at once is sent once', async () => {
  const r = rig([restackRoute()])
  const results = await Promise.allSettled([r.service.restack(REF, true), r.service.restack(REF, true)])
  assert.equal(r.writes().length, 1)
  const no = results.find(x => x.status === 'rejected') as PromiseRejectedResult
  assert.match(String(no.reason.message), /already being sent/)
})

test('a 401 on a restack signs out with the note', async () => {
  const r = rig([restackRoute(401, {})])
  await assert.rejects(r.service.restack(REF, true), (err: unknown) => err instanceof Refused && err.message === SESSION_ENDED && err.signedOut)
  assert.equal(r.secrets.has('substackCookie'), false)
  assert.equal(r.posts.at(-1)?.note, SESSION_ENDED)
})

test('a restack Substack refuses with a live session says why, and the reader stays signed in', async () => {
  const r = rig([subsOk, restackRoute(403, { errors: [{ msg: 'You cannot restack this post' }] })])
  await assert.rejects(r.service.restack(REF, true), (err: unknown) => err instanceof Refused && /restack \(HTTP 403\): You cannot restack this post/.test(err.message) && !err.signedOut)
  assert.equal(r.secrets.has('substackCookie'), true)
})

test('an undo Substack refuses names the undo', async () => {
  const r = rig([restackRoute(500, {})])
  await assert.rejects(r.service.restack(REF, false), (err: unknown) => err instanceof Refused && /undo of the restack \(HTTP 500\)/.test(err.message))
})

// ---------- comments and replies ----------

test('a comment posts its text to the post at its home, and a reply names its parent', async () => {
  const r = rig([[/\/api\/v1\/post\/500\/comment$/, () => ({ body: commentRaw(900, 'Sanch', { user_id: 77, body: 'Nice post' }) })]])
  const c = await r.service.comment(REF, '  Nice post  ', null)
  assert.equal(c.id, 900)
  assert.equal(c.body, 'Nice post')
  await r.service.comment(REF, 'Agreed', 12)
  const [w1, w2] = r.writes()
  assert.equal(w1.url, `${HOME}/api/v1/post/500/comment`)
  assert.equal(w1.method, 'POST')
  assert.deepEqual(w1.body, { body: 'Nice post', token: '', publication_id: 35 })
  assert.deepEqual(w2.body, { body: 'Agreed', token: '', publication_id: 35, parent_id: 12 })
})

test('the same comment sent twice at once is posted once', async () => {
  const r = rig([[/\/comment$/, () => ({ body: commentRaw(901, 'Sanch') })]])
  const results = await Promise.allSettled([r.service.comment(REF, 'Once only', null), r.service.comment(REF, 'Once only', null)])
  assert.equal(r.writes().length, 1)
  assert.equal(results.filter(x => x.status === 'fulfilled').length, 1)
  const no = results.find(x => x.status === 'rejected') as PromiseRejectedResult
  assert.match(String(no.reason.message), /already being sent/)
})

test('an empty or overlong comment is not sent', async () => {
  const r = rig([])
  await assert.rejects(r.service.comment(REF, '   ', null), (err: unknown) => err instanceof Refused)
  await assert.rejects(r.service.comment(REF, 'x'.repeat(10_001), null), (err: unknown) => err instanceof Refused)
  assert.equal(r.seen.length, 0)
})

test('a comment Substack took but sent back nothing readable for still shows', async () => {
  const r = rig([[/\/comment$/, () => ({ body: '' })]])
  const c = await r.service.comment(REF, 'Hi there', null)
  assert.equal(c.body, 'Hi there')
  assert.ok(c.id < 0)
})

test('only your own comment can be deleted, and only after Substack says who you are', async () => {
  const r = rig([subsOk, threadRoute(thread(2, i => (i === 1 ? { user_id: 77 } : {}))), [/\/api\/v1\/comment\/\d+$/, () => ({ body: {} })]])
  await r.service.comments(REF)
  await assert.rejects(r.service.uncomment(REF, 2), (err: unknown) => err instanceof Refused && /your own/.test(err.message))
  assert.equal(r.writes().length, 0)
  await r.service.uncomment(REF, 1)
  const [w] = r.writes()
  assert.equal(w.method, 'DELETE')
  assert.equal(w.url, `${HOME}/api/v1/comment/1`)
  assert.deepEqual(w.body, { publication_id: 35 })
})

test('a write is never answered from the cache, and a new comment drops the kept thread', async () => {
  let n = 0
  const r = rig([subsOk, threadRoute(thread(1)), [/reaction/, () => ({ body: { reactions: { '❤': ++n } } })], [/\/comment$/, () => ({ body: commentRaw(5, 'S') })]])
  await r.service.like(REF, null, true)
  await r.service.like(REF, null, true)
  assert.equal(r.writes().length, 2)
  await r.service.comments(REF)
  const reads = () => r.seen.filter(s => s.url.includes('/comments')).length
  assert.equal(reads(), 1)
  await r.service.comment(REF, 'new one', null)
  await r.service.comments(REF)
  assert.equal(reads(), 2)
})

test('the write helper throws with Substack own answer, which reads the reason', async () => {
  const r = rig([[/reaction/, () => ({ status: 429, body: { error: 'Slow down' } })]])
  await assert.rejects(r.service.like(REF, null, true), (err: unknown) => err instanceof Refused && /429/.test(err.message) && /Slow down/.test(err.message))
  assert.ok(new HttpError(500, 'x', 'body').body === 'body')
})

// ---------- posts only subscribers may read ----------

const longBody = (n: number) => `<p>${Array.from({ length: n }, (_, i) => `w${i}`).join(' ')}</p>`
const gated = (n: number, extra: Record<string, unknown> = {}) => fullPostRaw({ audience: 'only_subscribers', wordcount: 100, free_unlock_required: true, body_html: longBody(n), ...extra })

test('signed out, a subscriber-only post is its opening, walled for subscribers', async () => {
  const r = rig([[/^https:\/\/www\.custom\.blog\/api\/v1\/posts\/big-one/, () => ({ body: gated(30) })]], null)
  const a = await r.service.article(card(`${BASE}/p/big-one`, pub('Custom', BASE, 35)))
  assert.equal(a.preview, true)
  assert.equal(a.wall, 'subscribers')
  assert.ok(r.seen.every(s => s.cookie === undefined))
})

test('signed in and subscribed, a subscriber-only post is read whole at its home with the session', async () => {
  const r = rig([
    [/^https:\/\/www\.custom\.blog\/api\/v1\/posts\/big-one/, (_, cookie) => ({ body: cookie ? gated(100, { free_unlock_required: false }) : gated(30) })],
    [/^https:\/\/custom\.substack\.com\/api\/v1\/posts\/big-one/, (_, cookie) => ({ body: cookie ? gated(100, { free_unlock_required: false }) : gated(30) })],
  ])
  const a = await r.service.article(card(`${BASE}/p/big-one`, pub('Custom', BASE, 35)))
  assert.equal(a.preview, false)
  assert.equal(a.wall, null)
  assert.equal(a.html, longBody(100))
  // the session went only to the newsletter's substack.com home, never to its own domain
  assert.equal(r.seen.find(s => s.url.startsWith(HOME))?.cookie, COOKIE)
  assert.ok(r.seen.filter(s => s.url.startsWith(BASE)).every(s => s.cookie === undefined))
})

test('signed in but not subscribed, the post stays walled for subscribers', async () => {
  const r = rig([
    [/^https:\/\/www\.custom\.blog\/api\/v1\/posts\/big-one/, () => ({ body: gated(30) })],
    [/^https:\/\/custom\.substack\.com\/api\/v1\/posts\/big-one/, () => ({ body: gated(30) })],
  ])
  const a = await r.service.article(card(`${BASE}/p/big-one`, pub('Custom', BASE, 35)))
  assert.equal(a.preview, true)
  assert.equal(a.wall, 'subscribers')
})

test('a signed-in answer with no body keeps the public one', async () => {
  const r = rig([
    [/^https:\/\/www\.custom\.blog\/api\/v1\/posts\/big-one/, () => ({ body: gated(30) })],
    [/^https:\/\/custom\.substack\.com\/api\/v1\/posts\/big-one/, () => ({ body: gated(0, { body_html: '', reaction: '❤' }) })],
  ])
  const a = await r.service.article(card(`${BASE}/p/big-one`, pub('Custom', BASE, 35)))
  assert.equal(a.html, longBody(30))
  assert.equal(a.liked, true)
})

test('a paid post stays a paid preview for a reader who has not paid', async () => {
  const paid = fullPostRaw({ audience: 'only_paid', wordcount: 100, body_html: longBody(20) })
  const r = rig([
    [/^https:\/\/www\.custom\.blog\/api\/v1\/posts\/big-one/, () => ({ body: paid })],
    [/^https:\/\/custom\.substack\.com\/api\/v1\/posts\/big-one/, () => ({ body: paid })],
  ])
  const a = await r.service.article(card(`${BASE}/p/big-one`, pub('Custom', BASE, 35)))
  assert.equal(a.preview, true)
  assert.equal(a.wall, 'paid')
  assert.equal(a.paid, true)
})
