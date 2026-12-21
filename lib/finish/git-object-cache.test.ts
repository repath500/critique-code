import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'

import { buildWorkingTreeCapsule, type ChangeCapsule } from '../change-capsule/index.ts'
import { lockHeldByLiveProcess, localCacheNamespaceRoot, tryAcquireLock } from './critique-code-local-cache.ts'
import { defaultGitRunner, PersistentGitObjectCache, type GitRunner } from './git-object-cache.ts'
import { GitWorktreePoolProvider, createLocalWorktreePool } from './worktree-pool.ts'

const exec = promisify(execFile)
const repoRoot = resolve(import.meta.dirname, '..', '..')
const fixture = join(import.meta.dirname, 'git-object-cache.fixture.ts')

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', ''])
  const pid = child.pid!
  await new Promise((resolveExit) => child.on('exit', resolveExit))
  return pid
}

async function setup(): Promise<{ base: string; source: string; home: string; sha: string }> {
  const base = await mkdtemp(join(tmpdir(), 'critique-git-cache-'))
  const source = join(base, 'source')
  const home = join(base, 'home')
  await mkdir(source)
  git(source, 'init', '-q', '-b', 'main')
  git(source, 'config', 'user.name', 'Critique Test')
  git(source, 'config', 'user.email', 'test@critique.invalid')
  await writeFile(join(source, 'value.txt'), 'base\n')
  await writeFile(join(source, 'keep.txt'), 'keep\n')
  git(source, 'add', '.')
  git(source, 'commit', '-qm', 'base')
  return { base, source, home, sha: git(source, 'rev-parse', 'HEAD') }
}

function cacheFor(home: string, options: Partial<ConstructorParameters<typeof PersistentGitObjectCache>[0]> = {}): PersistentGitObjectCache {
  return new PersistentGitObjectCache({ root: localCacheNamespaceRoot('git', { CRITIQUE_CODE_HOME: home }), base: home, maintain_interval_ms: 0, ...options })
}

function recordingRunner(log: string[][]): GitRunner {
  return async (args, options) => {
    log.push(args)
    return defaultGitRunner(args, options)
  }
}

function recordingPoolGit(log: string[][]) {
  return async (cwd: string | undefined, args: string[]) => {
    log.push(args)
    const { stdout } = await exec('git', args, { ...(cwd ? { cwd } : {}), encoding: 'utf8' })
    return stdout
  }
}

async function capsuleWith(source: string, edit: () => Promise<void>): Promise<ChangeCapsule> {
  await edit()
  const capsule = await buildWorkingTreeCapsule({ repositoryRoot: source })
  git(source, 'reset', '-q', '--hard')
  git(source, 'clean', '-qfd')
  return capsule
}

async function generationDirs(home: string): Promise<string[]> {
  const root = localCacheNamespaceRoot('git', { CRITIQUE_CODE_HOME: home })
  const result: string[] = []
  for (const source of (await readdir(root).catch(() => [] as string[])).filter((name) => name.startsWith('src_'))) {
    for (const generation of (await readdir(join(root, source, 'generations')).catch(() => [] as string[]))) {
      result.push(join(root, source, 'generations', generation))
    }
  }
  return result
}

async function treeContains(directory: string, needle: string): Promise<boolean> {
  const pending = [directory]
  while (pending.length > 0) {
    const current = pending.pop()!
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name)
      if (entry.isDirectory()) pending.push(path)
      else if ((await readFile(path)).includes(needle)) return true
    }
  }
  return false
}

