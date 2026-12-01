// Where the reader was: the tab, the open post and the paragraph in view, kept in the plugin's
// storage so the panel comes back to the same place.
//
// Orca draws a plugin panel inside the right sidebar and throws its frame away when another panel
// or another bot takes the sidebar, so nothing held in memory here outlives a switch. The panel
// writes this state as it changes (a little after the last scroll) and reads it before its first
// paint. It is global: the same in every workspace, chat and bot.
//
// A scroll position is kept as "this far into this paragraph", not as pixels, so it still lands
// on the same words after the panel is resized, the text reflows or pictures finish loading.
import type { BrpArticle, BrpCard } from 'orca'

export type Tab = 'foryou' | 'explore' | 'following' | 'saved'
export const TABS: Tab[] = ['foryou', 'explore', 'following', 'saved']

/** A block on screen, measured from the top of its scrolling box. `text` names it: a paragraph's words, a card's key. */
export type Block = { top: number; height: number; text: string }
/** A scroll position: `frac` of the way into block `index`, whose text starts with `text`. */
export type Anchor = { index: number; text: string; frac: number }

export type ViewState = {
  v: 1
  tab: Tab
  /** The Substack search on screen, if any. */
  search: string | null
  /** Where the list was scrolled to. */
  list: Anchor | null
  /** The open post and where in it, or null when the list is showing. */
  reader: { card: BrpCard; at: Anchor | null } | null
}

export const VIEW_KEY = 'view:state'
/** The open post as last read, so it can be shown again without the network. */
export const ARTICLE_KEY = 'view:article'

/** Enough of a block's text to find it again. */
export const fingerprint = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 80)

/** The anchor for a scroll position `top`: the first block still in view, and how far into it. */
export function anchorAt(blocks: Block[], top: number): Anchor | null {
  if (blocks.length === 0) return null
  let index = blocks.findIndex(b => b.top + b.height > top)
  if (index < 0) index = blocks.length - 1
  const b = blocks[index]
  return { index, text: fingerprint(b.text), frac: round((top - b.top) / Math.max(1, b.height)) }
}

/** The scroll position for an anchor on the blocks as they are now laid out. */
export function scrollFor(blocks: Block[], at: Anchor): number | null {
  const i = find(blocks, at)
  if (i < 0) return null
  const b = blocks[i]
  return Math.max(0, Math.round(b.top + at.frac * b.height))
}

/** The block an anchor names: the one at its index if its text still matches, else the nearest with that text, else the index. */
function find(blocks: Block[], at: Anchor): number {
  if (blocks.length === 0) return -1
  const same = (i: number) => fingerprint(blocks[i].text) === at.text
  if (at.index < blocks.length && same(at.index)) return at.index
  for (let d = 1; d < blocks.length; d++) {
    if (at.index - d >= 0 && at.index - d < blocks.length && same(at.index - d)) return at.index - d
    if (at.index + d < blocks.length && same(at.index + d)) return at.index + d
  }
  return Math.min(Math.max(0, at.index), blocks.length - 1)
}

const round = (n: number) => Math.round(n * 1000) / 1000

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

function anchorOf(v: unknown): Anchor | null {
  if (!isObj(v)) return null
  const { index, text, frac } = v
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || typeof text !== 'string' || typeof frac !== 'number' || !Number.isFinite(frac)) return null
  return { index, text, frac }
}

function cardOf(v: unknown): BrpCard | null {
  if (!isObj(v) || typeof v.key !== 'string' || typeof v.url !== 'string' || typeof v.title !== 'string' || !isObj(v.pub) || typeof v.pub.base !== 'string') return null
  return v as unknown as BrpCard
}

/** Reads what storage held, or null when it is missing or not this shape. */
export function parseView(v: unknown): ViewState | null {
  if (!isObj(v) || v.v !== 1 || !TABS.includes(v.tab as Tab)) return null
  let reader: ViewState['reader'] = null
  if (isObj(v.reader)) {
    const card = cardOf(v.reader.card)
    if (card) reader = { card, at: anchorOf(v.reader.at) }
  }
  return { v: 1, tab: v.tab as Tab, search: typeof v.search === 'string' && v.search.trim() !== '' ? v.search : null, list: anchorOf(v.list), reader }
}

/** The kept copy of the post `key`, or null when it is another post or not a post. */
export function parseArticle(v: unknown, key: string): BrpArticle | null {
  const card = cardOf(v)
  if (!card || card.key !== key || typeof (v as Record<string, unknown>).html !== 'string') return null
  return v as unknown as BrpArticle
}

type Storage = { get(key: string): Promise<unknown>; set(key: string, value: never): Promise<void>; delete(key: string): Promise<void> }

/** Writes the view a moment after it last changed, and at once when asked (the panel going away). */
export class ViewStore {
  private pending: ViewState | null = null
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly storage: Storage,
    private readonly waitMs = 400,
  ) {}

  async load(): Promise<{ view: ViewState | null; article: BrpArticle | null }> {
    const [v, a] = await Promise.all([this.storage.get(VIEW_KEY).catch(() => null), this.storage.get(ARTICLE_KEY).catch(() => null)])
    const view = parseView(v)
    return { view, article: view?.reader ? parseArticle(a, view.reader.card.key) : null }
  }

  /** Keeps `state` after a short wait; a newer state replaces it. */
  save(state: ViewState): void {
    this.pending = state
    if (this.timer) return
    this.timer = setTimeout(() => void this.flush(), this.waitMs)
  }

  /** Writes what is waiting, now. */
  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const s = this.pending
    this.pending = null
    if (s) await this.storage.set(VIEW_KEY, JSON.parse(JSON.stringify(s)) as never).catch(() => {})
  }

  keepArticle(a: BrpArticle): Promise<void> {
    return this.storage.set(ARTICLE_KEY, JSON.parse(JSON.stringify(a)) as never).catch(() => {})
  }

  dropArticle(): Promise<void> {
    return this.storage.delete(ARTICLE_KEY).catch(() => {})
  }
}
