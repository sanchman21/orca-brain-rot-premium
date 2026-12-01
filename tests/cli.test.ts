import { assert, test } from 'orca/testing'
import { cliEnv, orcaBins } from '../src/cli.ts'

test('macOS: the CLI is found in the app bundle, not beside the binary', () => {
  assert.deepEqual(orcaBins({ HOME: '/Users/reader' }, '/Applications/Orca.app/Contents/MacOS/Orca', 'darwin'), [
    '/Applications/Orca.app/Contents/Resources/bin/orca',
    'orca',
  ])
  // an app kept elsewhere, under another name
  assert.deepEqual(orcaBins({}, '/Users/reader/Apps/Orca Beta.app/Contents/MacOS/Orca Beta', 'darwin'), [
    '/Users/reader/Apps/Orca Beta.app/Contents/Resources/bin/orca',
    'orca',
  ])
})

test('Linux: the CLI beside the install, then the one Orca registers in ~/.local/bin', () => {
  assert.deepEqual(orcaBins({ HOME: '/home/reader' }, '/opt/Orca/orca', 'linux'), [
    '/opt/Orca/resources/bin/orca',
    '/home/reader/.local/bin/orca',
    'orca',
  ])
  // a binary that is not Orca's (a dev run under plain Node) leaves only the fallbacks
  assert.deepEqual(orcaBins({ HOME: '/home/reader/' }, '/usr/bin/node', 'linux'), ['/home/reader/.local/bin/orca', 'orca'])
})

test('Windows: the CLI beside Orca.exe, then the per-user install', () => {
  assert.deepEqual(orcaBins({ USERPROFILE: 'C:\\Users\\reader' }, 'D:\\Tools\\Orca\\Orca.exe', 'win32'), [
    'D:\\Tools\\Orca/resources/bin/orca.exe',
    'C:\\Users\\reader\\AppData\\Local/Programs/orca/resources/bin/orca.exe',
    'orca',
  ])
})

test('the CLI Orca names comes first, on every platform', () => {
  for (const platform of ['darwin', 'linux', 'win32'] as const) {
    assert.equal(orcaBins({ ORCA_CLI_COMMAND: '/custom/orca' }, '/x/y', platform)[0], '/custom/orca')
  }
})

test("the CLI's environment gets the Windows profile folders and loses Node's load hooks", () => {
  const env = cliEnv({ USERPROFILE: 'C:\\Users\\reader\\', NODE_OPTIONS: '--require x', ELECTRON_RUN_AS_NODE: '1', PATH: 'p' })
  assert.equal(env.APPDATA, 'C:\\Users\\reader\\AppData\\Roaming')
  assert.equal(env.LOCALAPPDATA, 'C:\\Users\\reader\\AppData\\Local')
  assert.equal(env.NODE_OPTIONS, undefined)
  assert.equal(env.ELECTRON_RUN_AS_NODE, undefined)
  assert.equal(env.PATH, 'p')
})
