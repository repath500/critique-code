import assert from 'node:assert/strict'
import test from 'node:test'

import {
  capabilityManifestSchema,
  finishCommandSchema,
  type CapabilityManifest,
  type CheckRequest,
  type ToolObservation,
} from '@critique/protocol'

import type { ChangeCapsule } from '../change-capsule/index.ts'
import {
  CritiqueCodePreflightController,
  verifyCritiqueCodePreflight,
} from './critique-code-preflight.ts'
import type { CheckRequestController, CheckRequestOutcome } from './pi-check-tool.ts'
import { CritiqueCodeReviewRouter } from './review-spend-router.ts'

const digest = (character: string): `sha256:${string}` => `sha256:${character.repeat(64)}`
const stateDigest = digest('a')
const command = finishCommandSchema.parse({ intent: 'Preserve behavior.', repair: 'none', review_focus: ['general'], model: 'auto' })

function capsule(paths: string[], patch = '+ change'): ChangeCapsule {
  return {
    schema_version: 'change-capsule.v1', repository: { root_name: 'repo', remote: null, branch: 'main' },
    base_ref: 'HEAD', base_sha: '0'.repeat(40), candidate_sha: '1'.repeat(40), patch,
    changed_paths: paths, untracked_files: [], exclusions: [], redaction_count: 0,
    workspace_archive: null, digest: stateDigest,
  }
}

function manifest(available: CapabilityManifest['available_capabilities']): CapabilityManifest {
  return capabilityManifestSchema.parse({
    schema_version: 'critique.capability-manifest.v1', repository_state: {
      tree_digest: stateDigest, base_sha: '0'.repeat(40), candidate_sha: '1'.repeat(40),
      relevant_file_digests: {}, env_digest: digest('e'), observed_at: '2026-08-13T10:00:00.000Z',
    }, manifest_digest: digest('d'), projects: [{
      project_id: 'root', root: '.', languages: ['typescript'], package_manager: 'pnpm', configured_capabilities: available,
    }], available_capabilities: available, unavailable_capabilities: [], discovered_at: '2026-08-13T10:00:00.000Z',
  })
}

function observation(request: CheckRequest, kind: ToolObservation['kind'], severity: ToolObservation['severity']): ToolObservation {
  const checkId = `chk_${request.request_id.slice(-18)}`
  return {
    schema_version: 'critique.tool-observation.v1', observation_id: `obs_${request.request_id.slice(-18)}`,
    check_id: checkId, kind, severity, message: `${kind} finding`, path: request.target.paths[0],
    fingerprint: digest(kind === 'secret' ? '1' : '2'), metadata: {},
  }
}

class FakeChecks implements CheckRequestController {
  readonly requests: CheckRequest[] = []
  readonly material: ReadonlySet<CheckRequest['capability']>

  constructor(material: readonly CheckRequest['capability'][] = []) { this.material = new Set(material) }

  async execute(request: CheckRequest): Promise<CheckRequestOutcome> {
    this.requests.push(structuredClone(request))
    const isMaterial = this.material.has(request.capability)
    const checkId = `chk_${request.request_id.slice(-18)}`
    const kind = request.capability === 'scan.secrets' ? 'secret' as const : 'diagnostic' as const
    const observations = isMaterial ? [{ ...observation(request, kind, request.capability === 'scan.secrets' ? 'critical' : 'error'), check_id: checkId }] : []
    return {
      result: {
        schema_version: 'critique.check-result.v1', check_id: checkId, status: 'completed', exit_code: isMaterial ? 1 : 0,
        duration_ms: 5, stdout_digest: digest('3'), stderr_digest: digest('4'), output_summary: '',
        state: {
          tree_digest: stateDigest, base_sha: '0'.repeat(40), candidate_sha: '1'.repeat(40),
          relevant_file_digests: {}, env_digest: digest('e'), observed_at: '2026-08-13T10:00:00.000Z',
        },
        attestation: {
          isolation: 'sandbox', workspace_state_digest: stateDigest, tool_binary_digest: digest('5'), dependency_digests: {},
          network: 'enforced', writes: 'enforced', resources: {
            wall_timeout: 'enforced', cpu_time: 'enforced', memory: 'enforced', process_count: 'enforced',
            open_files: 'enforced', output_bytes: 'enforced', artifact_bytes: 'enforced',
          },
        }, artifacts: [],
      },
      proof_semantics: request.capability === 'test.project' ? 'repository_test' : 'diagnostic_findings',
      observations,
      assessment: { binding: 'valid', evidence_eligible: true, maximum_strength: 'E1_STATIC_OBSERVATION', limitations: [] },
    }
  }
}

