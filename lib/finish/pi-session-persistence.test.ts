import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  createPiSessionManagerForRole,
  forkPiSessionFile,
  piAuthorSessionDir,
  recordPiSessionFile,
  resolvePiSessionFile,
  sanitizeThreadId,
  type PiSessionManagerApi,
} from './pi-session-persistence.ts'

const reviewRoles = ['critic', 'specialist', 'adjudicator', 'repairer', 'verifier'] as const
const VENDOR_ENTRY = join(dirname(fileURLToPath(import.meta.url)), '../../packages/critique-code/.vendor/node_modules/@earendil-works/pi-coding-agent/dist/index.js')
const haveVendor = existsSync(VENDOR_ENTRY)

async function tmp<T>(fn: (root: string) => Promise<T>): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), 'pi-persist-'))
  try { return await fn(root) } finally { await rm(root, { recursive: true, force: true }) }
}

function mockSdk() {
  const calls: Array<{ fn: string; args: unknown[] }> = []
  const sdk: PiSessionManagerApi = {
    inMemory: (...args) => { calls.push({ fn: 'inMemory', args }); return { kind: 'mem' } },
    create: (cwd, dir, opts) => {
      calls.push({ fn: 'create', args: [cwd, dir, opts] })
      return { kind: 'created', getSessionFile: () => join(dir!, `2026_${opts!.id}.jsonl`) }
    },
    open: (...args) => { calls.push({ fn: 'open', args }); return { kind: 'opened' } },
  }
  return { sdk, calls }
}

test('sanitizeThreadId blocks traversal and bounds length', () => {
  assert.equal(sanitizeThreadId('../../etc/passwd'), '______etc_passwd')
  assert.match(sanitizeThreadId('../../etc/passwd'), /^[a-zA-Z0-9_.-]*$/)
  for (const bad of ['../x', 'a/b', 'a\\b', '..', '']) {
    const s = sanitizeThreadId(bad)
    assert.ok(!s.includes('/') && !s.includes('\\') && s !== '..' && s.length > 0, bad)
  }
  assert.equal(sanitizeThreadId('thread_1-A'), 'thread_1-A')
  assert.ok(sanitizeThreadId('x'.repeat(500)).length <= 80)
})

test('record/resolve round trip with permissions and containment', async () => tmp(async (root) => {
  const dir = piAuthorSessionDir(root)
  assert.equal(dir, join(root, 'pi-sessions'))
  assert.equal(resolvePiSessionFile(root, 't1'), undefined)
  await mkdir(dir, { recursive: true })
  const file = join(dir, 'a_1.jsonl')
  await recordPiSessionFile(root, 't1', file)
  assert.equal(resolvePiSessionFile(root, 't1'), undefined, 'missing file')
  await writeFile(file, '{}\n')
  assert.equal(resolvePiSessionFile(root, 't1'), file)
  assert.equal(statSync(join(dir, 'thread-index.json')).mode & 0o777, 0o600)
  assert.equal(statSync(dir).mode & 0o777, 0o700)
  await assert.rejects(recordPiSessionFile(root, 't2', join(dir, 'thread-index.json')))
}))

test('resolve rejects tampered index entries', async () => tmp(async (root) => {
  const dir = piAuthorSessionDir(root)
  await mkdir(dir, { recursive: true })
  await writeFile(join(root, 'secret.jsonl'), '{}')
  await writeFile(join(dir, 'thread-index.json'), JSON.stringify({ t: '../secret.jsonl', u: '/etc/passwd', v: 5 }))
  for (const t of ['t', 'u', 'v']) assert.equal(resolvePiSessionFile(root, t), undefined)
  await writeFile(join(dir, 'thread-index.json'), 'not json')
  assert.equal(resolvePiSessionFile(root, 't'), undefined)
}))

test('review roles always get inMemory, even with persistence', async () => tmp(async (root) => {
  for (const role of reviewRoles) {
    const { sdk, calls } = mockSdk()
    const r = await createPiSessionManagerForRole({
      sdkSessionManager: sdk, role, workspace_root: '/ws', session_id: 's',
      persistence: { store_root: root, thread_id: 't' },
    })
    assert.deepEqual(r.sessionManager, { kind: 'mem' })
    assert.equal(r.sessionFile, undefined)
    assert.equal(r.resumed, false)
    assert.deepEqual(calls.map((c) => c.fn), ['inMemory'])
    assert.deepEqual(calls[0]!.args, ['/ws', { id: 's' }])
  }
  assert.equal(existsSync(piAuthorSessionDir(root)), false)
}))

test('author without persistence or without create/open uses inMemory', async () => tmp(async (root) => {
  const { sdk } = mockSdk()
  const a = await createPiSessionManagerForRole({ sdkSessionManager: sdk, role: 'author', workspace_root: '/ws', session_id: 's' })
  assert.deepEqual(a.sessionManager, { kind: 'mem' })
  const b = await createPiSessionManagerForRole({
    sdkSessionManager: { inMemory: () => 'mem' }, role: 'author', workspace_root: '/ws', session_id: 's',
    persistence: { store_root: root, thread_id: 't' },
  })
  assert.equal(b.sessionManager, 'mem')
  assert.equal(b.resumed, false)
}))

