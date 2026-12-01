import type { BrpArticle } from 'orca'
import { assert, test } from 'orca/testing'
import { ARTICLE_KEY, type Block, VIEW_KEY, type ViewState, ViewStore, anchorAt, fingerprint, parseArticle, parseView, scrollFor } from '../panel/view.ts'
import { card, pub } from './fixtures.ts'

const words = ['The opening line.', 'A second paragraph, longer.', 'Third: the one being read.', 'Fourth.', 'The end.']
/** Paragraphs laid out one after another, `height` tall each, under a header `head` tall. */
const layout = (texts: string[], height: number | number[], head = 200): Block[] => {
  let top = head
  return texts.map((text, i) => {
    const h = typeof height === 'number' ? height : height[i]
    const b = { top, height: h, text }
    top += h
    return b
  })
}

const post = card('https://alpha.substack.com/p/one', pub('Alpha', 'https://alpha.substack.com'))
const article = (extra: Partial<BrpArticle> = {}): BrpArticle => ({
  ...post,
  html: '<p>The opening line.</p><p>Third: the one being read.</p>',
  preview: false,
  wall: null,
  ref: null,
  likes: 3,
  liked: false,
  commentCount: 1,
  commentsFor: 'everyone',
  restacks: 0,
  restacked: false,
  ...extra,
})

/** Storage as the plugin sees it, kept in a map that goes through JSON like Orca's does. */
function memory() {
  const map = new Map<string, string>()
  return {
    map,
    sets: 0,
    get: async (k: string) => (map.has(k) ? JSON.parse(map.get(k) as string) : null),
    async set(k: string, v: unknown) {
      this.sets++
      map.set(k, JSON.stringify(v))
    },
    delete: async (k: string) => void map.delete(k),
  }
}
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

test('a scroll position is kept as a paragraph and how far into it', () => {
  const blocks = layout(words, 100)
  // 30px into the third paragraph (it starts at 200 + 2*100)
  const at = anchorAt(blocks, 430)
  assert.deepEqual(at, { index: 2, text: 'Third: the one being read.', frac: 0.3 })
  assert.equal(scrollFor(blocks, at!), 430)
})

test('the same paragraph comes back after the panel is resized and the text reflows', () => {
  const at = anchorAt(layout(words, 100), 430)!
  // narrower: every paragraph wraps to twice the height, and the header grows too
  const narrow = layout(words, 200, 320)
  const top = scrollFor(narrow, at)!
  assert.equal(top, 320 + 2 * 200 + 60)
  assert.equal(anchorAt(narrow, top)?.text, 'Third: the one being read.')
})

test('the paragraph is found by its words when pictures or new paragraphs come in above it', () => {
  const at = anchorAt(layout(words, 100), 450)!
  const moved = layout(['A picture', ...words], [300, 100, 100, 100, 100, 100])
  const top = scrollFor(moved, at)!
  const back = anchorAt(moved, top)!
  assert.equal(back.index, 3)
  assert.equal(back.text, at.text)
  assert.equal(back.frac, 0.5)
})

test('positions above the first and below the last paragraph still land nearby', () => {
  const blocks = layout(words, 100)
  const above = anchorAt(blocks, 50)!
  assert.equal(above.index, 0)
  assert.equal(scrollFor(blocks, above), 50)
  const below = anchorAt(blocks, 900)!
  assert.equal(below.index, 4)
  assert.equal(scrollFor(blocks, below), 900)
  assert.equal(anchorAt([], 10), null)
  assert.equal(scrollFor([], above), null)
})

test('a paragraph whose words changed falls back to its place', () => {
  const at = anchorAt(layout(words, 100), 430)!
  const edited = layout(['x', 'y', 'z', 'w', 'v'], 100)
  assert.equal(scrollFor(edited, at), 430)
  const shorter = layout(['x', 'y'], 100)
  assert.equal(scrollFor(shorter, at), 300 + 30)
})

test('list positions use the same anchors, by card key', () => {
  const keys = ['https://a/p/1', 'https://a/p/2', 'https://a/p/3']
  const at = anchorAt(layout(keys, 90, 40), 40 + 90 + 45)!
  assert.equal(at.text, 'https://a/p/2')
  // a refreshed feed with a new post on top
  assert.equal(scrollFor(layout(['https://a/p/0', ...keys], 90, 40), at), 40 + 2 * 90 + 45)
})

