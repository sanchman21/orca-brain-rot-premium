// A batch of posts served a page at a time, drawn from many sources that are only asked when needed.
//
// Each source is a task: one request to Substack (a page of the home feed, a newsletter's archive, a
// leaderboard) that gives posts and may queue more tasks (the next page, the archives of the
// newsletters a leaderboard names). Taking a page runs the best tasks first, a few at a time, until
// enough posts are waiting, then hands out the best-scoring ones with at most a few per newsletter;
// the rest wait for the next page. What may show (language, paid, seen before) is asked when a page
// is taken, so a changed setting counts from the next page on.

import type { BrpCard } from 'orca'

/** A post found, and how much its source counts. */
export type Candidate = { card: BrpCard; weight: number }

export type Task = {
  /** Higher runs sooner. */
  priority: number
  run: () => Promise<{ found?: Candidate[]; then?: Task[] }>
}

export type PoolOptions = {
  /** Whether a post may show now. */
  eligible: (card: BrpCard) => boolean
  /** A post's place in the batch, higher first; below zero it is left out. */
  score: (c: Candidate) => number
  /** The most posts one newsletter gets in a page. */
  perPub?: number
  /** Tasks run at once (the fetcher spaces them out anyway). */
  parallel?: number
  /** Whether a failed task is worth one more try later (say, Substack asked to slow down). */
  retry?: (err: unknown) => boolean
  log?: (message: string) => void
}

export class Pool {
  private found = new Map<string, Candidate>()
  private tasks: Task[] = []
  private shownKeys = new Set<string>()
  private filling: Promise<void> | null = null
  private retried = new WeakSet<Task>()
  /** The batch so far, in the order it was served. */
  shown: BrpCard[] = []

  constructor(
    start: Task[],
    private readonly opts: PoolOptions,
  ) {
    this.tasks.push(...start)
  }

  /** Tasks still to run. */
  get pending(): number {
    return this.tasks.length
  }

  add(found: Candidate[]) {
    for (const c of found) {
      const had = this.found.get(c.card.key)
      // found by two sources: it counts for the stronger, and a little more for being found twice
      if (had) had.weight = Math.max(had.weight, c.weight) * 1.15
      else this.found.set(c.card.key, { card: c.card, weight: c.weight })
    }
  }

  private waiting(): Candidate[] {
    return [...this.found.values()].filter(c => !this.shownKeys.has(c.card.key) && this.opts.eligible(c.card) && this.opts.score(c) >= 0)
  }

  /** Posts a page could serve now: those waiting, at most `perPub` from each newsletter. */
  available(): number {
    const perPub = this.opts.perPub ?? 3
    const count = new Map<string, number>()
    let n = 0
    for (const c of this.waiting()) {
      const k = count.get(c.card.pub.base) ?? 0
      if (k < perPub) n++
      count.set(c.card.pub.base, k + 1)
    }
    return n
  }

  /** Whether another page could bring anything: posts waiting, tasks queued, or tasks running now. */
  get more(): boolean {
    return this.tasks.length > 0 || this.filling !== null || this.available() > 0
  }

  /** Runs tasks, best first, until `want` posts are waiting, nothing is left to ask, or `rounds` rounds have run. */
  async fill(want: number, rounds = 10): Promise<void> {
    while (this.filling) await this.filling
    if (this.available() >= want || this.tasks.length === 0) return
    this.filling = this.run(want, rounds).finally(() => {
      this.filling = null
    })
    await this.filling
  }

  private async run(want: number, rounds: number): Promise<void> {
    const parallel = this.opts.parallel ?? 4
    for (let i = 0; i < rounds && this.tasks.length > 0 && this.available() < want; i++) {
      this.tasks.sort((a, b) => b.priority - a.priority)
      const batch = this.tasks.splice(0, parallel)
      const results = await Promise.allSettled(batch.map(t => t.run()))
      for (const [j, r] of results.entries()) {
        if (r.status === 'rejected') {
          const task = batch[j]
          if (!this.retried.has(task) && this.opts.retry?.(r.reason)) {
            this.tasks.push({ ...task, priority: task.priority / 2 })
            this.retried.add(this.tasks[this.tasks.length - 1])
          } else this.opts.log?.(`brain-rot-premium: a feed source failed: ${r.reason}`)
          continue
        }
        if (r.value.found) this.add(r.value.found)
        if (r.value.then) this.tasks.push(...r.value.then)
      }
    }
  }

  /** The next `n` posts, best first, at most `perPub` per newsletter unless nothing else is left. */
  take(n: number): BrpCard[] {
    const perPub = this.opts.perPub ?? 3
    const ranked = this.waiting()
      .map(c => ({ c, s: this.opts.score(c) }))
      .sort((a, b) => b.s - a.s)
      .map(x => x.c.card)
    const count = new Map<string, number>()
    const out: BrpCard[] = []
    const over: BrpCard[] = []
    for (const card of ranked) {
      if (out.length >= n) break
      const k = count.get(card.pub.base) ?? 0
      if (k >= perPub) {
        over.push(card)
        continue
      }
      count.set(card.pub.base, k + 1)
      out.push(card)
    }
    // the last of the pool: a newsletter's extra posts beat an empty page
    if (out.length < n && this.tasks.length === 0 && this.filling === null) out.push(...over.slice(0, n - out.length))
    for (const c of out) this.shownKeys.add(c.key)
    this.shown.push(...out)
    return out
  }

  /** Starts a new batch from what is still waiting: the posts shown so far are not shown again. */
  restart() {
    this.shown = []
  }
}
