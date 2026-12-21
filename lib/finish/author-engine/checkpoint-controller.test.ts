import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmod, lstat, mkdtemp, readFile, readlink, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'

import { AuthorCheckpointController } from './checkpoint-controller.ts'

const execFileAsync = promisify(execFile)

async function git(root: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd: root, encoding: 'utf8' })
  return stdout
}

async function initRepo(root: string): Promise<void> {
  await git(root, ['init', '-q'])
  await git(root, ['config', 'user.email', 'test@example.com'])
  await git(root, ['config', 'user.name', 'Test'])
  await git(root, ['add', '-A'])
  await git(root, ['commit', '-q', '-m', 'init'])
}

test('controller checkpoint rolls back create, replace, and delete batches without Git reset', async () => {
  const root = await mkdtemp(join(tmpdir(), 'critique-checkpoint-'))
  try {
    await writeFile(join(root, 'replace.ts'), 'before\n')
    await writeFile(join(root, 'delete.ts'), 'remove\n')
    const controller = new AuthorCheckpointController({ workspace_root: root, now: () => new Date('2026-09-05T12:00:00.000Z') })
    const batch = await controller.open('batch_replace', ['replace.ts', 'delete.ts', 'create.ts'])
    assert.equal(batch.entries.find((entry) => entry.path === 'create.ts')?.before_kind, 'missing')
    await writeFile(join(root, 'replace.ts'), 'after\n')
    await unlink(join(root, 'delete.ts'))
    await writeFile(join(root, 'create.ts'), 'new\n')
    await controller.recordAfter('batch_replace')
    const rolled = await controller.rollback('batch_replace')
    assert.equal(rolled.status, 'rolled_back')
    assert.equal(await readFile(join(root, 'replace.ts'), 'utf8'), 'before\n')
    assert.equal(await readFile(join(root, 'delete.ts'), 'utf8'), 'remove\n')
    await assert.rejects(readFile(join(root, 'create.ts'), 'utf8'), { code: 'ENOENT' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('checkpoint rollback preserves arbitrary file bytes exactly', async () => {
  const root = await mkdtemp(join(tmpdir(), 'critique-checkpoint-binary-'))
  try {
    const path = join(root, 'fixture.bin')
    const before = Buffer.from([0xff, 0xfe, 0xfd, 0x00, 0x41])
    await writeFile(path, before)
    const controller = new AuthorCheckpointController({ workspace_root: root })
    await controller.open('batch_binary', ['fixture.bin'])
    await writeFile(path, Buffer.from([0x01, 0x02, 0x03]))
    await controller.recordAfter('batch_binary')
    await controller.rollback('batch_binary')
    assert.deepEqual(await readFile(path), before)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('checkpoint rollback restores symlink targets without following them', async () => {
  const root = await mkdtemp(join(tmpdir(), 'critique-checkpoint-symlink-'))
  try {
    await writeFile(join(root, 'before.txt'), 'before\n')
    await writeFile(join(root, 'after.txt'), 'after\n')
    await symlink('before.txt', join(root, 'current.txt'))
    const controller = new AuthorCheckpointController({ workspace_root: root })
    await controller.open('batch_symlink', ['current.txt'])
    await unlink(join(root, 'current.txt'))
    await symlink('after.txt', join(root, 'current.txt'))
    await controller.recordAfter('batch_symlink')
    await controller.rollback('batch_symlink')
    assert.equal(await readlink(join(root, 'current.txt')), 'before.txt')
    assert.equal(await readFile(join(root, 'current.txt'), 'utf8'), 'before\n')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('checkpoint rollback stops on a concurrent edit and preserves the user content', async () => {
  const root = await mkdtemp(join(tmpdir(), 'critique-checkpoint-conflict-'))
  try {
    await writeFile(join(root, 'value.ts'), 'before\n')
    const controller = new AuthorCheckpointController({ workspace_root: root })
    await controller.open('batch_conflict', ['value.ts'])
    await writeFile(join(root, 'value.ts'), 'controller\n')
    await controller.recordAfter('batch_conflict')
    await writeFile(join(root, 'value.ts'), 'user edit\n')
    await assert.rejects(controller.rollback('batch_conflict'), /rollback conflict/i)
    assert.equal(await readFile(join(root, 'value.ts'), 'utf8'), 'user edit\n')
    assert.equal(controller.batch('batch_conflict')?.status, 'conflicted')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('successful batches are committed and cannot be replayed as rollback', async () => {
  const root = await mkdtemp(join(tmpdir(), 'critique-checkpoint-commit-'))
  try {
    await writeFile(join(root, 'value.ts'), 'before\n')
    const controller = new AuthorCheckpointController({ workspace_root: root })
    await controller.open('batch_commit', ['value.ts'])
    await writeFile(join(root, 'value.ts'), 'after\n')
    await controller.recordAfter('batch_commit')
    assert.equal(controller.commit('batch_commit').status, 'committed')
    await assert.rejects(controller.rollback('batch_commit'), /already committed/i)
    assert.equal((await controller.rollbackCommitted('batch_commit')).status, 'rolled_back')
    assert.equal(await readFile(join(root, 'value.ts'), 'utf8'), 'before\n')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('rollback restores file mode and detects a concurrent mode-only edit', async () => {
  const root = await mkdtemp(join(tmpdir(), 'critique-checkpoint-mode-'))
  try {
    const path = join(root, 'mode.ts')
    await writeFile(path, 'before\n', { mode: 0o600 })
    const controller = new AuthorCheckpointController({ workspace_root: root })
    await controller.open('batch_mode', ['mode.ts'])
    await writeFile(path, 'after\n')
    await chmod(path, 0o640)
    await controller.recordAfter('batch_mode')
    await chmod(path, 0o600)
    await assert.rejects(controller.rollback('batch_mode'), /rollback conflict/i)
    assert.equal((await lstat(path)).mode & 0o777, 0o600)

    await writeFile(path, 'before\n')
    const second = new AuthorCheckpointController({ workspace_root: root })
    await second.open('batch_mode_restore', ['mode.ts'])
    await writeFile(path, 'changed\n')
    await chmod(path, 0o640)
    await second.recordAfter('batch_mode_restore')
    const rolled = await second.rollback('batch_mode_restore')
    assert.equal(rolled.status, 'rolled_back')
    assert.equal(await readFile(path, 'utf8'), 'before\n')
    assert.equal((await lstat(path)).mode & 0o777, 0o600)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('openWorkspace does not snapshot clean tracked files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'critique-checkpoint-clean-'))
  try {
    await writeFile(join(root, 'clean.ts'), 'clean\n')
    await writeFile(join(root, 'other.ts'), 'other\n')
    await initRepo(root)
    const controller = new AuthorCheckpointController({ workspace_root: root })
    const batch = await controller.openWorkspace('batch_clean')
    assert.equal(batch.entries.length, 0)
    assert.equal(batch.entries.some((entry) => entry.path === 'clean.ts'), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('workspace rollback restores modified, deleted, already-dirty, and new files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'critique-checkpoint-mixed-'))
  try {
    await writeFile(join(root, 'modified.ts'), 'original\n')
    await writeFile(join(root, 'deleted.ts'), 'keep me\n')
    await writeFile(join(root, 'dirty.ts'), 'committed\n')
    await writeFile(join(root, 'untouched.ts'), 'untouched\n')
    await initRepo(root)
    await writeFile(join(root, 'dirty.ts'), 'dirty before command\n')
    const controller = new AuthorCheckpointController({ workspace_root: root })
    const opened = await controller.openWorkspace('batch_mixed')
    assert.deepEqual(opened.entries.map((entry) => entry.path), ['dirty.ts'])
    await writeFile(join(root, 'modified.ts'), 'controller change\n')
    await unlink(join(root, 'deleted.ts'))
    await writeFile(join(root, 'dirty.ts'), 'dirty after command\n')
    await writeFile(join(root, 'created.ts'), 'brand new\n')
    const recorded = await controller.recordAfter('batch_mixed')
    assert.deepEqual(
      recorded.entries.map((entry) => entry.path),
      ['created.ts', 'deleted.ts', 'dirty.ts', 'modified.ts'],
    )
    assert.equal(recorded.entries.some((entry) => entry.path === 'untouched.ts'), false)
    const rolled = await controller.rollback('batch_mixed')
    assert.equal(rolled.status, 'rolled_back')
    assert.equal(await readFile(join(root, 'modified.ts'), 'utf8'), 'original\n')
    assert.equal(await readFile(join(root, 'deleted.ts'), 'utf8'), 'keep me\n')
    assert.equal(await readFile(join(root, 'dirty.ts'), 'utf8'), 'dirty before command\n')
    assert.equal(await readFile(join(root, 'untouched.ts'), 'utf8'), 'untouched\n')
    await assert.rejects(readFile(join(root, 'created.ts'), 'utf8'), { code: 'ENOENT' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('workspace rollback refuses to clobber a concurrent edit after recordAfter', async () => {
  const root = await mkdtemp(join(tmpdir(), 'critique-checkpoint-ws-conflict-'))
  try {
    await writeFile(join(root, 'value.ts'), 'before\n')
    await initRepo(root)
    const controller = new AuthorCheckpointController({ workspace_root: root })
    await controller.openWorkspace('batch_ws_conflict')
    await writeFile(join(root, 'value.ts'), 'controller\n')
    await controller.recordAfter('batch_ws_conflict')
    await writeFile(join(root, 'value.ts'), 'user edit\n')
    await assert.rejects(controller.rollback('batch_ws_conflict'), /rollback conflict/i)
    assert.equal(await readFile(join(root, 'value.ts'), 'utf8'), 'user edit\n')
    assert.equal(controller.batch('batch_ws_conflict')?.status, 'conflicted')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('non-git workspace fallback still snapshots and rolls back files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'critique-checkpoint-fallback-'))
  try {
    await writeFile(join(root, 'a.txt'), 'a\n')
    const controller = new AuthorCheckpointController({ workspace_root: root })
    const opened = await controller.openWorkspace('batch_fallback')
    assert.deepEqual(opened.entries.map((entry) => entry.path), ['a.txt'])
    await writeFile(join(root, 'a.txt'), 'changed\n')
    await writeFile(join(root, 'new.txt'), 'new\n')
    await controller.recordAfter('batch_fallback')
    await controller.rollback('batch_fallback')
    assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'a\n')
    await assert.rejects(readFile(join(root, 'new.txt'), 'utf8'), { code: 'ENOENT' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('committed batches are evicted and old payloads stripped', async () => {
  const root = await mkdtemp(join(tmpdir(), 'critique-checkpoint-evict-'))
  try {
    await writeFile(join(root, 'file.txt'), 'v0\n')
    const controller = new AuthorCheckpointController({ workspace_root: root })
    for (let index = 0; index < 30; index += 1) {
      const id = `batch_evict_${String(index).padStart(2, '0')}` as `batch_${string}`
      await controller.open(id, ['file.txt'])
      await writeFile(join(root, 'file.txt'), `v${index + 1}\n`)
      await controller.recordAfter(id)
      controller.commit(id)
    }
    assert.equal(controller.batch('batch_evict_00'), undefined)
    assert.equal(controller.batch('batch_evict_04'), undefined)
    const retained = controller.batch('batch_evict_29')
    assert.ok(retained)
    assert.notEqual(retained.entries[0]?.before_bytes_base64, undefined)
    assert.equal(controller.batch('batch_evict_19')?.entries[0]?.before_bytes_base64, undefined)
    assert.notEqual(controller.batch('batch_evict_20')?.entries[0]?.before_bytes_base64, undefined)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
