import type { BrpComment } from 'orca'
import { assert, test } from 'orca/testing'
import { appendPage, findComment, insertComment, likeComment, postingAs, quoted, removeComment, replaceComment, restackingAs, undoingAs } from '../panel/thread.ts'

const c = (id: number, replies: BrpComment[] = [], extra: Partial<BrpComment> = {}): BrpComment => ({
  id,
  body: `body ${id}`,
  name: `N${id}`,
  handle: null,
  photo: null,
  userId: id * 10,
  date: 0,
  likes: 2,
  liked: false,
  byAuthor: false,
  deleted: false,
  replies,
  ...extra,
})

test('a heart moves the count by one at once, and Substack own count wins when it comes', () => {
  const list = [c(1, [c(2)])]
  const on = likeComment(list, 2, true)
  assert.equal(findComment(on, 2)?.likes, 3)
  assert.equal(findComment(on, 2)?.liked, true)
  // the rest of the thread is the same objects: only the path to the change is new
  assert.equal(on === list, false)
  assert.equal(likeComment(list, 99, true), list)
  const settled = likeComment(on, 2, true, 7)
  assert.equal(findComment(settled, 2)?.likes, 7)
  // rolled back to what it was
  const back = likeComment(on, 2, false, 2)
  assert.deepEqual(findComment(back, 2), findComment(list, 2))
})

test('a new comment goes first, a reply goes last under its parent', () => {
  const list = [c(1, [c(2)]), c(3)]
  assert.deepEqual(
    insertComment(list, c(9), null).map(x => x.id),
    [9, 1, 3],
  )
  const replied = insertComment(list, c(9), 1)
  assert.deepEqual(
    replied[0].replies.map(x => x.id),
    [2, 9],
  )
  const swapped = replaceComment(replied, 9, c(900))
  assert.equal(findComment(swapped, 900)?.id, 900)
  assert.equal(findComment(swapped, 9), null)
})

test('a removed comment goes, unless it has replies to keep in place', () => {
  const list = [c(1, [c(2)]), c(3)]
  assert.deepEqual(
    removeComment(list, 3).map(x => x.id),
    [1],
  )
  const kept = removeComment(list, 1)
  assert.equal(kept[0].deleted, true)
  assert.equal(kept[0].body, '')
  assert.equal(kept[0].replies[0].id, 2)
  assert.equal(removeComment(list, 42), list)
})

test('a later page leaves out comments already on screen', () => {
  const list = [c(1, [c(2)])]
  assert.deepEqual(
    appendPage(list, [c(2), c(3), c(1)]).map(x => x.id),
    [1, 3],
  )
})

test('the review line says it is public, under whose name, and where', () => {
  assert.equal(postingAs('Sanch', 'Big post', 'Custom', null), 'Posts publicly as Sanch, as a comment on "Big post" in Custom.')
  assert.equal(postingAs(null, 'Big post', 'Custom', 'Priya'), 'Posts publicly under your Substack name, as a reply to Priya on "Big post" in Custom.')
})

test('a title that brings its own quotes is not quoted twice', () => {
  assert.equal(quoted('"Listen Like You Might Be Wrong": A Talk'), '"Listen Like You Might Be Wrong": A Talk')
  assert.equal(quoted('Why I left "Big Tech"'), 'Why I left "Big Tech"')
  assert.equal(quoted(' Plain title '), '"Plain title"')
})

test('the restack confirm says what is shared, with whom, as whom, and that it can be undone', () => {
  assert.equal(restackingAs('Sanch', 'Big post', 'Custom'), 'Shares "Big post" from Custom with your Substack followers, as Sanch. It shows in their feeds and on your profile. You can undo it.')
  assert.match(restackingAs(null, 'Big post', 'Custom'), /under your Substack name/)
  assert.equal(undoingAs('Big post', 'Custom'), 'Removes your restack of "Big post" from Custom. Your followers stop seeing it from you.')
})
