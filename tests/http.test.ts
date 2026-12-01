import { assert, test } from 'orca/testing'
import { HttpError } from '../src/substack/http.ts'
import { fakeNet } from './net.ts'

test('an answer is kept for its time, then asked again', async () => {
  const net = fakeNet([[/x/, () => ({ body: { ok: 1 } })]])
  await net.http.json('https://substack.com/x', 60_000)
  await net.http.json('https://substack.com/x', 60_000)
  assert.equal(net.asked.length, 1)
  net.advance(61_000)
  await net.http.json('https://substack.com/x', 60_000)
  assert.equal(net.asked.length, 2)
})

test('the same URL asked twice at once is fetched once', async () => {
  const net = fakeNet([[/x/, () => ({ body: [] })]])
  await Promise.all([net.http.json('https://substack.com/x', 1000), net.http.json('https://substack.com/x', 1000)])
  assert.equal(net.asked.length, 1)
})

test('a signed-in answer is never served signed out', async () => {
  const net = fakeNet([[/feed/, (_u, cookie) => ({ body: { who: cookie ? 'me' : 'anyone' } })]])
  assert.deepEqual(await net.http.json('https://substack.com/feed', 60_000, { cookie: 'substack.sid=1' }), { who: 'me' })
  assert.deepEqual(await net.http.json('https://substack.com/feed', 60_000), { who: 'anyone' })
  assert.equal(net.asked.length, 2)
})

test('errors throw with their status, and are not cached', async () => {
  let n = 0
  const net = fakeNet([[/x/, () => ({ status: n++ === 0 ? 401 : 200, body: { ok: true } })]])
  await assert.rejects(net.http.json('https://substack.com/x', 60_000), (err: unknown) => err instanceof HttpError && err.status === 401)
  assert.deepEqual(await net.http.json('https://substack.com/x', 60_000), { ok: true })
})

test('a 429 holds every request back for a minute', async () => {
  let first = true
  const net = fakeNet([[/x/, () => (first ? ((first = false), { status: 429, body: {} }) : { body: {} })]])
  await assert.rejects(net.http.json('https://substack.com/x', 0))
  const before = Date.now()
  await net.http.json('https://substack.com/x', 0)
  // the fake clock moved a minute rather than the test waiting one
  assert.ok(Date.now() - before < 5_000)
  assert.equal(net.asked.length, 2)
})
