import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'

import type { RepositoryIntelligenceSnapshot } from '@critique/protocol'

import { RepositoryIntelligenceBuilder, repositoryKey } from './repository-intelligence-builder.ts'
import { TypeScriptRepositoryParser } from './repository-intelligence-parser.ts'
import { LocalRepositorySourceAdapter } from './repository-intelligence-source.ts'
import { MemoryRepositoryIntelligenceStore } from './repository-intelligence-store.ts'
import { checkoutIdentity, localCacheNamespaceRoot, localCacheSwitches } from './critique-code-local-cache.ts'
import {
  IntelligenceDiskCache,
  SessionRepositoryIntelligenceStore,
  openAuthorIntelligenceStore,
} from './repository-intelligence-disk-cache.ts'
import type { RepositoryFileInventory } from './repository-capability-scanner.ts'

const exec = promisify(execFile)
const repoRoot = resolve(import.meta.dirname, '..', '..')
const fixture = join(import.meta.dirname, 'repository-intelligence-disk-cache.fixture.ts')
const INTENT = 'Rename getValue in the public API and update consumer tests.'

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

async function writeFiles(root: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content)
  }
}

async function fixtureRepository(): Promise<{ base: string; root: string; home: string }> {
  const base = await mkdtemp(join(tmpdir(), 'critique-index-cache-'))
  const root = join(base, 'repo')
  const home = join(base, 'home')
  await mkdir(root)
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'config', 'user.name', 'Critique Test')
  git(root, 'config', 'user.email', 'test@critique.invalid')
  const files: Record<string, string> = {
    'src/api.ts': 'export function getValue() { return 1 }\nexport function other() { return getValue() }\n',
    'src/consumer.ts': "import { getValue } from './api'\nexport const value = getValue()\n",
    'tests/value.test.ts': "import { getValue } from '../src/api'\ntest('getValue', () => getValue())\n",
    'README.md': '# fixture\n',
  }
  for (let index = 0; index < 20; index += 1) {
    files[`src/module-${index}.ts`] = `import { getValue } from './api'\nexport function compute${index}(input: number) { return input + getValue() + ${index} }\n`
  }
  await writeFiles(root, files)
  git(root, 'add', '.')
  git(root, 'commit', '-qm', 'base')
  return { base, root, home }
}

type FixtureOutput = {
  context: Record<string, unknown>
  snapshot_digest: string
  files: unknown[]
  build: { parsed_files: number; reused_files: number; skipped_files: number; limitations: string[] }
  store: { disk_hits: number; disk_misses: Record<string, number>; publishes: number } | null
}

async function runFresh(root: string, home: string, cache: 'on' | 'off', intent = INTENT): Promise<FixtureOutput> {
  const { stdout } = await exec(process.execPath, [
    '--import', join(repoRoot, 'scripts/register-test-path-alias.mjs'),
    '--experimental-strip-types', '--no-warnings', fixture, root, intent,
  ], {
    cwd: repoRoot,
    env: { ...process.env, CRITIQUE_CODE_HOME: home, CRITIQUE_CODE_INDEX_CACHE: cache },
    maxBuffer: 64 * 1024 * 1024,
  })
  return JSON.parse(stdout) as FixtureOutput
}

/** Everything a build produces except timestamps and reuse counters. */
function comparable(output: FixtureOutput): unknown {
  return { context: output.context, snapshot_digest: output.snapshot_digest, files: output.files, skipped: output.build.skipped_files, limitations: output.build.limitations }
}

test('cache switches default on and only accept an explicit off', () => {
  assert.deepEqual(localCacheSwitches({}), { index: true, git: true })
  assert.deepEqual(localCacheSwitches({ CRITIQUE_CODE_INDEX_CACHE: 'off', CRITIQUE_CODE_GIT_CACHE: 'on' }), { index: false, git: true })
  assert.deepEqual(localCacheSwitches({ CRITIQUE_CODE_INDEX_CACHE: '0', CRITIQUE_CODE_GIT_CACHE: 'false' }), { index: false, git: false })
  assert.deepEqual(localCacheSwitches({ CRITIQUE_CODE_INDEX_CACHE: 'yes please', CRITIQUE_CODE_GIT_CACHE: 'NO' }), { index: true, git: false })
})

