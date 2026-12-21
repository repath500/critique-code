import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'

import type {
  Finding,
  RepairCandidateRecord,
  RepairModelOption,
  RepairPortfolioPlan,
  RepairPortfolioRun,
  RepairVerificationKind,
  SpecialistModelIdentity,
  StateRef,
} from '@critique/protocol'

import type { ChangeCapsule } from '../change-capsule/index.ts'
import {
  PiRepairPortfolioController,
  selectRepairPortfolio,
  type RepairVerificationRunner,
} from './pi-repair-portfolio.ts'
import type { PiSpecialistSessions } from './pi-specialist-panel.ts'
import { PiRepairWriteScopeRegistry } from './pi-repair-tool.ts'
import type { WorkspaceAllocation, WorkspaceLease, WorkspaceProvider } from './runtime-providers.ts'
import { GitWorktreePoolProvider } from './worktree-pool.ts'

const exec = promisify(execFile)
const stateDigest = `sha256:${'a'.repeat(64)}` as const

const finding: Finding = {
  id: 'f_bug', fingerprint: `sha256:${'b'.repeat(64)}`,
  claim: 'zero is rejected', impact: 'valid requests fail',
  affected_code: [{ file: 'value.ts', start_line: 1, end_line: 1 }],
  rank: 'proven', independent_sources: 1, lifecycle: 'PROVEN',
  evidence_ids: ['ev_repro'], confidence: 0.9, dependencies: [],
  reproduction: {
    reproduction_id: 'repro_bug', evidence_id: 'ev_repro', command: 'focused-test',
    exit_code: 1, output_digest: `sha256:${'c'.repeat(64)}`,
  },
}

const state: StateRef = {
  tree_digest: stateDigest, base_sha: '0'.repeat(40), candidate_sha: '1'.repeat(40),
  relevant_file_digests: {}, env_digest: null, observed_at: '2026-08-13T10:00:00.000Z',
}

const model = (provider: string, family: string, modelId = family): SpecialistModelIdentity => ({
  provider, family, model_id: modelId,
})
const option = (provider: string, family: string, cost_tier: RepairModelOption['cost_tier']): RepairModelOption => ({
  model: model(provider, family), cost_tier,
})

class TrackingWorkspaces implements WorkspaceProvider {
  readonly kind = 'worktree_pool' as const
  readonly roots = new Map<string, string>()
  allocations = 0

  private readonly delegate: GitWorktreePoolProvider

  constructor(delegate: GitWorktreePoolProvider) { this.delegate = delegate }

  async allocate(input: WorkspaceAllocation): Promise<WorkspaceLease> {
    this.allocations += 1
    const lease = await this.delegate.allocate(input)
    this.roots.set(lease.id, lease.root)
    return {
      ...lease,
      release: async () => {
        this.roots.delete(lease.id)
        await lease.release()
      },
    }
  }

  health() { return this.delegate.health() }
  collectGarbage() { return this.delegate.collectGarbage() }
}

class FakeSessions implements PiSpecialistSessions {
  readonly prompts: Array<{ role: string; model: string; prompt: string }> = []
  readonly created = new Map<string, { role: string; model: string; workspaceId: string }>()
  closed: string[] = []

  private readonly workspaces: TrackingWorkspaces

  constructor(workspaces: TrackingWorkspaces) { this.workspaces = workspaces }

  async create(input: Parameters<PiSpecialistSessions['create']>[0]) {
    const id = `pi_${input.session_id.replace(/[^A-Za-z0-9_-]/g, '_')}`
    this.created.set(id, { role: input.role, model: input.model, workspaceId: input.workspace_id! })
    return { id, role: input.role, fresh: true as const, prompt_cache: 'disabled' as const, model: input.model, workspace_id: input.workspace_id }
  }

  async runStructured<T>(input: Parameters<PiSpecialistSessions['runStructured']>[0]): Promise<any> {
    const session = this.created.get(input.conversation_id)!
    this.prompts.push({ role: session.role, model: session.model, prompt: input.prompt })
    if (session.role === 'repairer') {
      const root = this.workspaces.roots.get(session.workspaceId)!
      const content = session.model === 'cheap' ? 'export const acceptsZero = true\n' : 'export function accepts(value: number) { return value >= 0 }\n'
      await writeFile(join(root, 'value.ts'), content)
      return {
        conversation: {}, output: { summary: `candidate ${session.model}`, limitations: [] },
        usage: { input_tokens: 10, output_tokens: 5, reasoning_tokens: 2 }, stop_reason: 'complete', events: [],
      }
    }
    return {
      conversation: {}, output: { falsification_attempts: ['Tried -1, 0, and positive boundary values.'], limitations: [] },
      usage: { input_tokens: 10, output_tokens: 5, reasoning_tokens: 2 }, stop_reason: 'complete', events: [],
    }
  }

