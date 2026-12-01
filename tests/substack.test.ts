import { assert, test } from 'orca/testing'
import { articleOf, cardOf, cardsOfArchive, cardsOfItems, categoriesOf, pubOf, slugOf, SubstackApi, subscriptionsOf } from '../src/substack/api.ts'
import { feedUrl, parseRss } from '../src/substack/rss.ts'
import { postRaw, pubRaw, RSS } from './fixtures.ts'
import { fakeNet } from './net.ts'

test('a newsletter lives on its own domain when it has one, else on its substack.com subdomain', () => {
  assert.equal(pubOf(pubRaw(1, 'A', 'alpha'))?.base, 'https://alpha.substack.com')
  assert.equal(pubOf(pubRaw(2, 'B', 'beta', 'www.beta.blog'))?.base, 'https://www.beta.blog')
  assert.equal(pubOf({ ...pubRaw(3, 'C', 'gamma', 'gamma.com'), custom_domain_optional: true })?.base, 'https://gamma.substack.com')
  assert.equal(pubOf({ name: 'no home' }), null)
})

test('a post reads its title, byline, date, cover and whether it is paid', () => {
  const p = pubOf(pubRaw(1, 'A', 'alpha'))
  const c = cardOf(postRaw(5, 'hello', 'https://alpha.substack.com', { audience: 'only_paid' }), p)
  assert.ok(c)
  assert.equal(c.key, 'https://alpha.substack.com/p/hello')
  assert.equal(c.author, 'Ada Writer')
  assert.equal(c.paid, true)
  assert.equal(c.words, 920)
  assert.equal(c.date, Date.parse('2026-11-20T10:00:00.000Z'))
  assert.equal(cardOf({ slug: 'x' }, p), null)
  assert.equal(slugOf('https://www.noahpinion.blog/p/why-the-new-right?utm=1'), 'why-the-new-right')
})

test('the home feed keeps posts and leaves out notes and comments', () => {
  const items = {
    items: [
      { type: 'comment', post: null },
      { type: 'post', post: postRaw(1, 'one', 'https://alpha.substack.com'), publication: pubRaw(1, 'A', 'alpha') },
      { type: 'post', post: postRaw(2, 'two', 'https://www.beta.blog'), publication: null },
    ],
    nextCursor: 'abc',
  }
  const cards = cardsOfItems(items)
  assert.deepEqual(
    cards.map(c => [c.key, c.pub.base]),
    [
      ['https://alpha.substack.com/p/one', 'https://alpha.substack.com'],
      ['https://www.beta.blog/p/two', 'https://www.beta.blog'],
    ],
  )
})

test('an archive answers as { posts } or a bare list, and teaches the newsletter its id', () => {
  const p = { id: null, name: 'A', base: 'https://alpha.substack.com', subdomain: 'alpha', logo: null, description: null }
  const raw = [postRaw(1, 'one', p.base, { publication_id: 77 })]
  assert.equal(cardsOfArchive(raw, p)[0].pub.id, 77)
  assert.equal(cardsOfArchive({ posts: raw }, p).length, 1)
})

test('categories are the active top-level ones', () => {
  const cats = categoriesOf([
    { id: 4, name: 'Technology', slug: 'technology', active: true, parent_tag_id: null, type: 'category', leaderboard_enabled: true },
    { id: 5, name: 'Old', slug: 'old', active: false, parent_tag_id: null },
    { id: 6, name: 'Sub', slug: 'sub', active: true, parent_tag_id: 4 },
  ])
  assert.deepEqual(cats, [{ id: 4, name: 'Technology', slug: 'technology' }])
})

test('subscriptions read from either of their shapes, once each', () => {
  const s = subscriptionsOf({
    publications: [pubRaw(1, 'A', 'alpha')],
    subscriptions: [{ publication: pubRaw(1, 'A', 'alpha') }, { publication: pubRaw(2, 'B', 'beta') }],
    user: { name: 'Sanch' },
  })
  assert.deepEqual(
    s.pubs.map(p => p.name),
    ['A', 'B'],
  )
  assert.equal(s.who, 'Sanch')
})

test('a paid post is its free preview, marked as one', () => {
  const p = pubOf(pubRaw(1, 'A', 'alpha'))
  const c = cardOf(postRaw(5, 'hello', 'https://alpha.substack.com'), p)
  assert.ok(c)
  const a = articleOf({ ...postRaw(5, 'hello', 'https://alpha.substack.com', { audience: 'only_paid' }), body_html: '<p>free part</p>' }, c)
  assert.equal(a.preview, true)
  assert.equal(a.paid, true)
  assert.equal(a.html, '<p>free part</p>')
  const free = articleOf({ ...postRaw(5, 'hello', 'https://alpha.substack.com'), body_html: '<p>all</p>' }, c)
  assert.equal(free.preview, false)
  assert.equal(free.wall, null)
})

const words = (n: number) => `<p>${Array.from({ length: n }, (_, i) => `w${i}`).join(' ')}</p>`

