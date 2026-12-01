import { assert, test } from 'orca/testing'
import type { Cli } from '../src/cli.ts'
import { inFocused, selectorOf } from '../src/tabs.ts'

test('a workspace is named by the id workspace.readContext gives', () => {
  assert.equal(selectorOf({ id: 'identity:local:abc123' }), 'identity:local:abc123')
  assert.equal(selectorOf({ id: 'folder:f1' }), 'folder:f1')
  assert.equal(selectorOf({ id: 'repo-1::C:/src/app' }), 'id:repo-1::C:/src/app')
  assert.equal(selectorOf({ id: 'plain' }), null)
})

test('a new tab opens in the focused workspace, not wherever the worker runs', async () => {
  const calls: string[][] = []
  const cli: Cli = async args => {
    calls.push(args)
    return args.includes('active') ? { ok: false, reason: 'No Orca workspace contains the current directory' } : { ok: true, result: { browserPageId: 'p' } }
  }
  const open = inFocused(cli, async () => ({ id: 'identity:local:abc123' }))
  const r = await open(['tab', 'create', '--url', 'https://substack.com', '--worktree', 'active', '--focus'])
  assert.ok(r.ok)
  // the answer says where the tab went, so the sign-in can list only that workspace's tabs
  assert.equal(r.ok && r.worktree, 'identity:local:abc123')
  assert.deepEqual(calls, [['tab', 'create', '--url', 'https://substack.com', '--worktree', 'identity:local:abc123', '--focus']])
  // commands without `--worktree active` pass straight through
  await open(['cookie', 'get', '--page', 'p'])
  assert.deepEqual(calls[1], ['cookie', 'get', '--page', 'p'])
})

test('with no workspace focused, it still tries active, and names no workspace', async () => {
  const calls: string[][] = []
  const cli: Cli = async args => (calls.push(args), { ok: true, result: { browserPageId: 'p' } })
  const r = await inFocused(cli, async () => null)(['tab', 'create', '--worktree', 'active'])
  assert.ok(r.ok)
  assert.equal(r.ok && r.worktree, undefined)
  assert.deepEqual(calls, [['tab', 'create', '--worktree', 'active']])
})

test('when the focused workspace refuses, active is tried and its failure is not the one shown', async () => {
  const calls: string[][] = []
  const cli: Cli = async args => (calls.push(args), { ok: false, reason: args.includes('active') ? 'no workspace here' : 'gone' })
  const r = await inFocused(cli, async () => ({ id: 'folder:f1' }))(['tab', 'create', '--worktree', 'active'])
  assert.equal(r.ok, false)
  assert.equal(!r.ok && r.reason, 'gone')
  assert.equal(calls.length, 2)
})
