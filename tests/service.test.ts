import type { BrpLogin } from 'orca'
import { assert, test } from 'orca/testing'
import { Login } from '../src/login.ts'
import { MORE, PAGE, Service } from '../src/service.ts'
import { card, postRaw, pub, pubRaw, RSS } from './fixtures.ts'
import { fakeNet, memoryStore, type Route } from './net.ts'

const NOW = Date.parse('2026-11-27T00:00:00Z')
const recent = (days: number) => new Date(NOW - days * 86_400_000).toISOString()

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
  const clock = { now: NOW }
  const service = new Service(net.http, store as never, login, m => logs.push(m), () => clock.now)
  // the service and the fetcher read separate clocks; moving time moves both
  const advance = (ms: number) => {
    clock.now += ms
    net.advance(ms)
  }
  return { service, net, store, secrets, posts, logs, advance }
}

const subsOk = { body: { publications: [pubRaw(1, 'Alpha', 'alpha')], user: { name: 'Sanch' } } }

const feedItems = (n: number) => ({
  items: Array.from({ length: n }, (_, i) => ({ type: 'post', post: postRaw(i, `f${i}`, 'https://alpha.substack.com'), publication: pubRaw(1, 'Alpha', 'alpha') })),
})

test('signed in, For You starts from Substack own feed, asked with the cookie, and the cookie goes nowhere else', async () => {
  const r = rig(
    [
      [/reader\/feed/, () => ({ body: feedItems(5) })],
      [/api\/v1\/subscriptions/, () => subsOk],
    ],
    'substack.sid=abc',
  )
  const f = await r.service.forYou()
  await r.service.settled()
  assert.equal(f.source, 'substack')
  assert.equal(f.cards.length, 5)
  assert.ok(r.net.asked.some(a => /reader\/feed/.test(a.url) && a.cookie === 'substack.sid=abc'))
  assert.ok(r.net.asked.filter(a => a.cookie).every(a => new URL(a.url).host === 'substack.com'))
})

test('signed in with a session Substack no longer knows, its public feed is not passed off as yours', async () => {
  // Substack answers the home feed for anyone (the public mix, 200) but refuses subscriptions
  // without a live session: the feed alone cannot tell a dead session from a live one.
  const r = rig(
    [
      [/reader\/feed/, () => ({ body: feedItems(5) })],
      [/api\/v1\/subscriptions/, () => ({ status: 401, body: { errors: [{ msg: 'Please sign in' }] } })],
      [/categories/, () => ({ body: [] })],
    ],
    'substack.sid=dead',
  )
  const f = await r.service.forYou(true)
  assert.notEqual(f.source, 'substack')
  assert.match(f.note ?? '', /session ended/)
  assert.equal(r.secrets.has('substackCookie'), false)
  assert.equal(r.posts.at(-1)?.state, 'out')
})

test('signed in, a feed Substack fails to send says so, and the subscriptions still fill For You', async () => {
  const r = rig(
    [
      [/reader\/feed/, (_u, cookie) => (cookie ? { status: 500, body: 'oops' } : { body: feedItems(5) })],
      [/api\/v1\/subscriptions/, () => subsOk],
      [/alpha\.substack\.com\/api\/v1\/archive/, () => ({ body: { posts: [1, 2, 3].map(i => postRaw(i, `sub-${i}`, 'https://alpha.substack.com', { post_date: recent(i) })) } })],
      [/categories/, () => ({ body: [] })],
    ],
    'substack.sid=abc',
  )
  const f = await r.service.forYou(true)
  assert.equal(f.source, 'substack')
  assert.match(f.note ?? '', /500/)
  assert.match(f.note ?? '', /subscriptions/)
  assert.equal(f.cards.length, 3)
  // still signed in: a server error is not a dead session
  assert.equal(r.secrets.has('substackCookie'), true)
  assert.ok(r.logs.some(l => /feed failed/.test(l)))
})

/** A home feed of `pages` pages of `per` posts each, from 20 newsletters, paged by cursor. */
function pagedFeed(pages: number, per: number) {
  return (url: string) => {
    const page = Number(new URL(url).searchParams.get('cursor') ?? 0)
    const items = Array.from({ length: per }, (_, i) => {
      const n = page * per + i
      const sub = `pub${n % 20}`
      return { type: 'post', post: postRaw(n, `f${n}`, `https://${sub}.substack.com`, { post_date: recent((n % 7) / 2) }), publication: pubRaw(100 + (n % 20), `Pub ${n % 20}`, sub) }
    })
    return { body: { items, nextCursor: page + 1 < pages ? String(page + 1) : null } }
  }
}

