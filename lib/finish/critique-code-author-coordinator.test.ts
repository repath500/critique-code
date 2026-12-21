import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { checkRequestSchema, claimSchema, evidenceSchema, type AuthorRequirement } from '@critique/protocol'
import { buildWorkingTreeCapsule } from '../change-capsule/index.ts'
import { bindRequirementProof } from './author-engine/proof-binder.ts'
import { CritiqueCodeAuthorCoordinator } from './critique-code-author-coordinator.ts'
import { EvidenceRegistry } from './evidence-registry.ts'
import { testVerifiedRepairPortfolioRun } from './critique-code.test-support.ts'

const digest = (character: string): `sha256:${string}` => `sha256:${character.repeat(64)}`

function boundAssessment(requirement: AuthorRequirement, options: {
  request_id: string
  check_id: string
  workspace_digest: `sha256:${string}`
  path?: string
}) {
  const path = options.path ?? 'value.ts'
  const request = checkRequestSchema.parse({
    schema_version: 'critique.check-request.v1',
    request_id: options.request_id,
    capability: 'test.focused',
    operation: 'run',
    target: {
      paths: [path],
      test_ids: [`${path.replace(/\.[^.]+$/, '')}.test.ts`],
      contract_ids: [requirement.id],
    },
    purpose: `Prove ${requirement.description}`,
    expected_observation: `The ${requirement.description} test passes.`,
  })
  return bindRequirementProof({
    requirement,
    request,
    response: {
      request_id: request.request_id,
      check_id: options.check_id,
      status: 'completed',
      exit_code: 0,
      evidence_eligible: true,
      maximum_strength: 'E3_BEHAVIORAL_REPRODUCTION',
      proof_semantics: 'repository_test',
      binding: 'valid',
      workspace_digest: options.workspace_digest,
      observations: [{
        schema_version: 'critique.tool-observation.v1',
        observation_id: `obs_${options.check_id.slice(4)}`,
        check_id: options.check_id,
        kind: 'test_result',
        severity: 'info',
        message: `${requirement.description} test passed`,
        path,
        fingerprint: digest('e'),
        metadata: { test_id: `${path.replace(/\.[^.]+$/, '')}.test.ts` },
      }],
      limitations: [],
    },
    workspace_digest: options.workspace_digest,
    binding_basis: 'controller_semantic_match',
  }).record
}

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

async function authorRepo(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix))
  git(root, 'init', '-q')
  git(root, 'config', 'user.email', 'test@critique.sh')
  git(root, 'config', 'user.name', 'Critique Test')
  await writeFile(join(root, 'value.ts'), 'export const value = 0\n')
  git(root, 'add', 'value.ts')
  git(root, 'commit', '-qm', 'base')
  return root
}

test('author write budget trips the review gate and withholds the transcript from review', async (context) => {
  const root = await authorRepo('critique-author-gate-')
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const transcript = 'SECRET_AUTHOR_CHAT_DO_NOT_LEAK'
  const coordinator = new CritiqueCodeAuthorCoordinator({
    conversation_id: 'pi_author_loop',
    now: () => new Date('2026-08-15T04:10:00.000Z'),
    async review(input) {
      assert.equal(input.intent, 'Add a health endpoint.')
      assert.deepEqual(input.acceptance_criteria, ['Health returns ok.'])
      assert.deepEqual(input.constraints, ['Do not add a shell.'])
      assert.doesNotMatch(input.intent ?? '', /SECRET_AUTHOR_CHAT/)
      return {
        kind: 'kernel_required',
        route: { review_run_id: 'review_author_gate', reasons: [] } as never,
        preflight: { status: 'ready', model_spend_allowed: true } as never,
        limitation: 'kernel required',
      }
    },
  })
  coordinator.start({
    intent: 'Add a health endpoint.',
    acceptance_criteria: ['Health returns ok.'],
    constraints: ['Do not add a shell.'],
    write_budget: { max_writes: 1, max_creates: 1 },
  })
  const afterWrite = coordinator.recordWrite({ path: 'src/health.ts', operation: 'create' })
  assert.equal(afterWrite.review_required, true)
  assert.equal(afterWrite.status, 'review_pending')
  const handoff = coordinator.requestReview('write_budget')
  assert.equal(handoff.author_transcript_withheld, true)
  assert.equal(JSON.stringify(handoff).includes(transcript), false)
  const gated = await coordinator.runReview({ cwd: root, transcript, handoff })
  assert.equal(gated.result.kind, 'kernel_required')
  assert.equal(JSON.stringify(gated.handoff).includes(transcript), false)
})

