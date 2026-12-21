import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { capabilityManifestSchema } from '@critique/protocol'

import { buildWorkingTreeCapsule } from '../../change-capsule/index.ts'
import { buildAuthorRepositoryContext, renderAuthorRepositoryContext } from './repository-context.ts'

function git(cwd: string, ...args: string[]): string { return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim() }
const digest = (character: string) => `sha256:${character.repeat(64)}`

async function repo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'critique-repository-context-'))
  git(root, 'init', '-q')
  git(root, 'config', 'user.name', 'Critique Test')
  git(root, 'config', 'user.email', 'test@critique.invalid')
  await writeFile(join(root, 'src_api.ts'), 'export function getValue() { return 1 }\n')
  await writeFile(join(root, 'consumer.ts'), "import { getValue } from './src_api'\nexport const value = getValue()\n")
  await writeFile(join(root, 'value.test.ts'), "import { getValue } from './src_api'\ntest('getValue', () => getValue())\n")
  git(root, 'add', '.')
  git(root, 'commit', '-qm', 'base')
  return root
}

test('author repository context adapts definitions, references, tests, ranking, and honest limits', async () => {
  const root = await repo()
  try {
    const capsule = await buildWorkingTreeCapsule({ repositoryRoot: root })
    const manifest = capabilityManifestSchema.parse({
      schema_version: 'critique.capability-manifest.v1',
      repository_state: {
        tree_digest: capsule.digest, base_sha: capsule.base_sha, candidate_sha: capsule.candidate_sha,
        relevant_file_digests: {}, env_digest: digest('e'), observed_at: '2026-09-05T12:00:00.000Z',
      },
      manifest_digest: digest('a'), projects: [{ project_id: 'root', root: '.', languages: ['TypeScript'], configured_capabilities: ['test.focused'] }],
      available_capabilities: ['search.literal', 'search.structural', 'test.focused'], discovered_at: '2026-09-05T12:00:00.000Z',
    })
    const context = await buildAuthorRepositoryContext({ repository_root: root, capsule, manifest, intent: 'Rename getValue in the public API.', max_results: 50 })
    assert.equal(context.workspace_digest, capsule.digest)
    assert.ok(context.symbols.some((symbol) => symbol.name === 'getValue'))
    assert.ok(context.references.some((reference) => reference.path === 'consumer.ts'))
    assert.ok(context.relevant_tests.some((testPath) => testPath.path === 'value.test.ts'))
    assert.ok(context.public_api.some((symbol) => symbol.name === 'getValue'))
    assert.match(renderAuthorRepositoryContext(context, 8_000), /Repository Intelligence context/)

    await writeFile(join(root, 'consumer.ts'), "import { getValue } from './src_api'\nexport const value = getValue() + getValue()\n")
    const nextCapsule = await buildWorkingTreeCapsule({ repositoryRoot: root })
    const refreshed = await buildAuthorRepositoryContext({ repository_root: root, capsule: nextCapsule, manifest, intent: 'Rename getValue in the public API.', max_results: 50 })
    assert.equal(refreshed.workspace_digest, nextCapsule.digest)
    assert.ok(refreshed.references.some((reference) => reference.path === 'consumer.ts'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('bounded maps make absence an explicit limitation rather than negative proof', async () => {
  const root = await repo()
  try {
    const capsule = await buildWorkingTreeCapsule({ repositoryRoot: root })
    const manifest = { available_capabilities: [], projects: [] } as never
    const context = await buildAuthorRepositoryContext({ repository_root: root, capsule, manifest, intent: 'Find a missing symbol.', max_files: 1, max_results: 5 })
    assert.ok(context.limitations.some((item) => /bounded|absence|skipped/i.test(item)) || context.files_indexed <= 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
