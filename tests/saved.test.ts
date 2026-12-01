import type { BrpLogin } from 'orca'
import { assert, test } from 'orca/testing'
import { Login } from '../src/login.ts'
import { Service } from '../src/service.ts'
import { savedOf } from '../src/substack/api.ts'
import { card, postRaw, pub, pubRaw } from './fixtures.ts'
import { fakeNet, memoryStore, type Route } from './net.ts'

const NOW = Date.parse('2026-11-30T00:00:00Z')
const ALPHA = 'https://alpha.substack.com'

function rig(routes: Route[], cookie: string | null = null) {
  const net = fakeNet(routes)
  const store = memoryStore()
  const secrets = new Map<string, string>(cookie ? [['substackCookie', cookie]] : [])
  const posts: BrpLogin[] = []
  const logs: string[] = []
  const login = new Login({
    cli: async () => ({ ok: true, result: {} }),
    secrets: { get: async k => secrets.get(k) ?? null, set: async (k, v) => void secrets.set(k, v), delete: async k => void secrets.delete(k) },
    post: s => posts.push(s),
    log: () => {},
    poll: false,
  })
  const service = new Service(net.http, store as never, login, m => logs.push(m), () => NOW)
  return { service, net, store, secrets, posts, logs }
}

/** A page of Substack's Saved list, shaped like substack.com's own /api/v1/reader/saved answer. */
const savedPage = (ids: number[], nextCursor: string | null = null) => ({
  items: [
    ...ids.map(id => ({ entity_key: `p-${id}`, type: 'post', post: postRaw(id, `s${id}`, ALPHA), publication: pubRaw(1, 'Alpha', 'alpha') })),
    // a saved note is not a post: left out
    { entity_key: 'c-1', type: 'comment', comment: { id: 1, body: 'a note' } },
  ],
  nextCursor,
})

const localCard = (slug: string) => card(`https://local.substack.com/p/${slug}`, pub('Local', 'https://local.substack.com'))

test("Substack's saved answer is read into posts with their ids, notes left out", () => {
  const got = savedOf(savedPage([7, 8], 'next'))
  assert.deepEqual(
    got.posts.map(s => [s.card.key, s.postId]),
    [
      [`${ALPHA}/p/s7`, 7],
      [`${ALPHA}/p/s8`, 8],
    ],
  )
  assert.equal(got.cursor, 'next')
  // the older inbox shape: posts with their publications beside them
  const inbox = savedOf({ posts: [postRaw(9, 's9', ALPHA)], publications: [pubRaw(1, 'Alpha', 'alpha')] })
  assert.equal(inbox.posts[0].card.pub.name, 'Alpha')
  assert.equal(inbox.posts[0].postId, 9)
})

test('signed in, Saved is the Substack saves then the bookmarks kept here, each once', async () => {
  const r = rig(
    [
      [/reader\/saved\?filter=posts&cursor=p2/, () => ({ body: savedPage([3]) })],
      [/reader\/saved\?filter=posts$/, () => ({ body: savedPage([1, 2], 'p2') })],
    ],
    'substack.sid=abc',
  )
  // one bookmark here is also saved on Substack, one is only here
  await r.store.set('saved', [card(`${ALPHA}/p/s2`, pub('Alpha', ALPHA)), localCard('only-here')] as never)
  const s = await r.service.saved()
  assert.equal(s.source, 'substack')
  assert.equal(s.note, null)
  assert.deepEqual(
    s.cards.map(c => c.key),
    [`${ALPHA}/p/s1`, `${ALPHA}/p/s2`, `${ALPHA}/p/s3`, 'https://local.substack.com/p/only-here'],
  )
  const reads = r.net.asked.filter(a => a.url.includes('/reader/saved'))
  assert.equal(reads.length, 2)
  assert.ok(reads.every(a => a.cookie === 'substack.sid=abc' && a.url.startsWith('https://substack.com/')))
})

test('signed out, Saved is the bookmarks kept here with a note to sign in, and Substack is not asked', async () => {
  const r = rig([])
  await r.store.set('saved', [localCard('a')] as never)
  const s = await r.service.saved()
  assert.equal(s.source, 'local')
  assert.deepEqual(
    s.cards.map(c => c.key),
    ['https://local.substack.com/p/a'],
  )
  assert.match(s.note ?? '', /Sign in/)
  assert.equal(r.net.asked.length, 0)
})