test('author creates, records, then resumes with sessionDir as 2nd arg (mock)', async () => tmp(async (root) => {
  const { sdk, calls } = mockSdk()
  const persistence = { store_root: root, thread_id: 't1' }
  const first = await createPiSessionManagerForRole({ sdkSessionManager: sdk, role: 'author', workspace_root: '/ws', session_id: 'abc', persistence })
  assert.equal(first.resumed, false)
  assert.equal(first.sessionFile, join(piAuthorSessionDir(root), '2026_abc.jsonl'))
  await writeFile(first.sessionFile!, '{}\n')
  const second = await createPiSessionManagerForRole({ sdkSessionManager: sdk, role: 'author', workspace_root: '/ws', session_id: 'def', persistence })
  assert.equal(second.resumed, true)
  assert.deepEqual(second.sessionManager, { kind: 'opened' })
  const open = calls.find((c) => c.fn === 'open')!
  assert.deepEqual(open.args, [first.sessionFile, piAuthorSessionDir(root)])
  const third = await createPiSessionManagerForRole({ sdkSessionManager: sdk, role: 'author', workspace_root: '/ws', session_id: 'ghi', persistence: { ...persistence, resume: false } })
  assert.equal(third.resumed, false)
}))

test('forkPiSessionFile copies history with fresh header', async () => tmp(async (root) => {
  const dir = piAuthorSessionDir(root)
  await mkdir(dir, { recursive: true })
  const src = join(dir, 'src_1.jsonl')
  const header = { type: 'session', version: 3, id: 'old', timestamp: '2026-01-01T00:00:00.000Z', cwd: '/ws' }
  const body = JSON.stringify({ type: 'message', id: 'm1', parentId: null })
  await writeFile(src, `${JSON.stringify(header)}\n${body}\n`)
  await recordPiSessionFile(root, 'a', src)
  const forked = await forkPiSessionFile(root, 'a', 'b')
  assert.ok(forked && forked !== src)
  const lines = (await readFile(forked, 'utf8')).split('\n').filter(Boolean)
  const h = JSON.parse(lines[0]!)
  assert.notEqual(h.id, 'old')
  assert.equal(h.parentSession, src)
  assert.equal(h.cwd, '/ws')
  assert.equal(lines[1], body)
  assert.equal(resolvePiSessionFile(root, 'b'), forked)
  assert.equal(resolvePiSessionFile(root, 'a'), src)
  assert.equal(statSync(forked).mode & 0o777, 0o600)
  assert.equal(await forkPiSessionFile(root, 'missing', 'c'), undefined)
}))

test('REAL Pi 1.10.0 SessionManager: create, persist, reopen, fork, review isolation', { skip: !haveVendor }, async () => tmp(async (root) => {
  const mod = (await import(pathToFileURL(VENDOR_ENTRY).href)) as { SessionManager: PiSessionManagerApi & Record<string, any> }
  const SM = mod.SessionManager
  const ws = join(root, 'ws')
  await mkdir(ws)
  const persistence = { store_root: root, thread_id: 'thread/../1' }
  const first = await createPiSessionManagerForRole({ sdkSessionManager: SM, role: 'author', workspace_root: ws, session_id: 'sess-1', persistence })
  assert.equal(first.resumed, false)
  assert.ok(first.sessionFile?.startsWith(piAuthorSessionDir(root)))
  const sm = first.sessionManager as any
  sm.appendMessage({ role: 'user', content: 'hello', timestamp: Date.now() })
  sm.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'hi' }], api: 'x', provider: 'x', model: 'x', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: 'stop', timestamp: Date.now() })
  assert.ok(existsSync(first.sessionFile!), 'jsonl flushed')

  const again = await createPiSessionManagerForRole({ sdkSessionManager: SM, role: 'author', workspace_root: ws, session_id: 'sess-2', persistence })
  assert.equal(again.resumed, true)
  assert.equal(again.sessionFile, first.sessionFile)
  assert.equal((again.sessionManager as any).getEntries().length, 2)

  const forked = await forkPiSessionFile(root, persistence.thread_id, 'child')
  assert.ok(forked)
  const reopened = SM.open!(forked!, piAuthorSessionDir(root)) as any
  assert.equal(reopened.getEntries().length, 2)
  assert.notEqual(reopened.getSessionId(), sm.getSessionId())
  assert.ok(readFileSync(forked!, 'utf8').includes(first.sessionFile!))

  for (const role of reviewRoles) {
    const r = await createPiSessionManagerForRole({ sdkSessionManager: SM, role, workspace_root: ws, session_id: `r-${role}`, persistence })
    assert.equal(r.resumed, false)
    assert.equal(r.sessionFile, undefined)
    assert.equal((r.sessionManager as any).isPersisted(), false)
    assert.equal((r.sessionManager as any).getEntries().length, 0)
  }
}))
