import type { BrpCard } from 'orca'
import { assert, test } from 'orca/testing'
import { Pool, type Task } from '../src/pool.ts'
import { card, pub } from './fixtures.ts'

const pubs = ['a', 'b', 'c', 'd', 'e'].map((n, i) => pub(n.toUpperCase(), `https://${n}.substack.com`, i + 1))
const cardsOf = (p: (typeof pubs)[number], n: number, from = 0) => Array.from({ length: n }, (_, i) => card(`${p.base}/p/${from + i}`, p, { reactions: 100 - from - i }))

/** A newsletter's archive as a task: `pages` pages of `per` posts, each page queuing the next. */
function archive(p: (typeof pubs)[number], per: number, pages: number, ran: string[], page = 0): Task {
  return {
    priority: 5 - page,
    run: async () => {
      ran.push(`${p.name}${page}`)
      return { found: cardsOf(p, per, page * per).map(c => ({ card: c, weight: 1 })), then: page + 1 < pages ? [archive(p, per, pages, ran, page + 1)] : [] }
    },
  }
}

const opts = (eligible: (c: BrpCard) => boolean = () => true) => ({ eligible, score: (c: { card: BrpCard }) => c.card.reactions, perPub: 2 })

test('a page asks only as many sources as it needs, and the next page asks more', async () => {
  const ran: string[] = []
  const pool = new Pool(
    pubs.map(p => archive(p, 4, 3, ran)),
    { ...opts(), parallel: 2 },
  )
  await pool.fill(4)
  assert.equal(ran.length, 2)
  const first = pool.take(4)
  assert.equal(first.length, 4)
  // at most two per newsletter in a page
  assert.ok([...new Set(first.map(c => c.pub.base))].length >= 2)
  await pool.fill(20)
  assert.ok(ran.length > 2)
  const second = pool.take(20)
  // five newsletters give at most ten a page, so every source was asked, and then the cap gave way
  assert.equal(pool.pending, 0)
  assert.equal(second.length, 20)
  assert.equal(new Set([...first, ...second].map(c => c.key)).size, 24)
  assert.equal(pool.shown.length, 24)
})

test('a restarted batch never shows a post again', async () => {
  const ran: string[] = []
  const pool = new Pool([archive(pubs[0], 5, 2, ran), archive(pubs[1], 5, 2, ran)], opts())
  await pool.fill(4)
  const first = pool.take(4).map(c => c.key)
  pool.restart()
  assert.equal(pool.shown.length, 0)
  await pool.fill(4)
  const second = pool.take(4).map(c => c.key)
  assert.ok(second.length > 0)
  assert.ok(!second.some(k => first.includes(k)))
})

test('posts that may not show are skipped, and found twice they count once', async () => {
  const p = pubs[0]
  const dup = card(`${p.base}/p/dup`, p, { reactions: 1 })
  const pool = new Pool(
    [
      { priority: 1, run: async () => ({ found: [{ card: dup, weight: 1 }, { card: card(`${p.base}/p/paid`, p, { paid: true, reactions: 999 }), weight: 1 }] }) },
      { priority: 1, run: async () => ({ found: [{ card: dup, weight: 3 }] }) },
    ],
    { eligible: c => !c.paid, score: c => c.weight, perPub: 5 },
  )
  await pool.fill(10)
  const got = pool.take(10)
  assert.deepEqual(
    got.map(c => c.key),
    [dup.key],
  )
  assert.equal(pool.more, false)
})

test('a failing source is logged and the rest still serve', async () => {
  const logs: string[] = []
  const ran: string[] = []
  const pool = new Pool(
    [
      {
        priority: 9,
        run: async () => {
          throw new Error('boom')
        },
      },
      archive(pubs[0], 3, 1, ran),
    ],
    { ...opts(), log: m => logs.push(m) },
  )
  await pool.fill(3)
  assert.equal(pool.take(3).length, 3)
  assert.ok(logs.some(l => /boom/.test(l)))
})

test('when nothing else is left, one newsletter may fill the rest of the page', async () => {
  const ran: string[] = []
  const pool = new Pool([archive(pubs[0], 6, 1, ran)], opts())
  await pool.fill(6)
  assert.equal(pool.take(6).length, 6)
})

test('a source Substack asked to slow down is tried once more, then given up', async () => {
  const logs: string[] = []
  let tries = 0
  const pool = new Pool(
    [
      {
        priority: 1,
        run: async () => {
          tries++
          if (tries < 2) throw Object.assign(new Error('slow down'), { status: 429 })
          return { found: [{ card: card('https://a.substack.com/p/late', pubs[0]), weight: 1 }] }
        },
      },
      {
        priority: 1,
        run: async () => {
          throw Object.assign(new Error('always busy'), { status: 429 })
        },
      },
    ],
    { ...opts(), retry: err => (err as { status?: number }).status === 429, log: m => logs.push(m) },
  )
  await pool.fill(5)
  assert.equal(tries, 2)
  assert.deepEqual(
    pool.take(5).map(c => c.key),
    ['https://a.substack.com/p/late'],
  )
  assert.equal(logs.filter(l => /always busy/.test(l)).length, 1)
})