test('For You serves a big first page, more as asked, and a refresh brings posts not shown before', async () => {
  const r = rig(
    [
      [/reader\/feed/, pagedFeed(12, 20)],
      [/api\/v1\/subscriptions/, () => subsOk],
    ],
    'substack.sid=abc',
  )
  const first = await r.service.forYou()
  assert.equal(first.cards.length, PAGE)
  assert.equal(first.more, true)
  // at most three a page from one newsletter
  const perPub = new Map<string, number>()
  for (const c of first.cards) perPub.set(c.pub.base, (perPub.get(c.pub.base) ?? 0) + 1)
  assert.ok(Math.max(...perPub.values()) <= 3)
  const more = await r.service.forYou(false, true)
  assert.equal(more.cards.length, PAGE + MORE)
  assert.deepEqual(
    more.cards.slice(0, PAGE).map(c => c.key),
    first.cards.map(c => c.key),
  )
  // asked again without a refresh: the same batch, and Substack is not asked
  await r.service.settled()
  const sent = r.net.asked.length
  const again = await r.service.forYou()
  assert.equal(again.cards.length, PAGE + MORE)
  assert.equal(r.net.asked.length, sent)
  // a refresh: a new batch, none of it shown before
  const fresh = await r.service.forYou(true)
  const shown = new Set(more.cards.map(c => c.key))
  assert.equal(fresh.cards.length, PAGE)
  assert.ok(!fresh.cards.some(c => shown.has(c.key)))
  assert.ok(r.logs.some(l => /For You refresh/.test(l)))
  assert.ok(!r.logs.some(l => l.includes('substack.sid')))
})

test('what was shown is remembered: a new session of the panel does not show it again', async () => {
  const routes: Route[] = [
    [/reader\/feed/, pagedFeed(6, 20)],
    [/api\/v1\/subscriptions/, () => subsOk],
  ]
  const r = rig(routes, 'substack.sid=abc')
  const first = await r.service.forYou()
  await r.service.settled()
  // the worker starts again with the same storage
  const again = new Service(fakeNet(routes).http, r.store as never, r.service['login'], () => {}, () => NOW + 60_000)
  const next = await again.forYou()
  const shown = new Set(first.cards.map(c => c.key))
  assert.ok(next.cards.length > 0)
  assert.ok(!next.cards.some(c => shown.has(c.key)))
})

test('signed in, For You draws on subscriptions, what they recommend and what was liked, leaving out the liked posts themselves', async () => {
  const subs = { body: { publications: [pubRaw(1, 'Alpha', 'alpha')], user: { name: 'Sanch', id: 77 } } }
  const archive = (sub: string, n: number) => () => ({ body: { posts: Array.from({ length: n }, (_, i) => postRaw(i + 1, `${sub}-${i}`, `https://${sub}.substack.com`, { post_date: recent(i + 1) })) } })
  const r = rig(
    [
      [/reader\/feed\/profile\/77\?types%5B%5D=like/, () => ({ body: { items: [{ type: 'post', post: postRaw(5, 'liked-one', 'https://liked.substack.com'), publication: pubRaw(5, 'Liked', 'liked') }] } })],
      [/reader\/feed\/profile\/77\?types%5B%5D=restack/, () => ({ body: { items: [] } })],
      [/reader\/feed/, () => ({ body: { items: [] } })],
      [/api\/v1\/subscriptions/, () => subs],
      [/recommendations\/from\/1$/, () => ({ body: [{ recommendedPublication: pubRaw(9, 'Rec', 'rec') }, { recommendedPublication: { ...pubRaw(10, 'Ajeno', 'ajeno'), language: 'es' } }] })],
      [/recommendations\/from/, () => ({ body: [] })],
      [/alpha\.substack\.com\/api\/v1\/archive/, archive('alpha', 2)],
      [/rec\.substack\.com\/api\/v1\/archive/, archive('rec', 2)],
      [/liked\.substack\.com\/api\/v1\/archive/, () => ({ body: { posts: [postRaw(5, 'liked-one', 'https://liked.substack.com'), postRaw(6, 'liked-next', 'https://liked.substack.com', { post_date: recent(1) })] } })],
      [/categories/, () => ({ body: [] })],
    ],
    'substack.sid=abc',
  )
  const f = await r.service.forYou()
  await r.service.settled()
  const keys = f.cards.map(c => c.key)
  assert.ok(keys.includes('https://alpha.substack.com/p/alpha-0'))
  assert.ok(keys.includes('https://rec.substack.com/p/rec-0'))
  assert.ok(keys.includes('https://liked.substack.com/p/liked-next'))
  assert.ok(!keys.includes('https://liked.substack.com/p/liked-one'))
  // a recommended newsletter set to another language is not even asked
  assert.ok(!r.net.asked.some(a => a.url.includes('ajeno.substack.com')))
  // likes are read from the public profile, without the cookie
  assert.ok(r.net.asked.some(a => /profile\/77/.test(a.url) && !a.cookie))
})

