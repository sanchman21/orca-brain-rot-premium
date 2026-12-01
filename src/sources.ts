// The tasks a batch draws on (see ./pool.ts), one request to Substack each:
//
//   - the home feed, page after page: Substack's own picks for the signed-in reader;
//   - what the reader liked and restacked: those posts are left out (they have been read), but
//     their newsletters count for a lot, and so do the ones those newsletters recommend;
//   - the subscriptions' archives, and the newsletters they recommend;
//   - the newsletters most read here, and the ones they recommend (signed in or out);
//   - the leaderboards of a few broad categories, a page at a time, as the last filler;
//   - signed out with nothing else, Substack's public home feed.
//
// Each newsletter's archive is queued once, and read a page (or two) at a time as the batch needs
// more. How much a newsletter counts is kept here and read when its posts arrive, so a newsletter
// two sources point at counts for both.

import type { BrpPub } from 'orca'
import { foreignPub } from './filters.ts'
import type { Candidate, Task } from './pool.ts'
import type { Page, SubstackApi } from './substack/api.ts'

/** How much each kind of source counts. Substack's own feed leads; leaderboards fill in. */
export const WEIGHT = { feed: 5, engaged: 4, subscribed: 2.5, read: 2.5, leaderboard: 0.8, publicFeed: 0.4 } as const

/** Pages read at most per source, so one prolific newsletter or an endless feed can't take over. */
const MAX_DEPTH = { feed: 12, profile: 3, archive: 3, leaderboard: 4, publicFeed: 3 } as const
/** Newsletters each recommendation list adds. */
const RECS_PER_PUB = 12
const ARCHIVE_PAGE = 12

export class Planner {
  private weights = new Map<string, number>()
  private queued = new Set<string>()
  private recsAsked = new Set<string>()
  /** Posts the reader liked or restacked: left out of the batch. */
  readonly engaged = new Set<string>()

  constructor(
    private readonly api: SubstackApi,
    private readonly opts: { sort?: 'new' | 'top'; archivePage?: number; archiveDepth?: number } = {},
  ) {}

  /** How much a newsletter counts now. */
  weightOf(base: string): number {
    return this.weights.get(base) ?? 0
  }

  /** Raises how much a newsletter counts: the strongest source, and a little for each other one. */
  private bump(pub: BrpPub, w: number) {
    const had = this.weights.get(pub.base)
    this.weights.set(pub.base, had === undefined ? w : Math.max(had, w) + Math.min(had, w) * 0.25)
  }

  /** The archive of a newsletter, queued once; a newsletter known to write in another language is skipped. */
  archive(pub: BrpPub, w: number, withRecs = false): Task[] {
    this.bump(pub, w)
    if (foreignPub(pub) || this.queued.has(pub.base)) return []
    this.queued.add(pub.base)
    return [this.archiveTask(pub, w, 0, null, withRecs)]
  }

  private archiveTask(pub: BrpPub, w: number, depth: number, cursor: string | null, withRecs: boolean): Task {
    const sort = this.opts.sort ?? 'new'
    return {
      priority: w * Math.pow(0.45, depth),
      run: async () => {
        const page = await this.api.archivePage(pub, sort, this.opts.archivePage ?? ARCHIVE_PAGE, cursor)
        const weight = this.weightOf(pub.base)
        const found: Candidate[] = page.cards.map(card => ({ card, weight }))
        const then: Task[] = []
        if (page.next && depth + 1 < (this.opts.archiveDepth ?? MAX_DEPTH.archive)) then.push(this.archiveTask(pub, w, depth + 1, page.next, false))
        // a newsletter read here may not have said its id (RSS follows): its posts do
        const known = pub.id !== null ? pub : (page.cards[0]?.pub ?? pub)
        if (withRecs) then.push(...this.recs(known, weight))
        return { found, then }
      },
    }
  }

  /** The newsletters `pub` recommends, each queued counting for less the further down the list. */
  recs(pub: BrpPub, w: number): Task[] {
    if (pub.id === null || this.recsAsked.has(pub.base)) return []
    this.recsAsked.add(pub.base)
    return [
      {
        priority: w * 0.7,
        run: async () => {
          const list = await this.api.recommendations(pub)
          return { then: list.slice(0, RECS_PER_PUB).flatMap((r, i) => this.archive(r, (w * 0.6) / (1 + i * 0.35))) }
        },
      },
    ]
  }

  /** The home feed from `first` on (a page already read, or null to start), page by page. */
  feed(cookie: string | null, first: Page | null, weight: number = WEIGHT.feed, depth = 0, cursor: string | null = null): Task[] {
    const max = cookie ? MAX_DEPTH.feed : MAX_DEPTH.publicFeed
    if (depth >= max) return []
    return [
      {
        priority: weight * 2 - depth * 0.3,
        run: async () => {
          const page = depth === 0 && first ? first : await this.api.feedPage(cookie, cursor)
          const w = weight * Math.pow(0.97, depth)
          return { found: page.cards.map(card => ({ card, weight: w })), then: page.next ? this.feed(cookie, null, weight, depth + 1, page.next) : [] }
        },
      },
    ]
  }

  /** What the reader liked or restacked: left out themselves, their newsletters (and those they recommend) count. */
  engagedBy(userId: number, kind: 'like' | 'restack', depth = 0, cursor: string | null = null): Task[] {
    if (depth >= MAX_DEPTH.profile) return []
    return [
      {
        priority: 9 - depth,
        run: async () => {
          const page = await this.api.profile(userId, kind, cursor)
          const by = new Map<string, { pub: BrpPub; n: number }>()
          for (const c of page.cards) {
            this.engaged.add(c.key)
            const e = by.get(c.pub.base) ?? { pub: c.pub, n: 0 }
            e.n++
            by.set(c.pub.base, e)
          }
          const then: Task[] = [...by.values()].flatMap(({ pub, n }) => {
            const w = WEIGHT.engaged + Math.min(n, 4) * 0.5
            return [...this.archive(pub, w), ...this.recs(pub, w)]
          })
          if (page.next) then.push(...this.engagedBy(userId, kind, depth + 1, page.next))
          return { then }
        },
      },
    ]
  }

  /** A category's leaderboard from `page` on: each newsletter's archive, counting for less further down. */
  leaderboard(categoryId: number, weight: number = WEIGHT.leaderboard, page = 0): Task[] {
    if (page >= MAX_DEPTH.leaderboard) return []
    return [
      {
        priority: weight * 2 - page * 0.4,
        run: async () => {
          const got = await this.api.leaderboardPage(categoryId, page)
          const then = got.pubs.flatMap((p, i) => this.archive(p, weight / (1 + (page * 25 + i) * 0.04)))
          if (got.more) then.push(...this.leaderboard(categoryId, weight, page + 1))
          return { then }
        },
      },
    ]
  }
}