test('fingerprints ignore spacing and stop at 80 characters', () => {
  assert.equal(fingerprint('  a \n\n b  '), 'a b')
  assert.equal(fingerprint('x'.repeat(200)).length, 80)
})

test('stored view state is checked before use', () => {
  const good: ViewState = { v: 1, tab: 'explore', search: null, list: { index: 1, text: 'k', frac: 0.2 }, reader: { card: post, at: { index: 2, text: 't', frac: 0.5 } } }
  assert.deepEqual(parseView(JSON.parse(JSON.stringify(good))), good)
  assert.equal(parseView(null), null)
  assert.equal(parseView({ v: 2, tab: 'foryou' }), null)
  assert.equal(parseView({ v: 1, tab: 'nowhere' }), null)
  // a bad part is dropped, the rest kept
  const odd = parseView({ v: 1, tab: 'saved', search: '  ', list: { index: -1, text: 'k', frac: 0 }, reader: { card: { key: 1 }, at: null } })
  assert.deepEqual(odd, { v: 1, tab: 'saved', search: null, list: null, reader: null })
  const noSpot = parseView({ v: 1, tab: 'foryou', search: 'ai', list: null, reader: { card: post, at: { index: 0, text: 't', frac: Number.NaN } } })
  assert.equal(noSpot?.search, 'ai')
  assert.equal(noSpot?.reader?.at, null)
})

test('the kept copy of a post is only used for that post', () => {
  const a = article()
  assert.equal(parseArticle(a, post.key)?.html, a.html)
  assert.equal(parseArticle(a, 'https://other.substack.com/p/x'), null)
  assert.equal(parseArticle({ ...a, html: undefined }, post.key), null)
  assert.equal(parseArticle('nope', post.key), null)
})

test('the open post and its paragraph survive the panel being thrown away and made again', async () => {
  const storage = memory()
  const before = new ViewStore(storage as never, 20)
  const at = anchorAt(layout(words, 100), 430)
  before.save({ v: 1, tab: 'following', search: null, list: { index: 3, text: 'https://a/p/3', frac: 0.1 }, reader: { card: post, at } })
  await before.keepArticle(article())
  await before.flush()

  // a new frame, with nothing in memory
  const after = new ViewStore(storage as never, 20)
  const { view, article: kept } = await after.load()
  assert.equal(view?.tab, 'following')
  assert.equal(view?.reader?.card.key, post.key)
  assert.deepEqual(view?.reader?.at, at)
  assert.deepEqual(view?.list, { index: 3, text: 'https://a/p/3', frac: 0.1 })
  assert.equal(kept?.html, article().html)
  // and it scrolls back to the same words on a new layout
  assert.equal(anchorAt(layout(words, 150), scrollFor(layout(words, 150), view!.reader!.at!)!)?.text, 'Third: the one being read.')
})

test('closing the post forgets it, so the list comes back instead', async () => {
  const storage = memory()
  const s = new ViewStore(storage as never, 20)
  s.save({ v: 1, tab: 'foryou', search: null, list: null, reader: { card: post, at: null } })
  await s.keepArticle(article())
  await s.flush()
  s.save({ v: 1, tab: 'foryou', search: null, list: { index: 4, text: 'k', frac: 0 }, reader: null })
  await s.dropArticle()
  await s.flush()
  const { view, article: kept } = await new ViewStore(storage as never).load()
  assert.equal(view?.reader, null)
  assert.equal(view?.list?.index, 4)
  assert.equal(kept, null)
  assert.ok(!storage.map.has(ARTICLE_KEY))
})

test('scrolling writes once, a moment after it stops', async () => {
  const storage = memory()
  const s = new ViewStore(storage as never, 30)
  for (let i = 0; i < 20; i++) s.save({ v: 1, tab: 'foryou', search: null, list: { index: i, text: 'k', frac: 0 }, reader: null })
  assert.equal(storage.sets, 0)
  await wait(80)
  assert.equal(storage.sets, 1)
  assert.equal((await storage.get(VIEW_KEY)).list.index, 19)
  await s.flush()
  assert.equal(storage.sets, 1)
})

test('a broken store never throws into the panel', async () => {
  const s = new ViewStore({ get: async () => Promise.reject(new Error('x')), set: async () => Promise.reject(new Error('x')), delete: async () => Promise.reject(new Error('x')) } as never, 5)
  assert.deepEqual(await s.load(), { view: null, article: null })
  s.save({ v: 1, tab: 'foryou', search: null, list: null, reader: null })
  await s.flush()
  await s.keepArticle(article())
  await s.dropArticle()
})