test('a session Substack refuses signs out and falls back to picks made here', async () => {
  const r = rig(
    [
      [/reader\/feed/, (_u, cookie) => (cookie ? { status: 401, body: { errors: [] } } : { body: feedItems(0) })],
      [/recommendations\/from\/1/, () => ({ body: [{ recommendedPublication: pubRaw(9, 'Rec', 'rec') }] })],
      [/rec\.substack\.com\/api\/v1\/archive/, () => ({ body: { posts: [postRaw(91, 'rec-new', 'https://rec.substack.com', { post_date: recent(1) })] } })],
      [/alpha\.substack\.com\/api\/v1\/archive/, () => ({ body: { posts: [postRaw(11, 'a-new', 'https://alpha.substack.com', { post_date: recent(2) })] } })],
    ],
    'substack.sid=old',
  )
  await r.service.recordRead(card('https://alpha.substack.com/p/read-it', pub('Alpha', 'https://alpha.substack.com', 1)), 300_000)
  const f = await r.service.forYou()
  assert.equal(f.source, 'local')
  assert.match(f.note ?? '', /session ended/)
  assert.equal(r.secrets.has('substackCookie'), false)
  assert.equal(r.posts.at(-1)?.state, 'out')
  assert.ok(f.cards.some(c => c.key === 'https://rec.substack.com/p/rec-new'))
  // what was already read is not offered again
  assert.ok(!f.cards.some(c => c.key === 'https://alpha.substack.com/p/read-it'))
})

test('with no history and no sign-in, For You is what is trending in the big categories', async () => {
  const r = rig([
    [/categories/, () => ({ body: [{ id: 4, name: 'Technology', slug: 'technology', active: true, parent_tag_id: null }] })],
    [/category\/public\/4/, () => ({ body: { publications: [pubRaw(1, 'Alpha', 'alpha')] } })],
    [
      /alpha\.substack\.com\/api\/v1\/archive/,
      () => ({ body: { posts: [1, 2, 3, 4, 5, 6].map(i => postRaw(i, `p${i}`, 'https://alpha.substack.com', { post_date: recent(i / 2), reaction_count: i * 10 })) } }),
    ],
  ])
  const f = await r.service.forYou()
  assert.equal(f.source, 'popular')
  assert.ok(f.cards.length >= 5)
})

test('paid posts and posts not in English show nowhere until paid ones are asked for', async () => {
  const posts = [
    postRaw(1, 'free', 'https://alpha.substack.com', { post_date: recent(1) }),
    postRaw(2, 'paid', 'https://alpha.substack.com', { post_date: recent(1), audience: 'only_paid' }),
    postRaw(3, 'founding', 'https://alpha.substack.com', { post_date: recent(1), audience: 'founding' }),
    postRaw(4, 'espanol', 'https://alpha.substack.com', { post_date: recent(1), language: 'es' }),
    postRaw(5, 'titulo', 'https://alpha.substack.com', { post_date: recent(1), title: 'Por qué la economía no es lo que parece', subtitle: 'Una mirada a los datos' }),
  ]
  const r = rig([
    [/categories/, () => ({ body: [{ id: 4, name: 'Technology', slug: 'technology', active: true, parent_tag_id: null }] })],
    [/category\/public\/4/, () => ({ body: { publications: [pubRaw(1, 'Alpha', 'alpha')] } })],
    [/alpha\.substack\.com\/api\/v1\/archive/, () => ({ body: { posts } })],
    [/top\/search/, () => ({ body: { items: posts.map(p => ({ type: 'post', post: p, publication: pubRaw(1, 'Alpha', 'alpha') })) } })],
  ])
  assert.deepEqual(await r.service.settings(), { includePaid: false })
  const slugs = (cards: { slug: string | null }[]) => cards.map(c => c.slug).sort()
  assert.deepEqual(slugs((await r.service.forYou()).cards), ['free'])
  assert.deepEqual(slugs((await r.service.search('economy')).cards), ['free'])
  await r.service.follow(pub('Alpha', 'https://alpha.substack.com', 1), true)
  assert.deepEqual(slugs((await r.service.following()).rows[0].latest), ['free'])

  assert.deepEqual(await r.service.setSettings({ includePaid: true }), { includePaid: true })
  assert.deepEqual(r.store.data.get('settings'), { includePaid: true })
  assert.deepEqual(slugs((await r.service.following()).rows[0].latest), ['founding', 'free', 'paid'])
  assert.deepEqual(slugs((await r.service.search('economy')).cards), ['founding', 'free', 'paid'])
  // the batch changed with the setting; the free post was shown already, the paid ones were not
  assert.deepEqual(slugs((await r.service.forYou()).cards), ['founding', 'paid'])
})

