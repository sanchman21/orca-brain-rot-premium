import { assert, test } from 'orca/testing'
import { postScore, pubWeights, readWeight, remember, trendScore, trending, type Read } from '../src/recs.ts'
import { card, pub } from './fixtures.ts'

const DAY = 86_400_000
const NOW = Date.parse('2026-11-27T00:00:00Z')
const A = pub('A', 'https://a.substack.com', 1)
const B = pub('B', 'https://b.substack.com', 2)
const C = pub('C', 'https://c.substack.com', 3)

test('a long read counts more than a glance, and old reads fade', () => {
  const glance: Read = { key: 'k', pub: A, at: NOW, ms: 5_000 }
  const long: Read = { ...glance, ms: 8 * 60_000 }
  assert.ok(readWeight(long, NOW) > 3 * readWeight(glance, NOW))
  // capped at ten minutes
  assert.equal(readWeight({ ...glance, ms: 60 * 60_000 }, NOW), readWeight({ ...glance, ms: 10 * 60_000 }, NOW))
  assert.ok(Math.abs(readWeight({ ...glance, at: NOW - 30 * DAY }, NOW) - readWeight(glance, NOW) / 2) < 1e-9)
})

test('reading a post twice adds up in one entry', () => {
  let h: Read[] = []
  h = remember(h, { key: 'x', pub: A, at: 1, ms: 1000 })
  h = remember(h, { key: 'y', pub: B, at: 2, ms: 1000 })
  h = remember(h, { key: 'x', pub: A, at: 3, ms: 500 })
  assert.deepEqual(
    h.map(r => [r.key, r.ms]),
    [
      ['x', 1500],
      ['y', 1000],
    ],
  )
})

test('newsletters rank by how much they were read', () => {
  const h: Read[] = [
    { key: '1', pub: A, at: NOW, ms: 1000 },
    { key: '2', pub: B, at: NOW, ms: 9 * 60_000 },
    { key: '3', pub: A, at: NOW, ms: 1000 },
  ]
  assert.deepEqual(
    pubWeights(h, NOW).map(w => w.pub.name),
    ['B', 'A'],
  )
})

test('fresh posts score above stale ones, and liked ones above quiet ones', () => {
  const fresh = card('https://c.substack.com/p/new', C, { date: NOW - DAY })
  const stale = card('https://c.substack.com/p/old', C, { date: NOW - 20 * DAY })
  assert.ok(postScore(fresh, 1, NOW) > postScore(stale, 1, NOW))
  assert.ok(postScore({ ...fresh, reactions: 500 }, 1, NOW) > postScore(fresh, 1, NOW))
  assert.ok(postScore(fresh, 2, NOW) > postScore(fresh, 1, NOW))
})

test('trending is recent posts by likes per day', () => {
  const hot = card('https://a.substack.com/p/hot', A, { date: NOW - DAY, reactions: 300 })
  const slow = card('https://a.substack.com/p/slow', A, { date: NOW - 6 * DAY, reactions: 300 })
  const old = card('https://a.substack.com/p/old', A, { date: NOW - 40 * DAY, reactions: 9000 })
  assert.deepEqual(
    trending([slow, old, hot], NOW).map(c => c.key),
    [hot.key, slow.key],
  )
})

test('a post past the trending window, or undated, scores below zero', () => {
  assert.equal(trendScore(card('https://b.substack.com/p/x', B, { date: NOW - 30 * DAY }), NOW, 21), -1)
  assert.equal(trendScore(card('https://b.substack.com/p/y', B, { date: 0 }), NOW, 21), -1)
  assert.ok(trendScore(card('https://b.substack.com/p/z', B, { date: NOW - DAY }), NOW, 21) > 0)
})
