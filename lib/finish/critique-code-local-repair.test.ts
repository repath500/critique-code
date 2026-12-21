import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { critiqueCodeReviewOutcomeSchema } from '@critique/protocol'

import { buildWorkingTreeCapsule } from '../change-capsule/index.ts'
import {
  repairableCritiqueFindings,
  runLocalCritiqueCodeRepair,
  toRepairPortfolioFinding,
} from './critique-code-local-repair.ts'
import { FileCritiqueCodeOutcomeStore } from './critique-code-report-store.ts'
import { testVerifiedRepairPortfolioRun } from './critique-code.test-support.ts'
import { GitWorktreePoolProvider } from './worktree-pool.ts'

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

const digest = (character: string): `sha256:${string}` => `sha256:${character.repeat(64)}`

function noChangeOutcome() {
  const route = {
    schema_version: 'critique.review-route.v1' as const,
    route_id: `route_${'1'.repeat(24)}`,
    review_run_id: 'review_no_change_repair',
    repository_state_digest: digest('a'),
    capsule_digest: digest('a'),
    requested_depth: 'quick' as const,
    recommended_depth: 'quick' as const,
    selected_depth: 'quick' as const,
    spend_tier: 'deterministic_only' as const,
    risk_level: 'none' as const,
    under_provisioned: false,
    traits: [],
    lenses: [],
    obligation_ids: [],
    reasons: ['no_change' as const],
    prechecks: [],
    limitations: [],
    routed_at: '2026-08-15T04:00:00.000Z',
  }
  return critiqueCodeReviewOutcomeSchema.parse({
    schema_version: 'critique.code-review-outcome.v1',
    route,
    preflight: {
      schema_version: 'critique.review-preflight.v1',
      preflight_id: `preflight_${'2'.repeat(24)}`,
      route,
      status: 'deterministic_complete',
      model_spend_allowed: false,
      checks: [],
      blocking_reasons: [],
      limitations: [],
      completed_at: '2026-08-15T04:00:01.000Z',
    },
    status: 'deterministic_complete',
    completed_at: '2026-08-15T04:00:02.000Z',
  })
}

test('repairable finding mapping rejects unproven lifecycle entry into the portfolio schema', () => {
  const finding = {
    hypothesis_id: `hyp_${'a'.repeat(24)}`,
    decision_id: `adj_${'b'.repeat(24)}`,
    proof_state: 'SUPPORTED' as const,
    severity: 'medium' as const,
    defect_class: 'correctness' as const,
    claim: 'timeout is ignored',
    mechanism: 'deadline is not checked',
    expected_bad_behavior: 'request hangs',
    affected_code: [{ path: 'queue.ts' }],
    evidence_ids: ['ev_support'],
    threat_model_refs: [],
  }
  const mapped = toRepairPortfolioFinding(finding, { findings: [finding] } as never)
  assert.equal(mapped.lifecycle, 'VERIFIED')
  assert.equal(mapped.rank, 'verified')
  assert.equal(mapped.reproduction, undefined)
})

test('PROVEN findings without replay metadata enter repair conservatively', () => {
  const finding = {
    hypothesis_id: `hyp_${'c'.repeat(24)}`,
    decision_id: `adj_${'d'.repeat(24)}`,
    proof_state: 'PROVEN' as const,
    severity: 'high' as const,
    defect_class: 'correctness' as const,
    claim: 'zero is rejected',
    mechanism: 'parser drops zero',
    expected_bad_behavior: 'valid zero fails',
    affected_code: [{ path: 'value.ts' }],
    evidence_ids: ['ev_repro'],
    threat_model_refs: [],
  }
  const mapped = toRepairPortfolioFinding(finding, { findings: [finding] } as never)
  assert.equal(mapped.rank, 'verified')
  assert.equal(mapped.lifecycle, 'VERIFIED')
  assert.equal(mapped.reproduction, undefined)
  assert.deepEqual(mapped.evidence_ids, finding.evidence_ids)
})

test('fully materialized CritiqueCode reproduction metadata survives repair mapping', () => {
  const finding = {
    hypothesis_id: `hyp_${'e'.repeat(24)}`,
    decision_id: `adj_${'f'.repeat(24)}`,
    proof_state: 'PROVEN' as const,
    severity: 'high' as const,
    defect_class: 'correctness' as const,
    claim: 'zero is rejected',
    mechanism: 'parser drops zero',
    expected_bad_behavior: 'valid zero fails',
    affected_code: [{ path: 'value.ts' }],
    evidence_ids: ['ev_repro'],
    threat_model_refs: [],
    reproduction: {
      reproduction_id: 'repro_source',
      evidence_id: 'ev_repro',
      command: 'value.test.ts',
      exit_code: 1,
      output_digest: digest('a'),
    },
  }
  const mapped = toRepairPortfolioFinding(finding, { findings: [finding] } as never)
  assert.equal(mapped.rank, 'proven')
  assert.deepEqual(mapped.reproduction, finding.reproduction)
})