test('no-change preflight deterministically completes without invoking Check Runtime', async () => {
  const checks = new FakeChecks()
  const cap = capsule([], '')
  const capabilities = manifest(['scan.secrets'])
  const route = new CritiqueCodeReviewRouter().route({
    review_run_id: 'review_empty_preflight', repository_state_digest: stateDigest, command, capsule: cap,
    requested_depth: 'paranoid', capability_manifest: capabilities,
  })
  const preflight = await new CritiqueCodePreflightController({ checks }).run({ route, capsule: cap, capability_manifest: capabilities })
  assert.equal(preflight.status, 'deterministic_complete')
  assert.equal(preflight.model_spend_allowed, false)
  assert.deepEqual(preflight.checks, [])
  assert.deepEqual(checks.requests, [])
  assert.deepEqual(verifyCritiqueCodePreflight(preflight), preflight)
})

test('unavailable secret scanning blocks model spend before any advisory check', async () => {
  const checks = new FakeChecks()
  const cap = capsule(['src/value.ts'])
  const capabilities = manifest(['typecheck.native', 'lint.native', 'test.project'])
  const route = new CritiqueCodeReviewRouter().route({
    review_run_id: 'review_no_secret', repository_state_digest: stateDigest, command, capsule: cap,
    capability_manifest: capabilities,
  })
  const preflight = await new CritiqueCodePreflightController({ checks }).run({ route, capsule: cap, capability_manifest: capabilities })
  assert.equal(preflight.status, 'blocked')
  assert.equal(preflight.model_spend_allowed, false)
  assert.deepEqual(checks.requests, [])
  assert.ok(preflight.checks.every((item) => item.disposition === 'unavailable'))
  assert.match(preflight.blocking_reasons.join(' '), /scan.secrets|not available/i)
})

test('a material secret blocks downstream deterministic and model spend', async () => {
  const checks = new FakeChecks(['scan.secrets'])
  const cap = capsule(['src/value.ts'])
  const capabilities = manifest(['scan.secrets', 'typecheck.native', 'lint.native', 'test.project'])
  const route = new CritiqueCodeReviewRouter().route({
    review_run_id: 'review_secret', repository_state_digest: stateDigest, command, capsule: cap,
    capability_manifest: capabilities,
  })
  const preflight = await new CritiqueCodePreflightController({ checks }).run({ route, capsule: cap, capability_manifest: capabilities })
  assert.equal(preflight.status, 'blocked')
  assert.deepEqual(checks.requests.map((item) => item.capability), ['scan.secrets'])
  assert.equal(preflight.checks.find((item) => item.capability === 'scan.secrets')?.disposition, 'material_observation')
  assert.ok(preflight.checks.filter((item) => item.capability !== 'scan.secrets').every((item) => !item.attempted))
})

test('advisory diagnostics remain material while unavailable advisory checks yield resumable partial preflight', async () => {
  const checks = new FakeChecks(['lint.native'])
  const cap = capsule(['src/value.ts'])
  const capabilities = manifest(['scan.secrets', 'typecheck.native', 'lint.native'])
  const route = new CritiqueCodeReviewRouter().route({
    review_run_id: 'review_partial_preflight', repository_state_digest: stateDigest, command, capsule: cap,
    capability_manifest: capabilities,
  })
  const preflight = await new CritiqueCodePreflightController({ checks }).run({ route, capsule: cap, capability_manifest: capabilities })
  assert.equal(preflight.status, 'partial')
  assert.equal(preflight.model_spend_allowed, true)
  assert.equal(preflight.checks.find((item) => item.capability === 'lint.native')?.disposition, 'material_observation')
  assert.equal(preflight.checks.find((item) => item.capability === 'test.project')?.disposition, 'unavailable')
  assert.deepEqual(checks.requests.map((item) => item.capability), ['scan.secrets', 'typecheck.native', 'lint.native'])
})

test('preflight can gate on a completed secret scan that is not evidence-eligible', async () => {
  const checks = {
    requests: [] as CheckRequest[],
    async execute(request: CheckRequest): Promise<CheckRequestOutcome> {
      this.requests.push(request)
      const fake = new FakeChecks()
      const outcome = await fake.execute(request)
      return {
        ...outcome,
        assessment: { ...outcome.assessment, evidence_eligible: false, limitations: ['network unsupported'] },
      }
    },
  }
  const cap = capsule(['src/value.ts'])
  const capabilities = manifest(['scan.secrets', 'typecheck.native'])
  const route = new CritiqueCodeReviewRouter().route({
    review_run_id: 'review_gate_only', repository_state_digest: stateDigest, command, capsule: cap,
    capability_manifest: capabilities,
  })
  const preflight = await new CritiqueCodePreflightController({ checks }).run({ route, capsule: cap, capability_manifest: capabilities })
  assert.equal(preflight.model_spend_allowed, true)
  assert.equal(preflight.checks.find((item) => item.capability === 'scan.secrets')?.disposition, 'clean')
  assert.match(preflight.checks.find((item) => item.capability === 'scan.secrets')?.limitations.join(' ') ?? '', /not evidence-eligible/)
})

