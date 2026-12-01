// How For You weighs what it finds (the batch itself is ./pool.ts, its sources ./sources.ts).
//
// 1. What was read: every post opened is kept with how long the reader stayed on it. Each
//    newsletter gets a weight from those reads: one for opening a post, more the longer it was read
//    (up to ten minutes), halving every thirty days.
// 2. What is fresh: each post found is ranked by how much its source counts, how new it is (halving
//    every four days) and how much Substack readers liked it.
// 3. What is trending (Explore): recent posts by likes per day of age.

import type { BrpCard, BrpPub } from 'orca'

export type Read = { key: string; pub: BrpPub; at: number; ms: number }

const DAY = 86_400_000
const READ_HALF_LIFE = 30 * DAY
const FRESH_HALF_LIFE = 4 * DAY
const MAX_COUNTED_MS = 10 * 60_000

export const HISTORY_MAX = 500

/** Adds a read to the history, folding a second read of the same post into the first. */
export function remember(history: Read[], read: Read): Read[] {
  const old = history.find(h => h.key === read.key)
  const merged: Read = old ? { ...read, ms: old.ms + read.ms } : read
  return [merged, ...history.filter(h => h.key !== read.key)].slice(0, HISTORY_MAX)
}

export function readWeight(read: Read, now: number): number {
  const time = Math.min(Math.max(read.ms, 0), MAX_COUNTED_MS) / (2 * 60_000)
  const age = Math.max(0, now - read.at)
  return (1 + time) * Math.pow(0.5, age / READ_HALF_LIFE)
}

export type Weighted = { pub: BrpPub; weight: number }

/** Newsletters by how much they were read, most first. */
export function pubWeights(history: Read[], now: number): Weighted[] {
  const by = new Map<string, Weighted>()
  for (const h of history) {
    const w = by.get(h.pub.base) ?? { pub: h.pub, weight: 0 }
    w.weight += readWeight(h, now)
    // the newest copy of the newsletter wins (it may have learned its id since)
    if (h.pub.id !== null) w.pub = h.pub
    by.set(h.pub.base, w)
  }
  return [...by.values()].sort((a, b) => b.weight - a.weight)
}

export function postScore(card: BrpCard, pubWeight: number, now: number): number {
  const age = card.date > 0 ? Math.max(0, now - card.date) : 30 * DAY
  const fresh = Math.pow(0.5, age / FRESH_HALF_LIFE)
  const liked = 1 + Math.log1p(Math.max(0, card.reactions)) / 6
  return pubWeight * fresh * liked
}

/** A post's trending score: likes per day of age; -1 (left out) when older than `withinDays` or undated. */
export function trendScore(card: BrpCard, now: number, withinDays = 10): number {
  if (card.date <= 0 || now - card.date >= withinDays * DAY) return -1
  return (card.reactions + 1) / Math.pow(Math.max(0, now - card.date) / DAY + 0.5, 1.2)
}

/** Explore's trending: recent posts by likes per day of age. */
export function trending(cards: BrpCard[], now: number, withinDays = 10, limit = 12): BrpCard[] {
  return cards
    .map(c => ({ c, s: trendScore(c, now, withinDays) }))
    .filter(x => x.s >= 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map(x => x.c)
}