test('fresh processes reuse persisted parse results with output identical to an empty-store build', async () => {
  const { base, root, home } = await fixtureRepository()
  try {
    const disabled = await runFresh(root, home, 'off')
    assert.equal(disabled.store, null)
    assert.equal(await readdir(home).catch(() => []).then((entries) => entries.length), 0, 'disabled cache must not write')

    const fill = await runFresh(root, home, 'on')
    assert.equal(fill.store!.disk_hits, 0)
    assert.equal(fill.store!.publishes, 1)
    const warm = await runFresh(root, home, 'on')
    assert.equal(warm.store!.disk_hits, 1)
    assert.equal(warm.build.parsed_files, 0, 'an unchanged warm run parses nothing')
    assert.equal(warm.build.reused_files, disabled.build.parsed_files)
    assert.deepEqual(comparable(warm), comparable(disabled))
    assert.deepEqual(comparable(fill), comparable(disabled))

    // Same-size rapid edit, staged and unstaged changes, untracked addition,
    // deletion and rename: the warm build must match an empty-store build.
    await writeFile(join(root, 'src/consumer.ts'), "import { getValue } from './api'\nexport const VALUE = getValue()\n")
    await writeFile(join(root, 'src/module-1.ts'), "export function compute1() { return 2 }\n")
    git(root, 'add', 'src/module-1.ts')
    await writeFile(join(root, 'src/new-file.ts'), "import { getValue } from './api'\nexport const fresh = getValue()\n")
    await rm(join(root, 'src/module-2.ts'))
    await rename(join(root, 'src/module-3.ts'), join(root, 'src/module-renamed.ts'))
    const edited = await runFresh(root, home, 'on')
    const editedCold = await runFresh(root, home, 'off')
    assert.deepEqual(comparable(edited), comparable(editedCold))
    assert.ok(edited.build.reused_files > 0)
    assert.ok(edited.build.parsed_files >= 3 && edited.build.parsed_files <= 4, `parsed ${edited.build.parsed_files}`)

    // Branch switch.
    git(root, 'stash', '-u', '-q')
    git(root, 'checkout', '-q', '-b', 'feature')
    await writeFile(join(root, 'src/api.ts'), 'export function getValue() { return 42 }\n')
    git(root, 'commit', '-qam', 'feature')
    const switched = await runFresh(root, home, 'on')
    assert.deepEqual(comparable(switched), comparable(await runFresh(root, home, 'off')))

    // A different intent selects files differently; still identical to cold.
    const otherIntent = 'Investigate compute7 in module seven.'
    assert.deepEqual(comparable(await runFresh(root, home, 'on', otherIntent)), comparable(await runFresh(root, home, 'off', otherIntent)))
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

class FixedInventory implements RepositoryFileInventory {
  readonly files: string[]
  constructor(files: string[]) { this.files = files }
  async list(): Promise<string[]> { return [...this.files] }
}

async function snapshotFor(root: string, files: string[], parser = new TypeScriptRepositoryParser()): Promise<RepositoryIntelligenceSnapshot> {
  return new RepositoryIntelligenceBuilder({
    source: new LocalRepositorySourceAdapter({ inventory: new FixedInventory(files) }),
    store: new MemoryRepositoryIntelligenceStore(),
    parsers: [parser],
  }).build({ repository_root: root, repository_key: repositoryKey(root), state_digest: `sha256:${'a'.repeat(64)}` })
}

test('corrupt, foreign or tampered cache entries are rejected and trigger a normal build', async () => {
  const { base, root, home } = await fixtureRepository()
  try {
    const identity = (await checkoutIdentity(root))!
    const cacheRoot = localCacheNamespaceRoot('author', { CRITIQUE_CODE_HOME: home })
    const disk = new IntelligenceDiskCache({ root: cacheRoot, base: home })
    const snapshot = await snapshotFor(root, ['src/api.ts', 'src/consumer.ts'])
    assert.equal(await disk.publish(identity.key, snapshot), 'published')
    assert.ok('snapshot' in await disk.load(identity.key, snapshot.repository_key))
    assert.deepEqual(await disk.load(identity.key, repositoryKey('/elsewhere')), { miss: 'wrong_key' })

    const entry = join(cacheRoot, identity.key)
    const snapshotPath = join(entry, `${snapshot.snapshot_digest.slice(7)}.json`)
    const persisted = JSON.parse(await readFile(snapshotPath, 'utf8')) as RepositoryIntelligenceSnapshot
    assert.deepEqual(persisted.build.limitations, [], 'free-form limitations are never persisted')

    // Valid JSON and valid schema, but a record was modified.
    const tampered = structuredClone(persisted)
    tampered.files[0]!.symbols[0]!.name = 'injected'
    await writeFile(snapshotPath, JSON.stringify(tampered))
    assert.deepEqual(await disk.load(identity.key, snapshot.repository_key), { miss: 'digest_mismatch' })

    await writeFile(snapshotPath, '{not json')
    assert.deepEqual(await disk.load(identity.key, snapshot.repository_key), { miss: 'malformed' })
    await writeFile(join(entry, 'latest.json'), JSON.stringify({ snapshot_digest: 'sha256:nope' }))
    assert.deepEqual(await disk.load(identity.key, snapshot.repository_key), { miss: 'malformed' })

    // Oversized snapshots are refused before reading.
    const small = new IntelligenceDiskCache({ root: cacheRoot, base: home, max_snapshot_bytes: 64 })
    assert.equal(await small.publish(identity.key, snapshot), 'oversized')

    // The full session store survives every one of these and still builds.
    assert.equal(await disk.publish(identity.key, snapshot), 'published')
    await writeFile(snapshotPath, JSON.stringify(tampered))
    const store = new SessionRepositoryIntelligenceStore({ disk, checkout_key: identity.key })
    const rebuilt = await new RepositoryIntelligenceBuilder({
      source: new LocalRepositorySourceAdapter({ inventory: new FixedInventory(['src/api.ts', 'src/consumer.ts']) }),
      store,
      parsers: [new TypeScriptRepositoryParser()],
    }).build({ repository_root: root, repository_key: snapshot.repository_key, state_digest: snapshot.state_digest })
    assert.equal(rebuilt.build.parsed_files, 2)
    // A disk hit is retained for the rest of the session.
    const sessionStore = new SessionRepositoryIntelligenceStore({ disk, checkout_key: identity.key })
    await disk.publish(identity.key, snapshot)
    assert.ok(await sessionStore.loadLatest(snapshot.repository_key))
    assert.equal((await sessionStore.loadLatest(snapshot.repository_key))?.snapshot_digest, snapshot.snapshot_digest)
    assert.equal(sessionStore.stats.disk_loads, 1)
    assert.equal(rebuilt.snapshot_digest, snapshot.snapshot_digest)
    assert.equal(store.stats.disk_misses.digest_mismatch, 1)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('a parser upgrade invalidates persisted records for that parser', async () => {
  const { base, root, home } = await fixtureRepository()
  try {
    const identity = (await checkoutIdentity(root))!
    const disk = new IntelligenceDiskCache({ root: localCacheNamespaceRoot('author', { CRITIQUE_CODE_HOME: home }), base: home })
    const files = ['src/api.ts', 'src/consumer.ts']
    const build = (parser: TypeScriptRepositoryParser) => new RepositoryIntelligenceBuilder({
      source: new LocalRepositorySourceAdapter({ inventory: new FixedInventory(files) }),
      store: new SessionRepositoryIntelligenceStore({ disk, checkout_key: identity.key }),
      parsers: [parser],
    }).build({ repository_root: root, repository_key: repositoryKey(root), state_digest: `sha256:${'a'.repeat(64)}` })
    await build(new TypeScriptRepositoryParser())
    assert.equal((await build(new TypeScriptRepositoryParser())).build.reused_files, 2)
    class UpgradedParser extends TypeScriptRepositoryParser {
      override get parser_id(): string { return `${super.parser_id}+upgraded` }
    }
    const upgraded = await build(new UpgradedParser())
    assert.equal(upgraded.build.reused_files, 0)
    assert.equal(upgraded.build.parsed_files, 2)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('storage failures, contention and crashes cost reuse but never the graph', async () => {
  const { base, root, home } = await fixtureRepository()
  try {
    const identity = (await checkoutIdentity(root))!
    const cacheRoot = localCacheNamespaceRoot('author', { CRITIQUE_CODE_HOME: home })
    const disk = new IntelligenceDiskCache({ root: cacheRoot, base: home })
    const snapshot = await snapshotFor(root, ['src/api.ts'])

    // Concurrent publishers: every call settles, exactly one snapshot remains.
    const outcomes = await Promise.all(Array.from({ length: 8 }, () => disk.publish(identity.key, snapshot)))
    assert.ok(outcomes.includes('published'))
    assert.ok(outcomes.every((outcome) => outcome === 'published' || outcome === 'contended'))
    const entry = join(cacheRoot, identity.key)
    assert.deepEqual((await readdir(entry)).filter((name) => name.endsWith('.json')).sort(), [`${snapshot.snapshot_digest.slice(7)}.json`, 'latest.json'].sort())

    // Crash between the snapshot rename and the pointer rename: the pointer
    // still names the previous, intact snapshot.
    const next = await snapshotFor(root, ['src/api.ts', 'src/consumer.ts'])
    await writeFile(join(entry, `${next.snapshot_digest.slice(7)}.json`), JSON.stringify(next))
    await writeFile(join(entry, '.latest.crashed.tmp'), 'partial')
    const afterCrash = await disk.load(identity.key, snapshot.repository_key)
    assert.ok('snapshot' in afterCrash && afterCrash.snapshot.snapshot_digest === snapshot.snapshot_digest)
    assert.equal(await disk.publish(identity.key, next), 'published')
    assert.deepEqual((await readdir(entry)).filter((name) => name !== '.write.lock').sort(), [`${next.snapshot_digest.slice(7)}.json`, 'latest.json'].sort())

    // Unwritable storage (disk full behaves the same way): publish fails,
    // the build still returns the graph.
    await chmod(entry, 0o500)
    try {
      const store = new SessionRepositoryIntelligenceStore({ disk, checkout_key: identity.key })
      await store.loadLatest(repositoryKey(root))
      const built = await new RepositoryIntelligenceBuilder({
        source: new LocalRepositorySourceAdapter({ inventory: new FixedInventory(['src/api.ts', 'src/consumer.ts', 'tests/value.test.ts']) }),
        store,
        parsers: [new TypeScriptRepositoryParser()],
      }).build({ repository_root: root, repository_key: repositoryKey(root), state_digest: `sha256:${'b'.repeat(64)}` })
      assert.equal(built.files.length, 3)
      assert.ok(store.stats.publish_skips.failed! >= 1)
    } finally {
      await chmod(entry, 0o700)
    }
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('the cache refuses symlinked, shared, foreign or in-checkout storage', async () => {
  const { base, root, home } = await fixtureRepository()
  try {
    // Cache home inside the working tree.
    assert.equal(await openAuthorIntelligenceStore({ repository_root: root, env: { CRITIQUE_CODE_INDEX_CACHE: 'on', CRITIQUE_CODE_HOME: join(root, '.cache-home') } })
      .then(async (store) => {
        if (!store) return 'none'
        await store.save(await snapshotFor(root, ['src/api.ts']))
        return store.stats.publishes === 0 ? 'refused' : 'published'
      }), 'refused')

    // Symlinked cache directory.
    const target = join(base, 'elsewhere')
    await mkdir(target, { mode: 0o700 })
    await mkdir(join(home, 'cache'), { recursive: true, mode: 0o700 })
    await symlink(target, join(home, 'cache', 'v1'))
    const symlinked = new IntelligenceDiskCache({ root: localCacheNamespaceRoot('author', { CRITIQUE_CODE_HOME: home }), base: home })
    const identity = (await checkoutIdentity(root))!
    assert.equal(await symlinked.publish(identity.key, await snapshotFor(root, ['src/api.ts'])), 'failed')
    assert.deepEqual(await symlinked.load(identity.key, repositoryKey(root)), { miss: 'unsafe_storage' })
    await rm(join(home, 'cache', 'v1'))

    // Group-readable cache directory.
    await mkdir(join(home, 'cache', 'v1'), { mode: 0o755 })
    await chmod(join(home, 'cache', 'v1'), 0o755)
    assert.equal(await symlinked.publish(identity.key, await snapshotFor(root, ['src/api.ts'])), 'failed')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('linked worktrees and re-created repositories get separate cache identities', async () => {
  const { base, root } = await fixtureRepository()
  try {
    const first = (await checkoutIdentity(root))!
    git(root, 'worktree', 'add', '-q', join(base, 'linked'))
    const linked = (await checkoutIdentity(join(base, 'linked')))!
    assert.notEqual(first.key, linked.key)
    assert.equal(first.key, (await checkoutIdentity(root))!.key)
    await rm(join(root, '.git'), { recursive: true, force: true })
    git(root, 'init', '-q')
    assert.notEqual((await checkoutIdentity(root))!.key, first.key)
    assert.equal(await checkoutIdentity(join(root, 'src')), undefined, 'a subdirectory is ambiguous')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('maintenance evicts idle and over-budget checkouts but keeps the active one', async () => {
  const { base, root, home } = await fixtureRepository()
  try {
    let now = Date.now()
    const cacheRoot = localCacheNamespaceRoot('author', { CRITIQUE_CODE_HOME: home })
    const disk = new IntelligenceDiskCache({ root: cacheRoot, base: home, idle_expiry_ms: 1_000, now: () => now })
    const snapshot = await snapshotFor(root, ['src/api.ts'])
    const keys = ['ck_' + 'a'.repeat(32), 'ck_' + 'b'.repeat(32), 'ck_' + 'c'.repeat(32)]
    for (const key of keys) assert.equal(await disk.publish(key, snapshot), 'published')
    now += 60_000
    // Expired entries are only judged by last use; touch the kept one.
    assert.ok('snapshot' in await disk.load(keys[2]!, snapshot.repository_key))
    const result = await disk.maintain({ keep: keys[2]! })
    assert.equal(result.evicted, 2)
    assert.deepEqual((await readdir(cacheRoot)).filter((name) => name.startsWith('ck_')), [keys[2]])
    assert.deepEqual(await disk.clear(), { removed: 1, skipped_active: 0 })
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