  async close(id: string) { this.closed.push(id) }
}

class PassingVerification implements RepairVerificationRunner {
  async verify(input: Parameters<RepairVerificationRunner['verify']>[0]) {
    return {
      checks: input.required_checks.map((kind, index) => ({
        kind, status: 'passed' as const,
        request_id: `chkreq_${kind}_${index}`, runtime_check_id: `chk_${kind}_${index}`,
        proof_semantics: 'repository_test' as const,
        evidence_ids: [`ev_${kind}_${index}`], metric: 1,
      })),
    }
  }
}

async function repositoryFixture() {
  const root = await mkdtemp(join(tmpdir(), 'critique-repair-portfolio-'))
  const source = join(root, 'source')
  await mkdir(source)
  await exec('git', ['init', '--quiet', source])
  await writeFile(join(source, 'value.ts'), 'export const acceptsZero = false\n')
  await exec('git', ['-C', source, 'add', 'value.ts'])
  await exec('git', ['-C', source, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '-m', 'base'])
  const { stdout } = await exec('git', ['-C', source, 'rev-parse', 'HEAD'])
  const sha = stdout.trim()
  const capsule: ChangeCapsule = {
    schema_version: 'change-capsule.v1', repository: { root_name: 'source', remote: null, branch: 'main' },
    base_ref: 'HEAD', base_sha: sha, candidate_sha: sha,
    patch: '', changed_paths: [], untracked_files: [], exclusions: [], redaction_count: 0, digest: stateDigest,
  }
  const actualState: StateRef = { ...state, base_sha: sha, candidate_sha: sha }
  return { root, source, capsule, state: actualState }
}

test('portfolio planning routes high-risk repair through distinct parallel families', () => {
  const dummy = {} as PiRepairPortfolioController
  const controller = new PiRepairPortfolioController({
    sessions: {} as PiSpecialistSessions,
    workspaces: {} as WorkspaceProvider,
    verification: {} as RepairVerificationRunner,
    repair_writes: new PiRepairWriteScopeRegistry(),
    now: () => new Date('2026-08-13T10:00:00.000Z'),
  })
  void dummy
  const plan = controller.plan({
    repair_run_id: 'repair_risk', finding, base_state: state, severity: 'high', defect_class: 'security', depth: 'paranoid',
    allowed_paths: ['value.ts'], preservation_constraints: ['Keep public return type.'],
    models: [option('a', 'cheap', 'economical'), option('b', 'strong', 'premium'), option('c', 'other', 'standard')],
  })
  assert.equal(plan.route, 'diverse_parallel')
  assert.equal(plan.assignments.length, 3)
  assert.deepEqual(plan.assignments.map((item) => item.wave), [1, 1, 1])
  assert.equal(plan.diversity.families, 3)
  assert.equal(plan.required_verification.includes('original_reproduction'), true)
  assert.deepEqual(plan.finding.reproduction, finding.reproduction)
  assert.deepEqual(plan.original_reproduction, {
    reproduction_id: finding.reproduction!.reproduction_id,
    evidence_id: finding.reproduction!.evidence_id,
    baseline_state_digest: state.tree_digest,
    baseline_exit_code: finding.reproduction!.exit_code,
    baseline_output_digest: finding.reproduction!.output_digest,
    recipe_identity_digest: plan.original_reproduction?.recipe_identity_digest,
  })
  assert.match(plan.original_reproduction!.recipe_identity_digest, /^sha256:[a-f0-9]{64}$/)
  assert.ok(plan.required_verification.includes('exploit_reproduction'))
  assert.ok(plan.required_verification.includes('mutation'))
})