test('a subscriber-only post cut short is a preview walled for subscribers, not a paid post', () => {
  const p = pubOf(pubRaw(1, 'A', 'alpha'))
  const raw = postRaw(5, 'hello', 'https://alpha.substack.com', { audience: 'only_subscribers', wordcount: 100, free_unlock_required: true })
  const c = cardOf(raw, p)
  assert.ok(c)
  assert.equal(c.paid, false)
  const a = articleOf({ ...raw, body_html: words(40) }, c)
  assert.equal(a.preview, true)
  assert.equal(a.wall, 'subscribers')
  assert.equal(a.paid, false)
})

test('a subscriber-only post sent whole is shown whole', () => {
  const p = pubOf(pubRaw(1, 'A', 'alpha'))
  const raw = postRaw(5, 'hello', 'https://alpha.substack.com', { audience: 'only_subscribers', wordcount: 100 })
  const c = cardOf(raw, p)
  assert.ok(c)
  const a = articleOf({ ...raw, body_html: words(98) }, c)
  assert.equal(a.preview, false)
  assert.equal(a.wall, null)
})

test('without a word count, Substack saying the post needs unlocking marks it cut short', () => {
  const p = pubOf(pubRaw(1, 'A', 'alpha'))
  const raw = postRaw(5, 'hello', 'https://alpha.substack.com', { audience: 'only_subscribers', wordcount: 0 })
  const c = cardOf(raw, p)
  assert.ok(c)
  assert.equal(articleOf({ ...raw, body_html: words(5), free_unlock_required: true }, c).wall, 'subscribers')
  assert.equal(articleOf({ ...raw, body_html: words(5), free_unlock_required: false }, c).preview, false)
})

test('RSS gives the newsletter and its newest posts', () => {
  const { pub, cards } = parseRss(RSS, null)
  assert.ok(pub)
  assert.equal(pub.name, 'The Example Letter')
  assert.equal(pub.base, 'https://example.substack.com')
  assert.equal(pub.logo, 'https://substackcdn.com/image/fetch/logo.png')
  assert.equal(cards.length, 2)
  assert.equal(cards[0].title, 'Fish & chips, ranked')
  assert.equal(cards[0].author, 'Ada Writer')
  assert.equal(cards[0].cover, 'https://substack-post-media.s3.amazonaws.com/fish.jpg')
  assert.equal(cards[0].slug, 'fish-and-chips')
  assert.equal(cards[1].title, 'Second “post”')
  assert.equal(parseRss(RSS, null, 1).cards.length, 1)
  assert.equal(feedUrl({ id: 1, name: 'x', base: 'https://www.x.com', subdomain: 'x', logo: null, description: null }), 'https://x.substack.com/feed')
})

test('posts and newsletters carry the language Substack gives them', () => {
  const p = pubOf({ ...pubRaw(1, 'A', 'alpha'), language: 'es' })
  assert.equal(p?.lang, 'es')
  assert.equal(cardOf(postRaw(1, 'x', 'https://alpha.substack.com'), p)?.lang, 'es')
  assert.equal(cardOf(postRaw(1, 'x', 'https://alpha.substack.com', { language: 'en' }), p)?.lang, 'en')
  assert.equal(cardOf(postRaw(1, 'x', 'https://alpha.substack.com'), pubOf(pubRaw(1, 'A', 'alpha')))?.lang, null)
})

test('archives, the home feed, leaderboards and likes page by what Substack hands back', async () => {
  const net = fakeNet([
    [/archive/, u => ({ body: { posts: [postRaw(1, new URL(u).searchParams.get('cursor') ?? 'first', 'https://alpha.substack.com')], nextCursor: new URL(u).searchParams.get('cursor') ? null : 'c2' } })],
    [/profile\/7/, () => ({ body: { items: [{ type: 'post', post: postRaw(2, 'liked', 'https://alpha.substack.com'), publication: pubRaw(1, 'A', 'alpha') }], nextCursor: 'p2' } })],
    [/category\/public\/4\/all\?page=0/, () => ({ body: { publications: [pubRaw(1, 'A', 'alpha')], more: true } })],
    [/category\/public\/4\/all\?page=1/, () => ({ body: { publications: [], more: true } })],
  ])
  const api = new SubstackApi(net.http)
  const a = pubOf(pubRaw(1, 'A', 'alpha')) as NonNullable<ReturnType<typeof pubOf>>
  const first = await api.archivePage(a, 'new', 12)
  assert.equal(first.next, 'c2')
  const second = await api.archivePage(a, 'new', 12, first.next)
  assert.equal(second.cards[0].slug, 'c2')
  assert.equal(second.next, null)
  const liked = await api.profile(7, 'like')
  assert.equal(liked.cards[0].slug, 'liked')
  assert.equal(liked.next, 'p2')
  assert.match(net.asked.find(x => /profile/.test(x.url))?.url ?? '', /types%5B%5D=like/)
  assert.deepEqual(await api.leaderboardPage(4, 0).then(p => p.more), true)
  // an empty page ends the leaderboard whatever it says
  assert.deepEqual(await api.leaderboardPage(4, 1).then(p => p.more), false)
})
