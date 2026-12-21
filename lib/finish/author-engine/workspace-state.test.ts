import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  AuthorWorkspaceBoundary,
  captureAuthorWorkspaceState,
  workspacePathDelta,
} from './workspace-state.ts'

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

async function repository(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'critique-author-boundary-'))
  git(root, 'init', '-q')
  git(root, 'config', 'user.name', 'Critique Test')
  git(root, 'config', 'user.email', 'test@critique.invalid')
  await writeFile(join(root, 'preexisting.ts'), 'const before = true\n')
  await writeFile(join(root, 'stable.ts'), 'export const stable = true\n')
  git(root, 'add', '.')
  git(root, 'commit', '-qm', 'base')
  return root
}

test('the live boundary attributes only real author deltas, not pre-existing dirty paths', async () => {
  const root = await repository()
  try {
    await writeFile(join(root, 'preexisting.ts'), 'const before = false\n')
    const observations: Awaited<ReturnType<AuthorWorkspaceBoundary['reconcile']>>[] = []
    const boundary = new AuthorWorkspaceBoundary({
      repository_root: root,
      now: () => new Date('2026-09-05T12:00:00.000Z'),
      on_observation: (observation) => { observations.push(observation) },
    })
    await boundary.initialize()
    assert.deepEqual(boundary.initialChangedPaths(), ['preexisting.ts'])

    const first = await boundary.observe('author_write', async () => {
      await writeFile(join(root, 'new.ts'), 'export const added = true\n')
      return 'ok'
    })
    assert.equal(first.observation.changed, true)
    assert.deepEqual(first.observation.changed_paths, ['new.ts'])
    assert.deepEqual(boundary.mutationPaths(), ['new.ts'])
    assert.equal(boundary.sequence(), 1)
    assert.equal(observations.length, 1)

    const noOp = await boundary.observe('author_write', async () => {
      await writeFile(join(root, 'new.ts'), 'export const added = true\n')
    })
    assert.equal(noOp.observation.changed, false)
    assert.deepEqual(noOp.observation.changed_paths, [])
    assert.equal(boundary.sequence(), 1)
    assert.equal(observations.length, 1)

    await writeFile(join(root, 'preexisting.ts'), 'const before = changed again\n')
    const external = await boundary.reconcile('external')
    assert.equal(external?.changed, true)
    assert.deepEqual(external?.changed_paths, ['preexisting.ts'])
    assert.deepEqual(boundary.mutationPaths(), ['new.ts'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('failed operations are reconciled when they changed the workspace', async () => {
  const root = await repository()
  try {
    const seen: string[][] = []
    const boundary = new AuthorWorkspaceBoundary({
      repository_root: root,
      on_observation: (observation) => { seen.push(observation.changed_paths) },
    })
    await boundary.initialize()
    await assert.rejects(
      boundary.observe('author_exec', async () => {
        await writeFile(join(root, 'partial.ts'), 'partial\n')
        throw new Error('command failed after writing')
      }),
      /command failed after writing/,
    )
    assert.deepEqual(seen, [['partial.ts']])
    assert.deepEqual(boundary.mutationPaths(), ['partial.ts'])
    assert.equal(boundary.sequence(), 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('path deltas include create, delete, and content replacement with per-path digests', async () => {
  const root = await repository()
  try {
    const before = await captureAuthorWorkspaceState(root)
    await unlink(join(root, 'stable.ts'))
    await writeFile(join(root, 'created.ts'), 'created\n')
    const after = await captureAuthorWorkspaceState(root)
    assert.deepEqual(workspacePathDelta(before, after), ['created.ts', 'stable.ts'])
    assert.equal((await readFile(join(root, 'created.ts'), 'utf8')), 'created\n')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a failed observer is retried before the next workspace epoch is accepted', async () => {
  const root = await repository()
  try {
    let failures = 1
    const seen: string[] = []
    const boundary = new AuthorWorkspaceBoundary({
      repository_root: root,
      on_observation: (observation) => {
        seen.push(observation.after.digest)
        if (failures > 0) {
          failures -= 1
          throw new Error('downstream ledger unavailable')
        }
      },
    })
    await boundary.initialize()
    await assert.rejects(boundary.observe('author_write', async () => {
      await writeFile(join(root, 'retry.ts'), 'retry\n')
    }), /downstream ledger unavailable/)
    assert.equal(boundary.sequence(), 1)
    await boundary.reconcile('external')
    assert.equal(boundary.sequence(), 1)
    assert.equal(seen.length, 2)
    assert.equal(seen[0], seen[1])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('recordKnownWrite updates state incrementally and reconcile rebases digest without spurious external mutation', async () => {
  const root = await repository()
  try {
    const observations: Array<{ source: string; changed: boolean; paths: string[] }> = []
    const rebased: Array<{ before: string; after: string }> = []
    const boundary = new AuthorWorkspaceBoundary({
      repository_root: root,
      on_observation: (obs) => {
        observations.push({ source: obs.source, changed: obs.changed, paths: obs.changed_paths })
      },
      on_digest_rebased: (obs) => {
        rebased.push({ before: obs.before.digest, after: obs.after.digest })
      },
    })
    await boundary.initialize()
    const content = 'export const x = 2\n'
    await writeFile(join(root, 'a.ts'), content)
    const { createHash } = await import('node:crypto')
    const digest = `sha256:${createHash('sha256').update(content).digest('hex')}` as `sha256:${string}`
    const writeObs = await boundary.recordKnownWrite({
      source: 'author_write',
      path: 'a.ts',
      previous_digest: null,
      resulting_digest: digest,
    })
    assert.equal(writeObs.changed, true)
    assert.deepEqual(writeObs.changed_paths, ['a.ts'])
    assert.equal(boundary.capsule(), undefined)
    assert.equal(observations.length, 1)

    const reconObs = await boundary.reconcile('external')
    assert.equal(reconObs?.changed, false)
    assert.equal(observations.length, 1)
    assert.equal(rebased.length, 1)
    assert.ok(boundary.capsule())
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