test('Explore pages a category: trending and top each a batch, free posts in English only', async () => {
  const host = (u: string) => new URL(u).host
  const r = rig([
    [/categories/, () => ({ body: [{ id: 4, name: 'Technology', slug: 'technology', active: true, parent_tag_id: null }] })],
    [/category\/public\/4/, () => ({ body: { publications: [pubRaw(1, 'Alpha', 'alpha'), pubRaw(2, 'Beta', 'beta'), { ...pubRaw(3, 'Gamma', 'gamma'), language: 'pt' }] } })],
    [
      /sort=new/,
      u => ({
        body: {
          posts: [
            ...[1, 2, 3].map(i => postRaw(i, `new-${i}-${host(u)}`, `https://${host(u)}`, { post_date: recent(i) })),
            postRaw(7, `paid-${host(u)}`, `https://${host(u)}`, { post_date: recent(1), audience: 'only_paid' }),
            postRaw(8, `es-${host(u)}`, `https://${host(u)}`, { post_date: recent(1), language: 'es' }),
          ],
        },
      }),
    ],
    [/sort=top/, u => ({ body: { posts: [postRaw(9, `top-${new URL(u).host}`, `https://${new URL(u).host}`, { reaction_count: 500 })] } })],
  ])
  const ex = await r.service.explore(4)
  assert.equal(ex.category?.name, 'Technology')
  assert.equal(ex.mode, 'trending')
  assert.deepEqual(
    ex.pubs.map(p => p.name),
    ['Alpha', 'Beta'],
  )
  assert.equal(ex.cards.length, 6)
  assert.ok(!r.net.asked.some(a => a.url.includes('gamma.substack.com')))
  const top = await r.service.explore(4, { mode: 'top' })
  assert.equal(top.mode, 'top')
  assert.equal(top.cards.length, 2)
  // asked again, Substack is not
  await r.service.settled()
  const before = r.net.asked.length
  assert.equal((await r.service.explore(4)).cards.length, 6)
  assert.equal(r.net.asked.length, before)
  // everything was shown: a refresh says there is nothing new rather than showing it again
  const fresh = await r.service.explore(4, { refresh: true })
  assert.equal(fresh.cards.length, 0)
  assert.match(fresh.note ?? '', /Nothing new/)
})

test('Following signed out reads each followed newsletter from its RSS feed', async () => {
  const r = rig([[/example\.substack\.com\/feed/, () => ({ body: RSS })]])
  await r.service.follow({ id: null, name: 'The Example Letter', base: 'https://example.substack.com', subdomain: 'example', logo: null, description: null }, true)
  const f = await r.service.following()
  assert.equal(f.source, 'local')
  assert.equal(f.rows.length, 1)
  assert.equal(f.rows[0].followed, true)
  assert.equal(f.rows[0].latest.length, 2)
  await r.service.follow(f.rows[0].pub, false)
  assert.equal((await r.service.following(true)).rows.length, 0)
})

test('Following signed in shows the real subscriptions next to local follows', async () => {
  const r = rig(
    [
      [/api\/v1\/subscriptions/, () => ({ body: { publications: [pubRaw(1, 'Alpha', 'alpha')], user: { name: 'Sanch' } } })],
      [/alpha\.substack\.com\/feed/, () => ({ body: RSS.replaceAll('example', 'alpha') })],
      [/example\.substack\.com\/feed/, () => ({ body: RSS })],
    ],
    'substack.sid=abc',
  )
  await r.service.follow({ id: null, name: 'The Example Letter', base: 'https://example.substack.com', subdomain: 'example', logo: null, description: null }, true)
  const f = await r.service.following()
  assert.equal(f.source, 'substack')
  assert.deepEqual(
    f.rows.map(x => [x.pub.base, x.subscribed, x.followed]).sort(),
    [
      ['https://alpha.substack.com', true, false],
      ['https://example.substack.com', false, true],
    ],
  )
})

test('saved and read marks are kept, and unread undoes read', async () => {
  const r = rig([])
  const c = card('https://a.substack.com/p/x', pub('A', 'https://a.substack.com'))
  let lib = await r.service.mark(c, { saved: true, read: true })
  assert.equal(lib.saved.length, 1)
  assert.ok(c.key in lib.read)
  lib = await r.service.mark(c, { read: false })
  assert.ok(!(c.key in lib.read))
  assert.equal(lib.saved.length, 1)
  lib = await r.service.mark(c, { saved: false })
  assert.equal(lib.saved.length, 0)
})
