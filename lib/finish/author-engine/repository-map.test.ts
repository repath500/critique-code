import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { capabilityManifestSchema } from '@critique/protocol'

import { buildAuthorRepositoryMap, buildRankedAskContext, renderAuthorRepositoryMap } from './repository-map.ts'

const digest = (character: string) => `sha256:${character.repeat(64)}` as const

const manifest = capabilityManifestSchema.parse({
  schema_version: 'critique.capability-manifest.v1',
  repository_state: {
    tree_digest: digest('a'),
    base_sha: 'abc123',
    candidate_sha: 'def456',
    relevant_file_digests: {},
    env_digest: digest('b'),
    observed_at: '2026-09-05T12:00:00.000Z',
  },
  manifest_digest: digest('c'),
  projects: [{
    project_id: 'web',
    root: '.',
    languages: ['TypeScript'],
    package_manager: 'pnpm',
    configured_capabilities: ['test.focused'],
  }],
  available_capabilities: ['test.focused', 'search.literal'],
  discovered_at: '2026-09-05T12:00:00.000Z',
})

test('repository map is deterministic, bounded, and excludes generated dependency trees', async () => {
  const root = await mkdtemp(join(tmpdir(), 'critique-author-map-'))
  try {
    await mkdir(join(root, 'src'), { recursive: true })
    await mkdir(join(root, 'test'), { recursive: true })
    await mkdir(join(root, 'node_modules', 'ignored'), { recursive: true })
    await mkdir(join(root, '.git'), { recursive: true })
    await writeFile(join(root, 'package.json'), '{"scripts":{"test":"vitest"}}\n')
    await writeFile(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n')
    await writeFile(join(root, 'vitest.config.ts'), 'export default {}\n')
    await writeFile(join(root, 'src', 'health.ts'), 'export const health = true\n')
    await writeFile(join(root, 'test', 'health.test.ts'), 'void 0\n')
    await writeFile(join(root, 'node_modules', 'ignored', 'dependency.ts'), 'ignore\n')
    await writeFile(join(root, '.git', 'config'), 'ignore\n')

    const first = await buildAuthorRepositoryMap({ workspace_root: root, manifest })
    const second = await buildAuthorRepositoryMap({ workspace_root: root, manifest })

    assert.deepEqual(second, first)
    assert.equal(first.files_indexed, 5)
    assert.deepEqual(first.languages, ['TypeScript'])
    assert.deepEqual(first.package_managers, ['pnpm'])
    assert.deepEqual(first.source_paths, ['src/health.ts'])
    assert.deepEqual(first.test_paths, ['test/health.test.ts'])
    assert.ok(first.configuration_paths.includes('package.json'))
    assert.ok(first.configuration_paths.includes('vitest.config.ts'))
    assert.equal(first.paths.includes('node_modules/ignored/dependency.ts'), false)
    assert.equal(first.paths.includes('.git/config'), false)
    assert.deepEqual(first.validation_capabilities, ['search.literal', 'test.focused'])
    assert.match(renderAuthorRepositoryMap(first), /Repository map \(prepared deterministically before authoring\)/)
    assert.match(renderAuthorRepositoryMap(first), /src\/health\.ts/)
    assert.doesNotMatch(renderAuthorRepositoryMap(first), /node_modules/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('buildRankedAskContext discovers targets past 5,000 files and ranks explicit paths first', async () => {
  const root = await mkdtemp(join(tmpdir(), 'critique-ask-ranked-'))
  try {
    await mkdir(join(root, '.agents', 'notes'), { recursive: true })
    await mkdir(join(root, 'lib', 'finish'), { recursive: true })
    await mkdir(join(root, 'node_modules', 'pkg'), { recursive: true })
    await Promise.all(
      Array.from({ length: 5_050 }, (_, index) =>
        writeFile(join(root, '.agents', 'notes', `a-${String(index).padStart(4, '0')}.md`), 'noise\n')),
    )
    await writeFile(join(root, 'lib', 'finish', 'retry-limit.ts'), 'export const MAX_RETRIES = 4\n')
    await writeFile(join(root, 'node_modules', 'pkg', 'retry-limit.ts'), 'ignore\n')
    const ranked = await buildRankedAskContext({
      workspace_root: root,
      question: 'Where does the retry limit come from?',
      max_paths: 10,
    })
    assert.ok(ranked.files_discovered >= 5_051)
    assert.equal(ranked.ranked_paths[0], 'lib/finish/retry-limit.ts')
    assert.equal(ranked.ranked_paths.some((path) => path.includes('node_modules')), false)
    assert.match(ranked.text, /lib\/finish\/retry-limit\.ts/)
    assert.match(ranked.text, /untrusted data/i)

    const explicit = await buildRankedAskContext({
      workspace_root: root,
      question: 'Explain lib/finish/retry-limit.ts',
      max_paths: 10,
    })
    assert.deepEqual(explicit.explicit_paths, ['lib/finish/retry-limit.ts'])
    assert.equal(explicit.ranked_paths[0], 'lib/finish/retry-limit.ts')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('repository map ranks task-relevant paths ahead of lexicographic path order', async () => {
  const root = await mkdtemp(join(tmpdir(), 'critique-author-map-rank-'))
  try {
    await mkdir(join(root, 'src'), { recursive: true })
    await mkdir(join(root, 'test'), { recursive: true })
    await writeFile(join(root, 'src', 'aaa.ts'), 'export const aaa = true\n')
    await writeFile(join(root, 'src', 'response_id.ts'), 'export const response_id = true\n')
    await writeFile(join(root, 'test', 'response_id.test.ts'), 'void 0\n')
    const map = await buildAuthorRepositoryMap({
      workspace_root: root, manifest, task_intent: 'Rename referenceable_id to response_id.', max_paths: 1,
    })
    assert.deepEqual(map.source_paths, ['src/response_id.ts'])
    assert.deepEqual(map.test_paths, ['test/response_id.test.ts'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
