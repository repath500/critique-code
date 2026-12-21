// Fresh-process driver for the cross-session index tests and the local
// benchmark. Builds one author repository context exactly as a new local
// author session would and prints a comparable JSON summary on stdout.
//
// Usage: node … repository-intelligence-disk-cache.fixture.ts <repository_root> <intent> [max_files]
// The cache switch and location come from the environment
// (CRITIQUE_CODE_INDEX_CACHE, CRITIQUE_CODE_HOME).

import { capabilityManifestSchema } from '@critique/protocol'

import { buildWorkingTreeCapsule } from '../change-capsule/index.ts'
import { AuthorRepositoryContextBuilder } from './author-engine/repository-context.ts'
import { openAuthorIntelligenceStore } from './repository-intelligence-disk-cache.ts'

const [repositoryRoot, intent, maxFilesArg] = process.argv.slice(2)
if (!repositoryRoot || !intent) {
  process.stderr.write('usage: fixture <repository_root> <intent> [max_files]\n')
  process.exit(2)
}

const started = performance.now()
const capsule = await buildWorkingTreeCapsule({ repositoryRoot })
const capsuleMs = performance.now() - started
const digest = `sha256:${'e'.repeat(64)}`
const manifest = capabilityManifestSchema.parse({
  schema_version: 'critique.capability-manifest.v1',
  repository_state: {
    tree_digest: capsule.digest, base_sha: capsule.base_sha, candidate_sha: capsule.candidate_sha,
    relevant_file_digests: {}, env_digest: digest, observed_at: '2026-12-16T00:00:00.000Z',
  },
  manifest_digest: digest,
  projects: [{ project_id: 'root', root: '.', languages: ['TypeScript'], configured_capabilities: [] }],
  available_capabilities: ['search.literal'],
  discovered_at: '2026-12-16T00:00:00.000Z',
})
const storeStarted = performance.now()
const store = await openAuthorIntelligenceStore({ repository_root: repositoryRoot })
const storeMs = performance.now() - storeStarted
const builder = new AuthorRepositoryContextBuilder({ max_files: Number(maxFilesArg ?? 1_000), ...(store ? { store } : {}) })
const buildStarted = performance.now()
const context = await builder.build({ repository_root: repositoryRoot, capsule, manifest, intent, max_results: 100 })
const buildMs = performance.now() - buildStarted
await builder.flush()

const intelligence = context.intelligence
const { intelligence: _omitted, ...rest } = context
process.stdout.write(`${JSON.stringify({
  context: rest,
  snapshot_digest: intelligence?.snapshot_digest,
  files: intelligence?.files,
  build: intelligence ? { ...intelligence.build } : undefined,
  store: store ? store.stats : null,
  timings: { capsule_ms: capsuleMs, open_store_ms: storeMs, build_ms: buildMs },
})}\n`)