test('author review rejects a handoff when the captured capsule digest is stale', async () => {
  const root = await mkdtemp(join(tmpdir(), 'critique-author-stale-'))
  try {
    git(root, 'init', '-q')
    git(root, 'config', 'user.email', 'test@critique.sh')
    git(root, 'config', 'user.name', 'Critique Test')
    await writeFile(join(root, 'value.ts'), 'export const value = 0\n')
    git(root, 'add', 'value.ts')
    git(root, 'commit', '-qm', 'base')

    const coordinator = new CritiqueCodeAuthorCoordinator({
      conversation_id: 'pi_author_stale',
      async review() {
        throw new Error('stale handoffs must not reach the review runner')
      },
    })
    coordinator.start({ intent: 'Fix the value.' })
    await writeFile(join(root, 'value.ts'), 'export const value = 1\n')
    coordinator.recordWrite({ path: 'value.ts', operation: 'replace' })
    const captured = await buildWorkingTreeCapsule({ repositoryRoot: root })
    const handoff = coordinator.requestReview('user_review', { capsule_digest: captured.digest })
    await writeFile(join(root, 'value.ts'), 'export const value = 2\n')

    await assert.rejects(
      () => coordinator.runReview({ cwd: root, transcript: '', handoff }),
      /captured capsule is stale/i,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('partial review reports block author completion until an explicit override exists', async () => {
  const root = await mkdtemp(join(tmpdir(), 'critique-author-partial-'))
  try {
    git(root, 'init', '-q')
    git(root, 'config', 'user.email', 'test@critique.sh')
    git(root, 'config', 'user.name', 'Critique Test')
    await writeFile(join(root, 'value.ts'), 'export const value = 0\n')
    git(root, 'add', 'value.ts')
    git(root, 'commit', '-qm', 'base')

    const outcome = {
      status: 'reviewed',
      route: { review_run_id: 'review_author_partial' },
      report: { status: 'partial', findings: [] },
    } as never
    const coordinator = new CritiqueCodeAuthorCoordinator({
      conversation_id: 'pi_author_partial',
      async review() { return { kind: 'outcome', outcome } },
    })
    coordinator.start({ intent: 'Ship the value.' })
    await writeFile(join(root, 'value.ts'), 'export const value = 1\n')
    coordinator.recordWrite({ path: 'value.ts', operation: 'replace' })
    const captured = await buildWorkingTreeCapsule({ repositoryRoot: root })
    const handoff = coordinator.requestReview('user_done', { capsule_digest: captured.digest })
    const reviewed = await coordinator.runReview({ cwd: root, transcript: '', handoff })
    assert.equal(reviewed.result.kind, 'outcome')
    assert.equal(coordinator.session().status, 'blocked')
    assert.throws(
      () => coordinator.decideDone({ outcome }),
      /complete review|partial/i,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('deterministic clean outcomes can finalize an author session without a report', async () => {
  const root = await authorRepo('critique-author-clean-')
  try {
    const coordinator = new CritiqueCodeAuthorCoordinator({
      conversation_id: 'pi_author_clean',
      async review() {
        return {
          kind: 'outcome',
          outcome: {
            status: 'deterministic_complete',
            route: { review_run_id: 'review_author_clean' },
          } as never,
        }
      },
    })
    coordinator.start({ intent: 'Confirm the clean task.' })
    const captured = await buildWorkingTreeCapsule({ repositoryRoot: root })
    const reviewed = await coordinator.runReview({
      cwd: root,
      transcript: '',
      handoff: coordinator.requestReview('user_review', { capsule_digest: captured.digest }),
    })
    assert.equal(reviewed.result.kind, 'outcome')
    const done = coordinator.decideDone({ outcome: reviewed.result.outcome })
    assert.equal(done.outcome, 'complete')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('verified repair cannot apply twice', async () => {
  const coordinator = new CritiqueCodeAuthorCoordinator({
    conversation_id: 'pi_author_done',
    now: () => new Date('2026-08-15T04:11:00.000Z'),
  })
  coordinator.start({ intent: 'Fix the parser.' })
  coordinator.recordWrite({ path: 'value.ts', operation: 'replace' })
  const run = testVerifiedRepairPortfolioRun({ repair_run_id: 'repair_author_done' })
  const first = await coordinator.applyVerifiedRepair({
    run,
    applied_paths: ['value.ts'],
    patch_digest: digest('d'),
  })
  assert.deepEqual(first.applied_paths, ['value.ts'])
  await assert.rejects(() => coordinator.applyVerifiedRepair({
    run,
    applied_paths: ['value.ts'],
    patch_digest: digest('d'),
  }), /already applied/)
})

test('unverified portfolio candidates cannot apply to the author workspace', async () => {
  const coordinator = new CritiqueCodeAuthorCoordinator({ conversation_id: 'pi_author_reject' })
  coordinator.start({ intent: 'Fix the parser.' })
  coordinator.recordWrite({ path: 'value.ts', operation: 'replace' })
  const run = testVerifiedRepairPortfolioRun()
  const unverified = {
    ...run,
    selection: {
      ...run.selection,
      outcome: 'rejected' as const,
      selected_candidate_id: null,
      rationale_code: 'all_candidates_rejected' as const,
    },
  }
  await assert.rejects(() => coordinator.applyVerifiedRepair({
    run: unverified,
    applied_paths: ['value.ts'],
    patch_digest: digest('d'),
  }), /verified winner/)
})

test('blocking promoted findings prevent done unless a user override is recorded', async (context) => {
  const root = await authorRepo('critique-author-block-')
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const finding = {
    hypothesis_id: `hyp_${'1'.repeat(24)}`,
    decision_id: `adj_${'2'.repeat(24)}`,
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
  const outcome = {
    schema_version: 'critique.code-review-outcome.v1',
    route: { review_run_id: 'review_author_block' },
    report: { findings: [finding] },
    status: 'reviewed',
  } as never
  const coordinator = new CritiqueCodeAuthorCoordinator({
    conversation_id: 'pi_author_block',
    now: () => new Date('2026-08-15T04:12:00.000Z'),
    async review() {
      return { kind: 'outcome', outcome }
    },
  })
  coordinator.start({ intent: 'Ship the parser.' })
  coordinator.recordWrite({ path: 'value.ts', operation: 'replace' })
  await coordinator.runReview({
    cwd: root,
    transcript: 'private author notes',
    handoff: coordinator.requestReview('user_done'),
  })
  const blocked = coordinator.decideDone({ outcome })
  assert.equal(blocked.outcome, 'blocked')
  assert.equal(blocked.none_promoted_is_not_correctness_proof, true)
  const complete = coordinator.decideDone({
    outcome,
    override: {
      schema_version: 'critique.author-override.v1',
      reason: 'Tracked in ISSUE-1; ship anyway.',
      blocking_finding_ids: [finding.hypothesis_id],
      recorded_at: '2026-08-15T04:13:00.000Z',
    },
  })
  assert.equal(complete.outcome, 'complete')
  assert.equal(complete.completion_basis, 'user_override')
})

test('medium promoted findings do not block done', async (context) => {
  const root = await authorRepo('critique-author-medium-')
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const finding = {
    hypothesis_id: `hyp_${'1'.repeat(24)}`,
    decision_id: `adj_${'2'.repeat(24)}`,
    proof_state: 'SUPPORTED' as const,
    severity: 'medium' as const,
    defect_class: 'documentation' as const,
    claim: 'comment is stale',
    mechanism: 'docs drift',
    expected_bad_behavior: 'readers are misled',
    affected_code: [{ path: 'readme.md' }],
    evidence_ids: ['ev_docs'],
    threat_model_refs: [],
  }
  const outcome = {
    schema_version: 'critique.code-review-outcome.v1',
    route: { review_run_id: 'review_author_medium' },
    report: { findings: [finding] },
    status: 'reviewed',
  } as never
  const coordinator = new CritiqueCodeAuthorCoordinator({
    conversation_id: 'pi_author_medium',
    async review() {
      return { kind: 'outcome', outcome }
    },
  })
  coordinator.start({ intent: 'Ship docs.' })
  coordinator.recordWrite({ path: 'readme.md', operation: 'replace' })
  await coordinator.runReview({
    cwd: root,
    transcript: 'private author notes',
    handoff: coordinator.requestReview('user_done'),
  })
  const complete = coordinator.decideDone({ outcome })
  assert.equal(complete.outcome, 'complete')
  assert.equal(complete.completion_basis, 'verified')
  assert.equal(complete.blocking_findings.length, 0)
})

test('author completion requires controller-passed validation for every compiled requirement', async (context) => {
  const root = await authorRepo('critique-author-requirements-')
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  const outcome = {
    schema_version: 'critique.code-review-outcome.v1',
    route: { review_run_id: 'review_author_requirements' },
    report: { status: 'complete', findings: [] },
    status: 'reviewed',
  } as never
  const coordinator = new CritiqueCodeAuthorCoordinator({
    conversation_id: 'pi_author_requirements',
    require_validation: true,
    async review() { return { kind: 'outcome', outcome } },
  })
  const session = coordinator.start({
    intent: 'Add quota enforcement.',
    acceptance_criteria: ['Reject requests beyond the quota.', 'Allow requests within the quota.'],
    workspace_digest: digest('a'),
  })
  assert.equal(session.requirements.length, 2)
  await writeFile(join(root, 'value.ts'), 'export const value = 1\n')
  coordinator.recordWrite({ path: 'value.ts', operation: 'replace' })
  await coordinator.runReview({
    cwd: root,
    transcript: '',
    handoff: coordinator.requestReview('user_done'),
  })
  assert.throws(
    () => coordinator.decideDone({ outcome }),
    /unverified requirement/i,
  )

  for (const [index, requirement] of session.requirements.entries()) {
    coordinator.recordValidation({
      requirement_ids: [requirement.id],
      assessment: boundAssessment(requirement, {
        request_id: `chkreq_quota_${index + 1}`,
        check_id: `chk_quota_${index + 1}`,
        workspace_digest: coordinator.session().current_workspace_digest!,
      }),
    })
  }
  assert.equal(coordinator.decideDone({ outcome, workspace_digest: coordinator.session().current_workspace_digest }).outcome, 'complete')
})

test('a write makes every previously verified requirement stale until it is revalidated', () => {
  const coordinator = new CritiqueCodeAuthorCoordinator({
    conversation_id: 'pi_author_stale_validation',
    require_validation: true,
  })
  const session = coordinator.start({ intent: 'Add a quota check.', workspace_digest: digest('a') })
  const requirementId = session.requirements[0]!.id
  coordinator.recordValidation({
    requirement_ids: [requirementId],
    assessment: boundAssessment(session.requirements[0]!, {
      request_id: 'chkreq_before_write',
      check_id: 'chk_before_write',
      workspace_digest: digest('a'),
      path: 'src/quota.ts',
    }),
  })
  assert.equal(coordinator.requirements()[0]!.status, 'verified')
  coordinator.recordWrite({ path: 'src/quota.ts', operation: 'replace' })
  const stale = coordinator.requirements()[0]!
  assert.equal(stale.status, 'stale')
  assert.equal(stale.validations[0]?.workspace_digest, digest('a'))
})

test('author-supplied validation objects cannot enter the controller proof ledger', () => {
  const coordinator = new CritiqueCodeAuthorCoordinator({
    conversation_id: 'pi_author_forged_validation',
    require_validation: true,
  })
  const session = coordinator.start({ intent: 'Add a quota check.', workspace_digest: digest('a') })
  const requirement = session.requirements[0]!
  assert.throws(() => coordinator.recordValidation({
    requirement_ids: [requirement.id],
    assessment: {
      ...boundAssessment(requirement, {
        request_id: 'chkreq_forged_source',
        check_id: 'chk_forged_source',
        workspace_digest: digest('a'),
      }),
      // A spread clone has the right JSON fields but intentionally loses the
      // live WeakSet brand minted by the controller binder.
    },
  }), /proof binder|author-supplied/i)
})

test('custom requirement records cannot smuggle a pre-verified status into a new task', () => {
  const source = new CritiqueCodeAuthorCoordinator({ conversation_id: 'pi_author_custom_requirement_source' })
  const requirement = source.start({ intent: 'Add a quota check.', workspace_digest: digest('a') }).requirements[0]!
  const forged = {
    ...requirement,
    status: 'verified' as const,
    validations: [boundAssessment(requirement, {
      request_id: 'chkreq_custom_forged',
      check_id: 'chk_custom_forged',
      workspace_digest: digest('a'),
    })],
    validation_check_ids: ['chk_custom_forged'],
  }
  const coordinator = new CritiqueCodeAuthorCoordinator({ conversation_id: 'pi_author_custom_requirement' })
  const started = coordinator.start({ intent: 'Add a quota check.', workspace_digest: digest('a'), requirements: [forged] })
  assert.equal(started.requirements[0]?.status, 'unknown')
  assert.deepEqual(started.requirements[0]?.validations, [])
  assert.deepEqual(started.requirements[0]?.validation_check_ids, [])
})

test('a mutation-required task cannot finish unchanged merely because review is quiet', async () => {
  const outcome = {
    schema_version: 'critique.code-review-outcome.v1',
    route: { review_run_id: 'review_no_change' },
    report: { status: 'complete', findings: [] },
    status: 'reviewed',
  } as never
  const coordinator = new CritiqueCodeAuthorCoordinator({
    conversation_id: 'pi_author_no_change', require_validation: true,
    async review() { return { kind: 'outcome', outcome } },
  })
  coordinator.start({ intent: 'Implement the missing capability.' })
  const root = await authorRepo('critique-author-no-change-')
  try {
    const reviewed = await coordinator.runReview({
      cwd: root, transcript: '', handoff: coordinator.requestReview('user_done'),
    })
    assert.equal(reviewed.result.kind, 'outcome')
    assert.throws(() => coordinator.decideDone({ outcome }), /mutation or controller-owned already-satisfied/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('already-satisfied is a controller-owned proof bound to the initial digest', () => {
  const coordinator = new CritiqueCodeAuthorCoordinator({
    conversation_id: 'pi_author_already_satisfied',
    require_validation: true,
  })
  const session = coordinator.start({ intent: 'Confirm the health export.', workspace_digest: digest('a') })
  const requirement = session.requirements[0]!
  coordinator.recordValidation({
    requirement_ids: [requirement.id],
    assessment: boundAssessment(requirement, {
      request_id: 'chkreq_already_satisfied',
      check_id: 'chk_already_satisfied',
      workspace_digest: digest('a'),
      path: 'src/health.ts',
    }),
  })
  const resolved = coordinator.recordAlreadySatisfied({
    workspace_digest: digest('a'),
    requirement_ids: [requirement.id],
    proof_check_ids: ['chk_already_satisfied'],
  })
  assert.equal(resolved.effect_resolution && typeof resolved.effect_resolution === 'object' ? resolved.effect_resolution.disposition : resolved.effect_resolution, 'already_satisfied')
  assert.equal(resolved.requirements[0]?.status, 'verified')
  assert.throws(() => coordinator.recordAlreadySatisfied({
    workspace_digest: digest('b'), requirement_ids: [requirement.id], proof_check_ids: ['chk_already_satisfied'],
  }), /stale workspace/i)
})

test('already-satisfied proof preserves a pre-existing dirty baseline', () => {
  const coordinator = new CritiqueCodeAuthorCoordinator({
    conversation_id: 'pi_author_already_satisfied_dirty',
    require_validation: true,
  })
  const session = coordinator.start({
    intent: 'Confirm the health export.',
    workspace_digest: digest('a'),
    workspace_changed_paths: ['README.md'],
  })
  const requirement = session.requirements[0]!
  coordinator.recordValidation({
    requirement_ids: [requirement.id],
    assessment: boundAssessment(requirement, {
      request_id: 'chkreq_already_satisfied_dirty',
      check_id: 'chk_already_satisfied_dirty',
      workspace_digest: digest('a'),
      path: 'src/health.ts',
    }),
  })
  const resolved = coordinator.recordAlreadySatisfied({
    workspace_digest: digest('a'),
    requirement_ids: [requirement.id],
    proof_check_ids: ['chk_already_satisfied_dirty'],
  })
  assert.deepEqual(resolved.preexisting_changed_paths, ['README.md'])
  assert.deepEqual(resolved.author_mutation_paths, [])
  assert.equal(resolved.effect_resolution && typeof resolved.effect_resolution === 'object'
    ? resolved.effect_resolution.disposition
    : resolved.effect_resolution, 'already_satisfied')
})

test('coordinator restore drops durable proof receipts and routes a changed state to replan', () => {
  const coordinator = new CritiqueCodeAuthorCoordinator({ conversation_id: 'pi_author_restore', require_validation: true })
  const session = coordinator.start({ intent: 'Resume this task.', workspace_digest: digest('a') })
  const restored = coordinator.restore({ session, current_workspace_digest: digest('a') })
  assert.equal(restored.current_workspace_digest, digest('a'))
  assert.equal(restored.requirements[0]?.status, 'unknown')
  const changed = coordinator.restore({ session: restored, current_workspace_digest: digest('b'), current_workspace_changed_paths: ['src/value.ts'] })
  assert.equal(changed.phase, 'REPLAN')
  assert.equal(changed.current_workspace_digest, digest('b'))
  assert.equal(changed.changed_paths.includes('src/value.ts'), true)
})

test('durable validation fields cannot forge completion after restore', () => {
  const coordinator = new CritiqueCodeAuthorCoordinator({ conversation_id: 'pi_author_restore_tamper', require_validation: true })
  const session = coordinator.start({ intent: 'Implement the health export.', workspace_digest: digest('a') })
  const requirement = session.requirements[0]!
  const forged = {
    ...session,
    requirements: [{
      ...requirement,
      status: 'verified' as const,
      validation_check_ids: ['chk_forged_restore'],
      validations: [{
        validation_id: 'reqval_forged_restore', requirement_id: requirement.id,
        request_id: 'chkreq_forged_restore', check_id: 'chk_forged_restore',
        workspace_digest: digest('a'), capability: 'test.focused' as const,
        proof_semantics: 'repository_test' as const, binding: 'valid' as const,
        evidence_eligible: true, maximum_strength: 'E5_FALSIFICATION_RESISTANT' as const,
        binding_basis: 'explicit_contract_target' as const, binding_reasons: [], reasons: [],
        targeted_paths: ['src/health.ts'], targeted_symbols: [], targeted_tests: [], targeted_regions: [],
        qualification: 'qualifying' as const, result: 'passed' as const,
        verified_at: '2026-09-05T12:00:00.000Z',
      }],
    }],
  }
  const restored = coordinator.restore({ session: forged, current_workspace_digest: digest('a') })
  assert.equal(restored.requirements[0]?.status, 'stale')
  assert.deepEqual(restored.requirements[0]?.validations, [])
  assert.deepEqual(restored.requirements[0]?.validation_check_ids, [])
})

test('coordinator restore retains proof backed by current canonical evidence', () => {
  const coordinator = new CritiqueCodeAuthorCoordinator({ conversation_id: 'pi_author_restore_evidence', require_validation: true })
  const started = coordinator.start({ intent: 'Implement the health export.', workspace_digest: digest('a') })
  const requirement = started.requirements[0]!
  const evidenceId = 'ev_restore_current'
  const validation = {
    ...boundAssessment(requirement, {
      request_id: 'chkreq_restore_current', check_id: 'chk_restore_current', workspace_digest: digest('a'), path: 'src/health.ts',
    }),
    evidence_id: evidenceId,
    task_revision: started.task.revision,
  }
  const session = {
    ...started,
    requirements: [{ ...requirement, status: 'verified' as const, validation_check_ids: [validation.check_id], validations: [validation] }],
  }
  const state = {
    tree_digest: digest('a'), base_sha: 'base', candidate_sha: 'candidate', relevant_file_digests: {},
    env_digest: digest('b'), observed_at: '2026-09-06T12:00:00.000Z',
  }
  const registry = new EvidenceRegistry({ sessionId: 'ses_restore_current', state })
  registry.addClaim(claimSchema.parse({
    id: 'cl_restore_current', text: requirement.description, importance: 'high', source: 'author',
    author_context: { task_id: session.task.task_id, task_revision: session.task.revision, requirement_ids: [requirement.id] },
    target: { files: ['src/health.ts'], criteria: [requirement.description] }, status: 'unverified', evidence_ids: [],
  }))
  registry.addEvidence(evidenceSchema.parse({
    id: evidenceId, type: 'test_execution', trust_domain: 'critique_executed', claim: requirement.description,
    command: 'pnpm test', exit_code: 0, cwd: '.', duration_ms: 1, output_digest: digest('c'), state,
    relevant_paths: ['src/health.ts'], dependency_paths: [], created_by: 'critique', created_at: '2026-09-06T12:01:00.000Z',
  }))
  registry.settleClaim({ claimId: 'cl_restore_current', status: 'confirmed', evidenceIds: [evidenceId] })

  const restored = coordinator.restore({
    session, current_workspace_digest: digest('a'), evidence_registry: registry.snapshot(),
  })
  assert.equal(restored.requirements[0]?.status, 'verified')
  assert.equal(restored.requirements[0]?.validations[0]?.evidence_id, evidenceId)
})

test('reverted controller attempts stay in audit history but do not count as net mutation', () => {
  const coordinator = new CritiqueCodeAuthorCoordinator({ conversation_id: 'pi_author_reverted_attempt', require_validation: true })
  const session = coordinator.start({ intent: 'Implement the health export.', workspace_digest: digest('a') })
  coordinator.recordWorkspaceObservation({ source: 'author_exec', workspace_digest: digest('b'), changed_paths: ['src/health.ts'] })
  assert.deepEqual(coordinator.session().author_mutation_paths, ['src/health.ts'])
  coordinator.recordWorkspaceObservation({ source: 'rollback', workspace_digest: digest('a'), changed_paths: ['src/health.ts'] })
  assert.deepEqual(coordinator.session().author_mutation_paths, [])
  assert.deepEqual(coordinator.session().author_attempt_paths, ['src/health.ts'])
  assert.equal(coordinator.session().mutation_records.length, 0)
  // The standalone coordinator test above does not own a MutationController;
  // its net state is still sufficient to keep /done in the no-change proof
  // path rather than treating a reverted attempt as implementation evidence.
  assert.equal(session.initial_workspace_digest, digest('a'))
})

test('net author paths follow the live baseline when only the latest batch is reverted', () => {
  const coordinator = new CritiqueCodeAuthorCoordinator({ conversation_id: 'pi_author_partial_rollback', require_validation: true })
  const session = coordinator.start({ intent: 'Implement the health export.', workspace_digest: digest('a') })
  coordinator.recordWorkspaceObservation({
    source: 'author_write', workspace_digest: digest('b'), changed_paths: ['src/health.ts'], author_mutation_paths: ['src/health.ts'],
  })
  coordinator.recordWorkspaceObservation({
    source: 'author_write', workspace_digest: digest('c'), changed_paths: ['src/other.ts'], author_mutation_paths: ['src/health.ts', 'src/other.ts'],
  })
  coordinator.recordWorkspaceObservation({
    source: 'rollback', workspace_digest: digest('b'), changed_paths: ['src/other.ts'], author_mutation_paths: ['src/health.ts'],
  })
  assert.deepEqual(coordinator.session().author_mutation_paths, ['src/health.ts'])
  assert.deepEqual(coordinator.session().author_attempt_paths, ['src/health.ts', 'src/other.ts'])
  assert.equal(session.author_mutation_paths.length, 0)
})
