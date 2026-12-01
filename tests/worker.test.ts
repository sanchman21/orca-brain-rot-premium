import { assert, mountWorker, test } from 'orca/testing'
import * as worker from '../src/worker.ts'
import { card, pub } from './fixtures.ts'

test('the worker keeps saved posts and follows in its own storage', async () => {
  const w = await mountWorker(worker)
  const empty = await w.request('brp.library', {})
  assert.deepEqual(empty, { saved: [], read: {}, follows: [] })
  const c = card('https://a.substack.com/p/x', pub('A', 'https://a.substack.com'))
  const lib = await w.request('brp.mark', { card: c, saved: true })
  assert.equal(lib.saved[0].key, c.key)
  const fol = await w.request('brp.follow', { pub: c.pub, on: true })
  assert.equal(fol.follows[0].base, 'https://a.substack.com')
  await w.deactivate()
})

test('the worker refuses what is not a post or a newsletter', async () => {
  const w = await mountWorker(worker)
  await assert.rejects(w.request('brp.mark', { card: { key: 1 } as never, saved: true }))
  await assert.rejects(w.request('brp.follow', { pub: { name: 'x', base: 'javascript:alert(1)' } as never, on: true }))
  await assert.rejects(w.request('brp.open', { url: 'file:///etc/passwd' }))
  await w.deactivate()
})

test('signed out until a cookie is kept', async () => {
  const w = await mountWorker(worker)
  const s = await w.request('brp.login', { action: 'status' })
  assert.equal(s.state, 'out')
  await w.deactivate()
})

test('the worker sends likes and comments only for a real post with a *.substack.com home', async () => {
  const w = await mountWorker(worker)
  const ref = { url: 'https://www.custom.blog/p/x', base: 'https://www.custom.blog', home: 'https://custom.substack.com', postId: 5, pubId: 3 }
  // each of these is refused before anything is sent
  await assert.rejects(w.request('brp.like', { ref: { ...ref, home: 'https://www.custom.blog' }, on: true }))
  await assert.rejects(w.request('brp.like', { ref: { ...ref, home: 'https://evil.example/x.substack.com' }, on: true }))
  await assert.rejects(w.request('brp.like', { ref: { ...ref, postId: -1 }, on: true }))
  await assert.rejects(w.request('brp.comment', { ref, body: 42 as never }))
  await assert.rejects(w.request('brp.comment', { ref, body: 'hi', parentId: 1.5 }))
  await assert.rejects(w.request('brp.uncomment', { ref, commentId: 'all' as never }))
  await assert.rejects(w.request('brp.comments', { ref: { ...ref, base: 'javascript:alert(1)' } }))
  // signed out (no cookie kept in a fresh worker), a write is refused without a request
  await assert.rejects(w.request('brp.like', { ref, on: true }), /Sign in/)
  await assert.rejects(w.request('brp.comment', { ref, body: 'hi' }), /Sign in/)
  await assert.rejects(w.request('brp.restack', { ref, on: true }), /Sign in/)
  await assert.rejects(w.request('brp.restack', { ref: { ...ref, postId: 0 }, on: true }))
  await w.deactivate()
})
