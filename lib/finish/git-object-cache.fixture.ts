// Fresh-process driver for the Git object cache tests and the local
// benchmark. Allocates one review workspace for the current working tree
// exactly as a new local review would, captures its diff, and prints a JSON
// summary. Optional `hold_ms` keeps the lease open to exercise concurrency.
//
// Usage: node … git-object-cache.fixture.ts <repository_root> [hold_ms] [purpose]
// The cache switch and location come from the environment
// (CRITIQUE_CODE_GIT_CACHE, CRITIQUE_CODE_HOME).

import { buildWorkingTreeCapsule } from '../change-capsule/index.ts'
import { createLocalWorktreePool } from './worktree-pool.ts'

const [repositoryRoot, holdArg, purposeArg] = process.argv.slice(2)
if (!repositoryRoot) {
  process.stderr.write('usage: fixture <repository_root> [hold_ms] [purpose]\n')
  process.exit(2)
}
const purpose = purposeArg === 'repair' ? 'repair' : 'deterministic'

const capsule = await buildWorkingTreeCapsule({ repositoryRoot })
const started = performance.now()
const pool = await createLocalWorktreePool()
let allocateMs = 0
let firstWorkerMs = 0
let cleanupMs = 0
let diff: { patch: string; changed_paths: string[] } | undefined
try {
  const lease = await pool.allocate({ source_repository: repositoryRoot, capsule, purpose })
  allocateMs = performance.now() - started
  firstWorkerMs = allocateMs
  diff = await lease.captureDiff()
  if (holdArg) await new Promise((resolveHold) => setTimeout(resolveHold, Number(holdArg)))
  await lease.release()
} finally {
  const cleanupStarted = performance.now()
  await pool.dispose()
  cleanupMs = performance.now() - cleanupStarted
}
process.stdout.write(`${JSON.stringify({
  diff,
  object_stats: pool.objectStats,
  timings: { allocate_ms: allocateMs, first_worker_ms: firstWorkerMs, cleanup_ms: cleanupMs },
})}\n`)
