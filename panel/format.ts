// Small pure helpers the panel draws with; kept apart so tests can reach them without a DOM.
import type { BrpCard } from 'orca'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "now", "5m", "3h", "2d", then a date. */
export function ago(at: number, now: number): string {
  if (!at) return ''
  const d = Math.max(0, now - at)
  if (d < MIN) return 'now'
  if (d < HOUR) return `${Math.floor(d / MIN)}m`
  if (d < DAY) return `${Math.floor(d / HOUR)}h`
  if (d < 7 * DAY) return `${Math.floor(d / DAY)}d`
  return longDate(at, now)
}

export function longDate(at: number, now: number): string {
  if (!at) return ''
  const t = new Date(at)
  const sameYear = t.getFullYear() === new Date(now).getFullYear()
  return `${MONTHS[t.getMonth()]} ${t.getDate()}${sameYear ? '' : `, ${t.getFullYear()}`}`
}

/** Minutes to read at about 230 words a minute; '' when the length is unknown. */
export function readTime(words: number): string {
  if (!(words > 0)) return ''
  return `${Math.max(1, Math.round(words / 230))} min read`
}

/** Pictographs out of a name or title: the panel draws no emoji of its own, and keeps others' out of its lists. */
export function clean(s: string): string {
  return s
    .replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}\u{20E3}]/gu, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

/** Whether a post matches what is typed in the search box: every word, anywhere in its title, subtitle, author or newsletter. */
export function matches(card: BrpCard, q: string): boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const hay = `${card.title} ${card.subtitle} ${card.author} ${card.pub.name}`.toLowerCase()
  return words.every(w => hay.includes(w))
}

/** A post the reader can open from just its address (a link inside another post). */
export function cardFromUrl(url: string): BrpCard | null {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  const m = u.pathname.match(/^\/p\/([^/?#]+)/)
  if (!m || u.protocol !== 'https:') return null
  const host = u.host.replace(/^www\./, '')
  const sub = host.endsWith('.substack.com') ? host.slice(0, -'.substack.com'.length) : null
  const base = `https://${u.host}`
  return {
    key: `${base}/p/${m[1]}`,
    url: `${base}/p/${m[1]}`,
    pub: { id: null, name: sub ?? host, base, subdomain: sub, logo: null, description: null },
    slug: decodeURIComponent(m[1]),
    title: decodeURIComponent(m[1]).replace(/-/g, ' '),
    subtitle: '',
    author: '',
    date: 0,
    cover: null,
    paid: false,
    reactions: 0,
    words: 0,
  }
}

/** How far down the reader is, 0 to 1. */
export function progress(scrollTop: number, scrollHeight: number, clientHeight: number): number {
  const room = scrollHeight - clientHeight
  if (room <= 0) return 1
  return Math.min(1, Math.max(0, scrollTop / room))
}

/** A newsletter's initials, for when it has no logo. */
export function initials(name: string): string {
  const words = clean(name).split(/\s+/).filter(w => /^[\p{L}\p{N}]/u.test(w))
  return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? '?').slice(0, 2)).toUpperCase()
}
