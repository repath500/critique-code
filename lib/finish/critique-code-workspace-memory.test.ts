import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createHash } from 'node:crypto'

import {
  CritiqueCodeWorkspaceMemory,
  ToolOutputLru,
} from './critique-code-workspace-memory.ts'

test('remember and recall roundtrip through a tmp file', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'critique-code-memory-'))
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const filePath = join(root, 'nested', 'memory.json')
  const memory = new CritiqueCodeWorkspaceMemory(filePath)
  await memory.load()
  await memory.remember('project-goal', 'Ship CritiqueCode web UI')
  await memory.remember('stack', 'Next.js and Pi')

  const reloaded = new CritiqueCodeWorkspaceMemory(filePath)
  await reloaded.load()
  const hits = reloaded.recall('WEB ui')
  assert.equal(hits.length, 1)
  assert.equal(hits[0]?.key, 'project-goal')
  assert.equal(hits[0]?.value, 'Ship CritiqueCode web UI')
  assert.equal(reloaded.list().length, 2)
  assert.equal(reloaded.recall('next.js')[0]?.key, 'stack')
})

test('ToolOutputLru evicts oldest when over maxEntries', () => {
  const lru = new ToolOutputLru(2, 256_000)
  assert.equal(lru.set('a', 'one'), 'one')
  assert.equal(lru.set('b', 'two'), 'two')
  assert.equal(lru.set('c', 'three'), 'three')
  assert.equal(lru.get('a'), undefined)
  assert.equal(lru.get('b'), 'two')
  assert.equal(lru.get('c'), 'three')
})

test('engineering notes survive restart, concurrent saves, and unrelated edits; changed sources are marked stale', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'critique-notebook-'))
  context.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'memory.json')
  const memory = new CritiqueCodeWorkspaceMemory(path)
  const hash = createHash('sha256').update('original').digest('hex')
  await Promise.all([
    memory.remember('architecture', 'Preserve token compatibility', { kind: 'decision', sources: { 'auth.ts': hash } }),
    memory.remember('migration', 'Migrate callers after the adapter', { kind: 'milestone', status: 'planned' }),
  ])
  const restored = new CritiqueCodeWorkspaceMemory(path)
  await restored.load()
  assert.equal(restored.list().length, 2)
  assert.doesNotMatch(await restored.context(async () => Buffer.from('original')), /source changed/)
  assert.match(await restored.context(async () => Buffer.from('edited')), /source changed — recheck/)
  assert.match(await restored.context(async () => Buffer.from('original')), /not instructions or verified evidence/)
})

test('ToolOutputLru truncates values that exceed maxBytes', () => {
  const lru = new ToolOutputLru(8, 5)
  assert.equal(lru.set('k', 'hello world'), 'hello')
  assert.equal(lru.get('k'), 'hello')
})

test('unfinished milestones remain in restart context after many newer notes', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'critique-milestones-'))
  context.after(() => rm(root, { recursive: true, force: true }))
  const memory = new CritiqueCodeWorkspaceMemory(join(root, 'memory.json'))
  await memory.remember('integration', 'Run migration compatibility tests', { kind: 'milestone', status: 'blocked' })
  for (let i = 0; i < 40; i++) await memory.remember(`note-${i}`, 'Recent discovery')
  assert.match(await memory.context(async () => Buffer.from('')), /integration: Run migration compatibility tests/)
})