test('local repair loads a stored Outcome and refuses unreviewed or empty-finding runs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'critique-repair-cli-'))
  try {
    const store = new FileCritiqueCodeOutcomeStore(root)
    const missing = await runLocalCritiqueCodeRepair({
      review_run_id: 'review_missing_repair',
      store,
    })
    assert.equal(missing.kind, 'not_found')
    const outcome = noChangeOutcome()
    await store.save(outcome)
    const notReviewed = await runLocalCritiqueCodeRepair({
      review_run_id: outcome.route.review_run_id,
      store,
    })
    assert.equal(notReviewed.kind, 'not_reviewed')
    assert.equal(repairableCritiqueFindings(outcome).length, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('local repair stays kernel_required without a Pi driver after a matching capsule', async () => {
  const source = await mkdtemp(join(tmpdir(), 'critique-repair-kernel-'))
  try {
    git(source, 'init', '-q')
    git(source, 'config', 'user.email', 'test@critique.sh')
    git(source, 'config', 'user.name', 'Critique Test')
    await writeFile(join(source, 'value.ts'), 'export const n = 0\n')
    git(source, 'add', 'value.ts')
    git(source, 'commit', '-qm', 'base')
    const repositoryRoot = await realpath(source)
    const capsule = await buildWorkingTreeCapsule({ repositoryRoot })
    const finding = {
      hypothesis_id: `hyp_${'a'.repeat(24)}`,
      decision_id: `adj_${'b'.repeat(24)}`,
      proof_state: 'SUPPORTED' as const,
      severity: 'medium' as const,
      defect_class: 'correctness' as const,
      claim: 'timeout is ignored',
      mechanism: 'deadline is not checked',
      expected_bad_behavior: 'request hangs',
      affected_code: [{ path: 'value.ts' }],
      evidence_ids: ['ev_support'],
      threat_model_refs: [],
    }
    const result = await runLocalCritiqueCodeRepair({
      cwd: repositoryRoot,
      review_run_id: 'review_kernel_repair',
      env: { CRITIQUE_CODE_PI_DRIVER: 'off' },
      store: {
        async load() {
          return {
            status: 'reviewed',
            route: {
              review_run_id: 'review_kernel_repair',
              capsule_digest: capsule.digest,
              selected_depth: 'quick',
            },
            report: {
              findings: [finding],
              conclusion: 'findings_promoted',
              depth: 'quick',
            },
          } as never
        },
      },
    })
    assert.equal(result.kind, 'kernel_required')
  } finally {
    await rm(source, { recursive: true, force: true })
  }
})

test('local repair applies only a verified portfolio winner onto the author tree', async () => {
  const source = await mkdtemp(join(tmpdir(), 'critique-repair-apply-'))
  try {
    git(source, 'init', '-q')
    git(source, 'config', 'user.email', 'test@critique.sh')
    git(source, 'config', 'user.name', 'Critique Test')
    await writeFile(join(source, 'value.ts'), 'export const n = 0\n')
    git(source, 'add', 'value.ts')
    git(source, 'commit', '-qm', 'base')
    const repositoryRoot = await realpath(source)
    const capsule = await buildWorkingTreeCapsule({ repositoryRoot })
    await writeFile(join(source, 'value.ts'), 'export const n = 1\n')
    const patch = execFileSync('git', ['diff', '--binary', '--no-ext-diff', 'HEAD', '--'], {
      cwd: source, encoding: 'utf8',
    })
    await writeFile(join(source, 'value.ts'), 'export const n = 0\n')
    const run = testVerifiedRepairPortfolioRun({ patch, path: 'value.ts', repair_run_id: 'repair_apply_winner' })
    const finding = {
      hypothesis_id: `hyp_${'a'.repeat(24)}`,
      decision_id: `adj_${'b'.repeat(24)}`,
      proof_state: 'SUPPORTED' as const,
      severity: 'medium' as const,
      defect_class: 'correctness' as const,
      claim: 'zero is sticky',
      mechanism: 'constant is wrong',
      expected_bad_behavior: 'callers see zero',
      affected_code: [{ path: 'value.ts' }],
      evidence_ids: ['ev_support'],
      threat_model_refs: [],
    }
    const pool = new GitWorktreePoolProvider({ poolRoot: join(source, '.pool') })
    const result = await runLocalCritiqueCodeRepair({
      cwd: repositoryRoot,
      review_run_id: 'review_apply_winner',
      store_root: join(source, '.store'),
      workspaces: pool,
      apply_winner: true,
      store: {
        async load() {
          return {
            status: 'reviewed',
            route: {
              review_run_id: 'review_apply_winner',
              capsule_digest: capsule.digest,
              selected_depth: 'quick',
            },
            report: {
              findings: [finding],
              conclusion: 'findings_promoted',
              depth: 'quick',
            },
          } as never
        },
      },
      portfolio: { async run() { return [run] } },
    })
    assert.equal(result.kind, 'portfolio')
    if (result.kind !== 'portfolio') return
    assert.equal(result.applied?.length, 1)
    assert.equal(await readFile(join(repositoryRoot, 'value.ts'), 'utf8'), 'export const n = 1\n')
    await pool.dispose()
  } finally {
    await rm(source, { recursive: true, force: true })
  }
})
