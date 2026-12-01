// A post's comment thread as the panel holds it, changed in place by a like, a new comment or a
// delete before Substack has answered, and put back when it refuses. Pure, so tests reach it
// without a DOM.
import type { BrpComment } from 'orca'

export function findComment(list: BrpComment[], id: number): BrpComment | null {
  for (const c of list) {
    if (c.id === id) return c
    const inner = findComment(c.replies, id)
    if (inner) return inner
  }
  return null
}

/** The thread with one comment changed by `change`; the same list when it is not there. */
export function updateComment(list: BrpComment[], id: number, change: (c: BrpComment) => BrpComment): BrpComment[] {
  const walk = (l: BrpComment[]): BrpComment[] => {
    let changed = false
    const out = l.map(c => {
      if (c.id === id) {
        changed = true
        return change(c)
      }
      const replies = walk(c.replies)
      if (replies === c.replies) return c
      changed = true
      return { ...c, replies }
    })
    return changed ? out : l
  }
  return walk(list)
}

/** A heart set or taken back; the count moves by one unless Substack's own count is given. */
export function likeComment(list: BrpComment[], id: number, liked: boolean, likes: number | null = null): BrpComment[] {
  return updateComment(list, id, c => ({ ...c, liked, likes: likes ?? Math.max(0, c.likes + (liked === c.liked ? 0 : liked ? 1 : -1)) }))
}

/** A new comment: first in the thread, or last under its parent. */
export function insertComment(list: BrpComment[], comment: BrpComment, parentId: number | null): BrpComment[] {
  if (parentId === null) return [comment, ...list]
  return updateComment(list, parentId, c => ({ ...c, replies: [...c.replies, comment] }))
}

/** A comment taken out; one with replies stays as "deleted" so they keep their place. */
export function removeComment(list: BrpComment[], id: number): BrpComment[] {
  const walk = (l: BrpComment[]): BrpComment[] => {
    let changed = false
    const out = l.flatMap(c => {
      if (c.id === id) {
        changed = true
        return c.replies.length ? [{ ...c, deleted: true, body: '', name: '' }] : []
      }
      const replies = walk(c.replies)
      if (replies === c.replies) return [c]
      changed = true
      return [{ ...c, replies }]
    })
    return changed ? out : l
  }
  return walk(list)
}

/** A comment swapped for another (the stand-in for Substack's real one); the same list when absent. */
export function replaceComment(list: BrpComment[], id: number, next: BrpComment): BrpComment[] {
  return updateComment(list, id, () => next)
}

/** The next page added on, leaving out any comment already shown (a new one can shift the pages). */
export function appendPage(list: BrpComment[], page: BrpComment[]): BrpComment[] {
  const seen = new Set<number>()
  const mark = (l: BrpComment[]) => l.forEach(c => (seen.add(c.id), mark(c.replies)))
  mark(list)
  return [...list, ...page.filter(c => !seen.has(c.id))]
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString('en')} ${n === 1 ? one : many}`
}

/** The sentence above the Post button: who it posts as, and where. */
export function postingAs(who: string | null, title: string, pub: string, replyTo: string | null): string {
  const as = who ? `as ${who}` : 'under your Substack name'
  return replyTo ? `Posts publicly ${as}, as a reply to ${replyTo} on ${quoted(title)} in ${pub}.` : `Posts publicly ${as}, as a comment on ${quoted(title)} in ${pub}.`
}

/** The sentence above the Restack button: what is shared, with whom, and as whom. */
export function restackingAs(who: string | null, title: string, pub: string): string {
  const as = who ? `as ${who}` : 'under your Substack name'
  return `Shares ${quoted(title)} from ${pub} with your Substack followers, ${as}. It shows in their feeds and on your profile. You can undo it.`
}

/** The sentence above Undo restack. */
export function undoingAs(title: string, pub: string): string {
  return `Removes your restack of ${quoted(title)} from ${pub}. Your followers stop seeing it from you.`
}

/** A title in quotes, unless it already starts or ends with one ("\"Listen\": A talk" stays as it is). */
export function quoted(title: string): string {
  const t = title.trim()
  return /^["“'‘]|["”'’]$/.test(t) ? t : `"${t}"`
}