test('a warm hit borrows cached history with no clone or fetch', async () => {
  const { base, source, home, sha } = await setup()
  try {
    const capsule = await capsuleWith(source, async () => { await writeFile(join(source, 'value.txt'), 'candidate\n') })
    const first = cacheFor(home)
    const firstPool = new GitWorktreePoolProvider({ poolRoot: await mkdtemp(join(base, 'pool-')), objects: first })
    const lease = await firstPool.allocate({ source_repository: source, capsule, purpose: 'deterministic' })
    assert.equal(await readFile(join(lease.root, 'value.txt'), 'utf8'), 'candidate\n')
    await firstPool.dispose()
    assert.equal(first.stats.filled, 1)

    const cacheLog: string[][] = []
    const poolLog: string[][] = []
    const warm = cacheFor(home, { git: recordingRunner(cacheLog) })
    const warmPool = new GitWorktreePoolProvider({ poolRoot: await mkdtemp(join(base, 'pool-')), objects: warm, git: recordingPoolGit(poolLog) })
    const warmLease = await warmPool.allocate({ source_repository: source, capsule, purpose: 'deterministic' })
    assert.equal(git(warmLease.root, 'rev-parse', 'HEAD'), sha)
    assert.deepEqual((await warmLease.captureDiff()).changed_paths, ['value.txt'])
    assert.equal(warm.stats.hits, 1)
    const all = [...cacheLog, ...poolLog].map((args) => args.join(' '))
    assert.equal(all.some((line) => /\b(clone|fetch)\b/.test(line)), false, all.join('\n'))
    assert.equal(warmPool.objectStats.borrowed, 1)
    await warmPool.dispose()
    assert.equal((await generationDirs(home)).length, 1)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('candidate commits, blobs, excludes and environment files never reach the shared store', async () => {
  const { base, source, home } = await setup()
  try {
    const marker = `CANDIDATE_ONLY_${Date.now()}`
    const envMarker = `ENV_SECRET_${Date.now()}`
    const capsuleA = await capsuleWith(source, async () => {
      await writeFile(join(source, 'value.txt'), `${marker}\n`)
      await writeFile(join(source, 'untracked-a.txt'), 'untracked a\n')
    })
    const capsuleB = await capsuleWith(source, async () => { await writeFile(join(source, 'keep.txt'), 'other\n') })
    const environment = { files: [{ path: '.env.local', content: Buffer.from(`TOKEN=${envMarker}\n`) }], secretValues: [] }

    const cached = new GitWorktreePoolProvider({ poolRoot: await mkdtemp(join(base, 'pool-')), objects: cacheFor(home) })
    const ephemeral = new GitWorktreePoolProvider({ poolRoot: await mkdtemp(join(base, 'pool-')) })
    const [repairA, leaseB, plainA] = await Promise.all([
      cached.allocate({ source_repository: source, capsule: capsuleA, purpose: 'repair', local_environment: environment, additional_patch: '' }),
      cached.allocate({ source_repository: source, capsule: capsuleB, purpose: 'deterministic' }),
      ephemeral.allocate({ source_repository: source, capsule: capsuleA, purpose: 'repair', local_environment: environment }),
    ])
    // Release one lease while the other still captures its diff.
    await leaseB.release()
    await writeFile(join(repairA.root, 'value.txt'), 'repaired\n')
    const [cachedDiff, ephemeralDiff] = await Promise.all([repairA.captureDiff(), (async () => {
      await writeFile(join(plainA.root, 'value.txt'), 'repaired\n')
      return plainA.captureDiff()
    })()])
    assert.deepEqual(cachedDiff, ephemeralDiff, 'cached and ephemeral pools produce identical repair diffs')
    assert.equal(git(repairA.root, 'rev-parse', 'HEAD^{tree}'), git(plainA.root, 'rev-parse', 'HEAD^{tree}'), 'identical candidate trees')
    const candidateCommit = git(repairA.root, 'rev-parse', 'HEAD')
    const candidateBlob = git(repairA.root, 'rev-parse', 'HEAD:value.txt')

    const [generation] = await generationDirs(home)
    assert.ok(generation)
    assert.throws(() => git(generation, 'cat-file', '-e', candidateCommit), 'candidate commit is private to the pool')
    assert.throws(() => git(generation, 'cat-file', '-e', candidateBlob), 'candidate blob is private to the pool')
    assert.equal(await treeContains(generation, envMarker), false)
    assert.equal(await treeContains(generation, '.env.local'), false, 'exclude rules stay in the private repository')
    assert.equal(git(source, 'status', '--porcelain'), '', 'source checkout untouched')
    await Promise.all([cached.dispose(), ephemeral.dispose()])
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('new and unadvertised commits extend the current generation; force-pushed history still resolves', async () => {
  const { base, source, home } = await setup()
  try {
    const cache = cacheFor(home)
    const first = await cache.borrow({ source, commit: git(source, 'rev-parse', 'HEAD') })
    assert.equal(first.outcome, 'filled')
    git(source, 'checkout', '-q', '--detach')
    await writeFile(join(source, 'value.txt'), 'detached\n')
    git(source, 'commit', '-qam', 'detached')
    const detached = git(source, 'rev-parse', 'HEAD')
    git(source, 'checkout', '-q', 'main')
    const second = await cache.borrow({ source, commit: detached })
    assert.equal(second.outcome, 'extended')
    assert.equal(second.objects_dir, first.objects_dir)
    git(source, 'reset', '-q', '--hard', detached)
    git(source, 'commit', '-q', '--amend', '-m', 'rewritten')
    const rewritten = await cache.borrow({ source, commit: git(source, 'rev-parse', 'HEAD') })
    assert.equal(rewritten.outcome, 'extended')
    await assert.rejects(cache.borrow({ source, commit: 'f'.repeat(40) }), /base_unavailable|Local cache unavailable/)
    await Promise.all([first.release(), second.release(), rewritten.release()])
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('maintenance reclaims dead pins and superseded generations but never live ones', async () => {
  const { base, source, home } = await setup()
  try {
    // rotate_after_ms 0: every miss starts a new generation.
    const cache = cacheFor(home, { rotate_after_ms: 0 })
    const live = await cache.borrow({ source, commit: git(source, 'rev-parse', 'HEAD') })
    await writeFile(join(source, 'value.txt'), 'two\n')
    git(source, 'commit', '-qam', 'two')
    const crashed = await cache.borrow({ source, commit: git(source, 'rev-parse', 'HEAD') })
    // Simulate the borrower of `crashed` dying: rewrite its pin owner to a dead pid.
    const pinsRoot = join(crashed.objects_dir, '..', '..', '..', 'pins')
    const crashedGeneration = crashed.objects_dir.split('/').at(-2)!
    const [pin] = (await readdir(join(pinsRoot, crashedGeneration))).filter((name) => name.startsWith('pin-'))
    await writeFile(join(pinsRoot, crashedGeneration, pin!, 'owner.json'), JSON.stringify({ pid: await deadPid(), host: hostname(), token: 'dead', acquired_at: 0 }))
    await writeFile(join(source, 'value.txt'), 'three\n')
    git(source, 'commit', '-qam', 'three')
    const current = await cache.borrow({ source, commit: git(source, 'rev-parse', 'HEAD') })
    await current.release()
    assert.equal((await generationDirs(home)).length, 3)

    const result = await cache.maintain()
    assert.equal(result.ran, true)
    const remaining = await generationDirs(home)
    assert.ok(remaining.some((dir) => live.objects_dir.startsWith(dir)), 'live pinned generation kept')
    assert.ok(!remaining.some((dir) => crashed.objects_dir.startsWith(dir)), 'dead-pinned superseded generation reclaimed')
    assert.ok(remaining.some((dir) => current.objects_dir.startsWith(dir)), 'current generation kept while not idle')
    await live.release()
    assert.deepEqual(await cache.clear(), { removed: 2, skipped_active: 0 })
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('unsafe storage, budget pressure and unsupported sources fall back to the ephemeral pool', async () => {
  const { base, source, home, sha } = await setup()
  try {
    const capsule = await capsuleWith(source, async () => { await writeFile(join(source, 'value.txt'), 'candidate\n') })
    await mkdir(join(home, 'cache'), { recursive: true })
    await chmod(join(home, 'cache'), 0o777)
    const unsafe = new GitWorktreePoolProvider({ poolRoot: await mkdtemp(join(base, 'pool-')), objects: cacheFor(home) })
    const lease = await unsafe.allocate({ source_repository: source, capsule, purpose: 'deterministic' })
    assert.equal(await readFile(join(lease.root, 'value.txt'), 'utf8'), 'candidate\n')
    assert.deepEqual(unsafe.objectStats.fallback_reasons, { unsafe_permissions: 1 })
    await unsafe.dispose()
    await chmod(join(home, 'cache'), 0o700)

    const tiny = cacheFor(home, { max_total_bytes: 1 })
    await assert.rejects(tiny.borrow({ source, commit: sha }), (error: Error & { reason?: string }) => error.reason === 'budget')

    const shallow = join(base, 'shallow')
    git(base, 'clone', '-q', '--depth', '1', `file://${source}`, shallow)
    await assert.rejects(cacheFor(home).borrow({ source: shallow, commit: git(shallow, 'rev-parse', 'HEAD') }),
      (error: Error & { reason?: string }) => error.reason === 'shallow_source')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('two real processes share one generation and keep isolated results', async () => {
  const { base, source, home } = await setup()
  try {
    await writeFile(join(source, 'value.txt'), 'working tree change\n')
    const env = { ...process.env, CRITIQUE_CODE_HOME: home, CRITIQUE_CODE_GIT_CACHE: 'on' }
    const run = (hold: string, purpose = 'deterministic') => exec(process.execPath, [
      '--import', join(repoRoot, 'scripts/register-test-path-alias.mjs'), '--experimental-strip-types', '--no-warnings', fixture, source, hold, purpose,
    ], { cwd: repoRoot, env, maxBuffer: 16 * 1024 * 1024 }).then(({ stdout }) => JSON.parse(stdout) as { diff: { patch: string }; object_stats: { borrowed: number; fallbacks: number } })
    const [one, two] = await Promise.all([run('300'), run('0', 'repair')])
    assert.equal(one.object_stats.fallbacks + two.object_stats.fallbacks, 0)
    assert.equal(one.object_stats.borrowed, 1)
    assert.equal(two.object_stats.borrowed, 1)
    assert.match(one.diff.patch, /working tree change/)
    assert.equal((await generationDirs(home)).length, 1)
    const ephemeral = await exec(process.execPath, [
      '--import', join(repoRoot, 'scripts/register-test-path-alias.mjs'), '--experimental-strip-types', '--no-warnings', fixture, source,
    ], { cwd: repoRoot, env: { ...env, CRITIQUE_CODE_GIT_CACHE: 'off' } }).then(({ stdout }) => JSON.parse(stdout) as { diff: { patch: string } })
    assert.equal(one.diff.patch, ephemeral.diff.patch)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('the local pool factory stays ephemeral unless the Git cache is switched on', async () => {
  const off = await createLocalWorktreePool({ env: { CRITIQUE_CODE_GIT_CACHE: 'off' } })
  assert.equal((off as unknown as { objects?: unknown }).objects, undefined)
  await off.dispose()
})

test('locks exclude live owners and are broken only when the owner has died', async () => {
  const base = await mkdtemp(join(tmpdir(), 'critique-lock-'))
  try {
    const path = join(base, 'example.lock')
    const held = await tryAcquireLock(path)
    assert.ok(held)
    assert.equal(await tryAcquireLock(path), undefined)
    assert.equal(await lockHeldByLiveProcess(path), true)
    await held.release()
    assert.equal(await lockHeldByLiveProcess(path), false)

    await mkdir(path)
    await writeFile(join(path, 'owner.json'), JSON.stringify({ pid: await deadPid(), host: hostname(), token: 'x', acquired_at: 0 }))
    assert.equal(await lockHeldByLiveProcess(path), false)
    const recovered = await tryAcquireLock(path)
    assert.ok(recovered, 'a dead owner releases its lock')
    await recovered.release()

    // An unreadable owner record is treated as held, never as expired.
    await mkdir(path)
    await writeFile(join(path, 'owner.json'), '{corrupt')
    assert.equal(await lockHeldByLiveProcess(path), true)
    assert.equal(await tryAcquireLock(path), undefined)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
