import { assert, test } from 'orca/testing'
import { ago, cardFromUrl, clean, initials, matches, progress, readTime } from '../panel/format.ts'
import { cdnUrl } from '../src/images.ts'
import { card, pub } from './fixtures.ts'

const DAY = 86_400_000

test('times read short, then as a date', () => {
  const now = Date.parse('2026-11-27T12:00:00Z')
  assert.equal(ago(now - 30_000, now), 'now')
  assert.equal(ago(now - 5 * 60_000, now), '5m')
  assert.equal(ago(now - 3 * 3600_000, now), '3h')
  assert.equal(ago(now - 2 * DAY, now), '2d')
  assert.match(ago(now - 30 * DAY, now), /^Oct \d+$/)
  assert.match(ago(Date.parse('2024-03-02T12:00:00Z'), now), /2024$/)
  assert.equal(ago(0, now), '')
})

test('read time at about 230 words a minute', () => {
  assert.equal(readTime(0), '')
  assert.equal(readTime(100), '1 min read')
  assert.equal(readTime(2300), '10 min read')
})

test('lists keep no emoji', () => {
  assert.equal(clean('Sabrina Ramonov \u{1F344}'), 'Sabrina Ramonov')
  assert.equal(clean('Wow \u{1F92F}\u{1F92F} big news'), 'Wow big news')
  assert.equal(clean('Café — notes'), 'Café — notes')
})

test('the search box matches every word anywhere', () => {
  const c = card('https://a.substack.com/p/x', pub('Noahpinion', 'https://a.substack.com'), { title: 'Why the New Right is failing', author: 'Noah Smith' })
  assert.ok(matches(c, 'right noah'))
  assert.ok(matches(c, ''))
  assert.ok(!matches(c, 'left'))
})

test('a link to another Substack post opens in the reader', () => {
  const c = cardFromUrl('https://alpha.substack.com/p/some-post?utm_source=x')
  assert.ok(c)
  assert.equal(c.key, 'https://alpha.substack.com/p/some-post')
  assert.equal(c.pub.subdomain, 'alpha')
  assert.equal(c.slug, 'some-post')
  assert.equal(cardFromUrl('https://example.com/about'), null)
})

test('reading progress and initials', () => {
  assert.equal(progress(0, 1000, 500), 0)
  assert.equal(progress(500, 1000, 500), 1)
  assert.equal(progress(0, 400, 500), 1)
  assert.equal(initials('The Pragmatic Engineer'), 'TP')
  assert.equal(initials('Noahpinion'), 'NO')
})

test('pictures go through Substack own CDN at the shown width', () => {
  assert.equal(
    cdnUrl('https://substack-post-media.s3.amazonaws.com/a.png', 68),
    'https://substackcdn.com/image/fetch/w_136,c_limit,f_webp,q_auto:good,fl_progressive:steep/https%3A%2F%2Fsubstack-post-media.s3.amazonaws.com%2Fa.png',
  )
  // an address already on the CDN keeps its source and takes the new size
  const again = cdnUrl('https://substackcdn.com/image/fetch/$s_!x!,w_1456,f_auto/https%3A%2F%2Fsubstack-post-media.s3.amazonaws.com%2Fb.jpg', 320)
  assert.ok(again?.endsWith('/https%3A%2F%2Fsubstack-post-media.s3.amazonaws.com%2Fb.jpg'))
  assert.ok(again?.includes('w_640'))
  assert.equal(cdnUrl('javascript:alert(1)', 10), null)
})