test('repair without a replay-safe reproduction verifies with the remaining checks', async () => {
  const fixture = await repositoryFixture()
  try {
    const workspaces = new TrackingWorkspaces(new GitWorktreePoolProvider({ poolRoot: join(fixture.root, 'pool') }))
    const sessions = new FakeSessions(workspaces)
    const verification: RepairVerificationRunner = {
      async verify(input) {
        return {
          checks: input.required_checks
            .filter((kind) => kind !== 'original_reproduction')
            .map((kind, index) => ({
              kind,
              status: 'passed' as const,
              request_id: `chkreq_no_repro_${index}`,
              runtime_check_id: `chk_no_repro_${index}`,
              proof_semantics: 'repository_test' as const,
              evidence_ids: [`ev_no_repro_${index}`],
            })),
        }
      },
    }
    const controller = new PiRepairPortfolioController({
      sessions, workspaces, verification, repair_writes: new PiRepairWriteScopeRegistry(),
      now: () => new Date('2026-08-13T10:00:00.000Z'),
    })
    const findingWithoutReproduction = {
      ...finding,
      rank: 'verified' as const,
      lifecycle: 'VERIFIED' as const,
      evidence_ids: ['ev_support'],
      reproduction: undefined,
    }
    const plan = controller.plan({
      repair_run_id: 'repair_no_reproduction', finding: findingWithoutReproduction, base_state: fixture.state,
      severity: 'medium', defect_class: 'correctness', depth: 'quick', allowed_paths: ['value.ts'],
      models: [option('a', 'cheap', 'economical')],
    })
    assert.equal(plan.required_verification.includes('original_reproduction'), false)
    const run = await controller.run({
      plan, source_repository: fixture.source, capsule: fixture.capsule,
      verifier_models: [model('b', 'verifier')], timeout_ms: 10_000,
    })
    assert.equal(run.verifications[0]?.status, 'verified')
    assert.equal(run.selection.outcome, 'selected_verified')
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('Pi repair portfolio captures controller patches, verifies blindly, and selects the smallest verified candidate', async () => {
  const fixture = await repositoryFixture()
  try {
    const workspaces = new TrackingWorkspaces(new GitWorktreePoolProvider({ poolRoot: join(fixture.root, 'pool') }))
    const sessions = new FakeSessions(workspaces)
    let persisted: RepairPortfolioRun | undefined
    const controller = new PiRepairPortfolioController({
      sessions, workspaces, verification: new PassingVerification(), repair_writes: new PiRepairWriteScopeRegistry(),
      store: { async save(run) { persisted = structuredClone(run) } },
      now: () => new Date('2026-08-13T10:00:00.000Z'),
    })
    const plan = controller.plan({
      repair_run_id: 'repair_end_to_end', finding, base_state: fixture.state, severity: 'high', defect_class: 'correctness', depth: 'standard',
      allowed_paths: ['value.ts'], models: [option('a', 'cheap', 'economical'), option('b', 'strong', 'premium')],
    })
    const run = await controller.run({
      plan, source_repository: fixture.source, capsule: fixture.capsule,
      verifier_models: [model('c', 'verifier')], timeout_ms: 10_000,
    })
    assert.equal(run.candidates.filter((item) => item.status === 'completed').length, 2)
    assert.equal(run.verifications.length, 2)
    assert.ok(run.verifications.every((item) => item.status === 'verified'))
    assert.ok(run.verifications.every((item) => item.repair_model_relation === 'different_family'))
    assert.equal(run.selection.outcome, 'selected_verified')
    const selected = run.candidates.find((item) => item.assignment.candidate_id === run.selection.selected_candidate_id)!
    assert.equal(selected.assignment.model.model_id, 'cheap')
    assert.deepEqual(Object.keys(selected.changed_file_digests!), ['value.ts'])
    assert.match(selected.patch!, /acceptsZero = true/)
    assert.deepEqual(persisted, run)
    assert.ok(sessions.prompts.filter((item) => item.role === 'verifier').every((item) => !item.prompt.includes('candidate cheap')))
    assert.equal(await readFile(join(fixture.source, 'value.ts'), 'utf8'), 'export const acceptsZero = false\n')
    assert.equal(workspaces.roots.size, 0)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('adaptive route escalates only after the economical candidate fails controller verification', async () => {
  const fixture = await repositoryFixture()
  try {
    const workspaces = new TrackingWorkspaces(new GitWorktreePoolProvider({ poolRoot: join(fixture.root, 'pool') }))
    const sessions = new FakeSessions(workspaces)
    let call = 0
    const verification: RepairVerificationRunner = {
      async verify(input) {
        call += 1
        return {
          checks: input.required_checks.map((kind, index) => ({
            kind,
            status: call === 1 && kind === 'original_reproduction' ? 'failed' as const : 'passed' as const,
            request_id: `chkreq_${call}_${kind}_${index}`, runtime_check_id: `chk_${call}_${kind}_${index}`,
            proof_semantics: 'repository_test' as const,
            evidence_ids: [`ev_${call}_${kind}_${index}`],
          })),
        }
      },
    }
    const controller = new PiRepairPortfolioController({ sessions, workspaces, verification, repair_writes: new PiRepairWriteScopeRegistry() })
    const plan = controller.plan({
      repair_run_id: 'repair_escalate', finding, base_state: fixture.state, severity: 'medium', defect_class: 'correctness', depth: 'standard',
      allowed_paths: ['value.ts'],
      models: [option('a', 'cheap', 'economical'), option('b', 'strong', 'premium')],
    })
    assert.equal(plan.route, 'fast_then_escalate')
    assert.deepEqual(plan.assignments.map((item) => item.wave), [1, 2])
    const run = await controller.run({
      plan, source_repository: fixture.source, capsule: fixture.capsule,
      verifier_models: [model('c', 'verifier')], timeout_ms: 10_000,
    })
    assert.equal(call, 2)
    assert.deepEqual(run.verifications.map((item) => item.status), ['rejected', 'verified'])
    assert.equal(run.selection.outcome, 'selected_verified')
    assert.equal(run.candidates.find((item) => item.assignment.candidate_id === run.selection.selected_candidate_id)?.assignment.wave, 2)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('selector never promotes partial same-family verification and emits an exact resumable gap', () => {
  const controller = new PiRepairPortfolioController({
    sessions: {} as PiSpecialistSessions, workspaces: {} as WorkspaceProvider, verification: {} as RepairVerificationRunner,
    repair_writes: new PiRepairWriteScopeRegistry(),
    now: () => new Date('2026-08-13T10:00:00.000Z'),
  })
  const plan = controller.plan({
    repair_run_id: 'repair_partial', finding, base_state: state, severity: 'medium', defect_class: 'correctness', depth: 'quick',
    allowed_paths: ['value.ts'], models: [option('a', 'cheap', 'economical')],
  })
  const candidate = {
    schema_version: 'critique.repair-candidate.v1' as const, assignment: plan.assignments[0]!, status: 'completed' as const,
    workspace_id: 'wsp_1', conversation_id: 'pi_repair', summary: 'patch', patch: 'diff',
    patch_digest: `sha256:${'d'.repeat(64)}` as const, patch_state_digest: `sha256:${'e'.repeat(64)}` as const,
    changed_paths: ['value.ts'], changed_file_digests: { 'value.ts': `sha256:${'f'.repeat(64)}` as const }, limitations: [],
    usage: { input_tokens: 1, output_tokens: 1, reasoning_tokens: 1 },
    started_at: '2026-08-13T10:00:00.000Z', completed_at: '2026-08-13T10:00:00.000Z',
  } satisfies RepairCandidateRecord
  const checks = plan.required_verification.map((kind, index) => ({
    check_id: `repchk_${String(index).padStart(24, '0')}`, kind,
    status: kind === 'mutation' ? 'unavailable' as const : 'passed' as const,
    repository_state_digest: candidate.patch_state_digest, controller_owned: true as const,
    evidence_ids: kind === 'mutation' ? [] : [`ev_${index}`],
    ...(kind === 'mutation' ? {} : {
      request_id: `chkreq_${index}`, runtime_check_id: `chk_${index}`, proof_semantics: 'repository_test' as const,
    }),
    ...(kind === 'mutation' ? { limitation: 'Mutation tool unavailable.' } : {}),
  }))
  const verification = {
    schema_version: 'critique.repair-candidate-verification.v1' as const,
    verification_id: `repver_${'1'.repeat(24)}`, candidate_id: candidate.assignment.candidate_id,
    patch_digest: candidate.patch_digest, patch_state_digest: candidate.patch_state_digest, status: 'partial' as const,
    verifier_session_id: 'pi_verify', verifier_model: model('a', 'cheap'), repair_model_relation: 'same_family' as const,
    fresh_context: true as const, context_policy: 'blind_patch_and_finding_only' as const,
    required_checks: plan.required_verification, checks, falsification_attempts: ['boundary'], limitations: [],
    completed_at: '2026-08-13T10:00:00.000Z',
  }
  const selection = selectRepairPortfolio({ plan: plan as RepairPortfolioPlan, candidates: [candidate], verifications: [verification], now: () => new Date('2026-08-13T10:00:00.000Z') })
  assert.equal(selection.outcome, 'partial_resumable')
  assert.equal(selection.selected_candidate_id, null)
  assert.ok(selection.resumption_requirements.some((item) => /different/.test(item)))
})