class HeldAdvisoryChecks extends FakeChecks {
  readonly started: CheckRequest['capability'][] = []
  readonly finished: CheckRequest['capability'][] = []
  #release!: () => void
  readonly #held = new Promise<void>((resolve) => { this.#release = resolve })

  release(): void { this.#release() }

  override async execute(request: CheckRequest): Promise<CheckRequestOutcome> {
    this.started.push(request.capability)
    if (request.capability !== 'scan.secrets') await this.#held
    const outcome = await super.execute(request)
    this.finished.push(request.capability)
    return outcome
  }
}

function splitFixture(reviewRunId: string, material: readonly CheckRequest['capability'][] = []) {
  const checks = new HeldAdvisoryChecks(material)
  const cap = capsule(['src/value.ts'])
  const capabilities = manifest(['scan.secrets', 'typecheck.native', 'lint.native'])
  const route = new CritiqueCodeReviewRouter().route({
    review_run_id: reviewRunId, repository_state_digest: stateDigest, command, capsule: cap,
    capability_manifest: capabilities,
  })
  return { checks, input: { route, capsule: cap, capability_manifest: capabilities } }
}

test('runSplit resolves a gate-only Preflight before advisory checks finish, then merges them', async () => {
  const { checks, input } = splitFixture('review_split_gate')
  const controller = new CritiqueCodePreflightController({ checks, now: () => new Date('2026-08-13T10:00:00.000Z') })
  const split = await controller.runSplit(input)
  const gate = split.gatePreflight
  assert.equal(gate.phase, 'gate_only')
  assert.equal(gate.model_spend_allowed, true)
  assert.equal(gate.checks.find((item) => item.capability === 'scan.secrets')?.disposition, 'clean')
  assert.deepEqual(checks.finished, ['scan.secrets'], 'advisory checks are still running when the gate resolves')
  const pending = gate.checks.filter((item) => item.capability !== 'scan.secrets')
  assert.ok(pending.length > 0)
  assert.ok(pending.every((item) => !item.attempted && /still running/.test(item.limitations.join(' '))))
  assert.deepEqual(verifyCritiqueCodePreflight(gate), gate)

  checks.release()
  const complete = await split.advisoryComplete
  assert.equal(complete.phase, 'complete')
  assert.equal(complete.model_spend_allowed, true)
  assert.equal(complete.checks.find((item) => item.capability === 'typecheck.native')?.disposition, 'clean')
  assert.equal(complete.checks.find((item) => item.capability === 'lint.native')?.disposition, 'clean')
  assert.deepEqual(verifyCritiqueCodePreflight(complete), complete)

  const sequential = splitFixture('review_split_gate')
  sequential.checks.release()
  const legacy = await new CritiqueCodePreflightController({
    checks: sequential.checks, now: () => new Date('2026-08-13T10:00:00.000Z'),
  }).run(sequential.input)
  assert.equal(legacy.phase, undefined, 'run() keeps its unphased record')
  assert.deepEqual(complete.checks, legacy.checks, 'the merged record carries exactly the checks run() would produce')
  assert.equal(complete.status, legacy.status)
})

test('runSplit gate failure blocks model spend and never launches advisory checks', async () => {
  const { checks, input } = splitFixture('review_split_blocked', ['scan.secrets'])
  const split = await new CritiqueCodePreflightController({ checks }).runSplit(input)
  assert.equal(split.gatePreflight.status, 'blocked')
  assert.equal(split.gatePreflight.phase, 'complete')
  assert.equal(split.gatePreflight.model_spend_allowed, false)
  assert.equal(await split.advisoryComplete, split.gatePreflight)
  assert.deepEqual(checks.started, ['scan.secrets'])
  assert.ok(split.gatePreflight.checks.filter((item) => item.capability !== 'scan.secrets')
    .every((item) => !item.attempted && /blocked downstream/.test(item.limitations.join(' '))))
  assert.deepEqual(verifyCritiqueCodePreflight(split.gatePreflight), split.gatePreflight)
})

test('runSplit completes a no-change route deterministically in one phase', async () => {
  const checks = new FakeChecks()
  const cap = capsule([], '')
  const capabilities = manifest(['scan.secrets'])
  const route = new CritiqueCodeReviewRouter().route({
    review_run_id: 'review_split_empty', repository_state_digest: stateDigest, command, capsule: cap,
    capability_manifest: capabilities,
  })
  const split = await new CritiqueCodePreflightController({ checks }).runSplit({ route, capsule: cap, capability_manifest: capabilities })
  assert.equal(split.gatePreflight.status, 'deterministic_complete')
  assert.equal(split.gatePreflight.phase, 'complete')
  assert.equal(await split.advisoryComplete, split.gatePreflight)
  assert.deepEqual(checks.requests, [])
})