test("when Substack's saves can't be read, Saved is the bookmarks here with why", async () => {
  const r = rig([[/reader\/saved/, () => ({ status: 500, body: 'oops' })]], 'substack.sid=abc')
  await r.store.set('saved', [localCard('a')] as never)
  const s = await r.service.saved()
  assert.equal(s.source, 'local')
  assert.equal(s.cards.length, 1)
  assert.match(s.note ?? '', /could not be read \(HTTP 500\)/)
  // still signed in: a server error is not a dead session
  assert.equal(r.secrets.has('substackCookie'), true)
})

test('a session Substack refuses for Saved signs out and keeps the bookmarks here', async () => {
  const r = rig([[/reader\/saved/, () => ({ status: 401, body: { errors: [{ msg: 'Please sign in' }] } })]], 'substack.sid=dead')
  await r.store.set('saved', [localCard('a')] as never)
  const s = await r.service.saved()
  assert.equal(s.source, 'local')
  assert.equal(s.cards.length, 1)
  assert.match(s.note ?? '', /session ended/)
  assert.equal(r.secrets.has('substackCookie'), false)
  assert.equal(r.posts.at(-1)?.state, 'out')
})

test('signed in, bookmarking saves on Substack too, by the post id, and unbookmarking unsaves', async () => {
  const r = rig(
    [
      [/api\/v1\/posts\/saved/, () => ({ body: {} })],
      [/local\.substack\.com\/api\/v1\/posts\/fresh/, () => ({ body: postRaw(42, 'fresh', 'https://local.substack.com') })],
    ],
    'substack.sid=abc',
  )
  const c = localCard('fresh')
  let lib = await r.service.mark(c, { saved: true })
  assert.equal(lib.note, null)
  assert.equal(lib.saved.length, 1)
  lib = await r.service.mark(c, { saved: false })
  assert.equal(lib.note, null)
  assert.equal(lib.saved.length, 0)
  const writes = r.net.asked.filter(a => a.url === 'https://substack.com/api/v1/posts/saved')
  assert.deepEqual(
    writes.map(w => [w.method, w.body]),
    [
      ['POST', { post_id: 42 }],
      ['DELETE', { post_id: 42 }],
    ],
  )
  assert.ok(writes.every(w => w.cookie === 'substack.sid=abc' && w.origin === 'https://substack.com'))
})

test('unsaving a post from the Substack list uses its known id, with no lookup', async () => {
  const r = rig(
    [
      [/reader\/saved/, () => ({ body: savedPage([5]) })],
      [/api\/v1\/posts\/saved/, () => ({ body: {} })],
    ],
    'substack.sid=abc',
  )
  const s = await r.service.saved()
  const lib = await r.service.mark(s.cards[0], { saved: false })
  assert.equal(lib.note, null)
  assert.ok(!r.net.asked.some(a => a.url.includes('/api/v1/posts/s5')))
  const del = r.net.asked.find(a => a.method === 'DELETE')
  assert.deepEqual(del?.body, { post_id: 5 })
})

test('signed out, bookmarking stays here only and sends nothing to Substack', async () => {
  const r = rig([])
  const lib = await r.service.mark(localCard('a'), { saved: true })
  assert.equal(lib.saved.length, 1)
  assert.equal(lib.note, null)
  assert.equal(r.net.asked.length, 0)
})

test('a save Substack refuses is kept here, and the note says it is not on Substack', async () => {
  const r = rig(
    [
      [/api\/v1\/posts\/saved/, () => ({ status: 500, body: 'oops' })],
      [/local\.substack\.com\/api\/v1\/posts\/fresh/, () => ({ body: postRaw(42, 'fresh', 'https://local.substack.com') })],
    ],
    'substack.sid=abc',
  )
  const lib = await r.service.mark(localCard('fresh'), { saved: true })
  assert.equal(lib.saved.length, 1)
  assert.match(lib.note ?? '', /Saved here, but not on Substack \(HTTP 500\)/)
})
