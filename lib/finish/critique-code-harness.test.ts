import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  adjudicationDecisionSchema,
  adjudicatorRecommendationSchema,
  proofCampaignRecordSchema,
  specialistPanelRunSchema,
  type FinishCommand,
  type SpecialistModelIdentity,
  type SpecialistPanelPlan,
} from '@critique/protocol'

import type { ChangeCapsule } from '../change-capsule/index.ts'
import { CritiqueCodeHarness } from './critique-code-harness.ts'
import { FileCritiqueCodeReportStore } from './critique-code-report-store.ts'
import { testAllowedPreflight } from './critique-code.test-support.ts'
import { HypothesisLedger } from './hypothesis-ledger.ts'
import { ProofCampaignController } from './proof-campaign-controller.ts'
import { RefuteOrPromoteController } from './refute-or-promote.ts'

const stateDigest = `sha256:${'a'.repeat(64)}` as const
const model: SpecialistModelIdentity = { provider: 'provider-a', family: 'family-a', model_id: 'model-a' }
const judge: SpecialistModelIdentity = { provider: 'provider-b', family: 'family-b', model_id: 'model-b' }
const capsule: ChangeCapsule = {
  schema_version: 'change-capsule.v1', repository: { root_name: 'repo', remote: null, branch: 'main' },
  base_ref: 'HEAD', base_sha: '0'.repeat(40), candidate_sha: '1'.repeat(40),
  patch: '+ fix', changed_paths: ['value.ts'], untracked_files: [], exclusions: [], redaction_count: 0, digest: stateDigest,
}
const command: FinishCommand = {
  schema_version: 'finish.command.v1', intent: 'Accept zero.', acceptance_criteria: ['Zero is accepted.'], constraints: [],
  source: { kind: 'working_tree', base_ref: 'HEAD', change_ref: 'working-tree' }, repair: 'none', review_focus: ['general'],
  engine: 'auto', model: 'auto', max_seconds: 480, max_cost_cents: 500,
}
const proofRequest = {
  capability: 'test.focused' as const, operation: 'reproduce' as const,
  target: { paths: ['value.ts'], regions: [{ path: 'value.ts', start_line: 1, end_line: 1 }], test_ids: ['zero'] },
  purpose: 'Reproduce zero rejection.', expected_observation: 'Zero is accepted.', budget_class: 'focused' as const,
}

function fixture() {
  const assignment = {
    assignment_id: `spasg_${'1'.repeat(24)}`, lane_id: 'lane_correctness_primary', lens: 'correctness' as const,
    obligation_ids: ['behavioral-change'], model, family_sample: 1,
  }
  const plan: SpecialistPanelPlan = {
    schema_version: 'critique.specialist-panel-plan.v1', panel_id: `spp_${'2'.repeat(24)}`, review_run_id: 'review_native',
    repository_state_digest: stateDigest, depth: 'standard', assignments: [assignment],
    diversity: { nominal_lanes: 1, providers: 1, families: 1, repeated_family_lanes: 0, limitation: 'Topology only.' },
    created_at: '2026-08-13T12:00:00.000Z',
  }
  const ledger = new HypothesisLedger()
  ledger.ingest({
    schema_version: 'critique.specialist-lane.v1', lane_id: assignment.lane_id, session_id: 'pi_specialist',
    repository_state_digest: stateDigest, lens: assignment.lens, model, fresh_context: true,
    hypotheses: [{
      subject: { criterion_id: 'zero', defect_class: 'correctness', behavior_key: 'zero-rejection', affected_code: [{ path: 'value.ts', start_line: 1, end_line: 1 }] },
      claim: 'Zero is rejected.', mechanism: 'A truthiness guard treats zero as absent.', expected_bad_behavior: 'Valid zero input fails.',
      disconfirming_conditions: ['The guard explicitly compares nullish values.'], severity: 'high', confidence: 0.8,
      proof_plan: [proofRequest], threat_model_refs: [],
    }], clearances: [], limitations: [], submitted_at: '2026-08-13T12:00:00.000Z',
  })
  const hypothesis = ledger.records()[0]!
  const submission = {
    schema_version: 'critique.specialist-lane.v1' as const, lane_id: assignment.lane_id, session_id: 'pi_specialist',
    repository_state_digest: stateDigest, lens: assignment.lens, model, fresh_context: true as const,
    hypotheses: [{
      subject: hypothesis.subject, claim: hypothesis.claim, mechanism: hypothesis.mechanism,
      expected_bad_behavior: hypothesis.expected_bad_behavior, disconfirming_conditions: hypothesis.disconfirming_conditions,
      severity: hypothesis.severity, confidence: 0.8, proof_plan: hypothesis.proof_plan, threat_model_refs: [],
    }], clearances: [], limitations: [], submitted_at: '2026-08-13T12:00:00.000Z',
  }
  const panelRecord = specialistPanelRunSchema.parse({
    schema_version: 'critique.specialist-panel-run.v1', panel: plan, status: 'complete',
    lanes: [{ assignment, status: 'completed', workspace_id: 'wsp_1', conversation_id: 'pi_specialist', submission,
      usage: { input_tokens: 1, output_tokens: 1, reasoning_tokens: 1 }, started_at: '2026-08-13T12:00:00.000Z', completed_at: '2026-08-13T12:00:01.000Z' }],
    accepted_hypothesis_ids: [hypothesis.hypothesis_id], completed_at: '2026-08-13T12:00:01.000Z',
  })
  const campaign = proofCampaignRecordSchema.parse({
    schema_version: 'critique.proof-campaign.v1', campaign_id: `proofc_${'3'.repeat(24)}`, revision: 1,
    hypothesis_id: hypothesis.hypothesis_id, repository_state_digest: stateDigest, status: 'complete',
    budget: { limit_units: 8, spent_units: 8, remaining_units: 0 },
    steps: [{
      step_id: `proofs_${'4'.repeat(24)}`, stage: 'reproduction',
      queue_entry: { schema_version: 'critique.proof-queue-entry.v1', queue_id: `proofq_${'5'.repeat(24)}`,
        hypothesis_id: hypothesis.hypothesis_id, priority: 100, factors: { severity: 70, disagreement: 0, uncertainty: 30, proof_cost: -8 },
        request: proofRequest, rationale: 'Behavioral proof.' },
      cost_units: 8, depends_on: [], status: 'completed', attempts: [{
        attempt_id: `proofa_${'6'.repeat(24)}`, sequence: 1, status: 'completed', cost_units: 8,
        execution: { schema_version: 'critique.proof-execution.v1', proof_execution_id: `proofx_${'7'.repeat(24)}`,
          hypothesis_id: hypothesis.hypothesis_id, queue_id: `proofq_${'5'.repeat(24)}`, check_id: 'chk_zero',
          proof_semantics: 'repository_test', outcome: 'supports',
          evidence: { evidence_id: 'ev_zero', check_id: 'chk_zero', repository_state_digest: stateDigest, strength: 'E4_CONTROLLED_BEFORE_AFTER', disposition: 'supports', controller_validated: true },
          limitations: [], interpreted_at: '2026-08-13T12:00:02.000Z' },
        started_at: '2026-08-13T12:00:01.000Z', completed_at: '2026-08-13T12:00:02.000Z',
      }],
    }], evidence_ids: ['ev_zero'], started_at: '2026-08-13T12:00:01.000Z', updated_at: '2026-08-13T12:00:02.000Z',
  })
  return { plan, ledger, hypothesis, panelRecord, campaign }
}

test('native CritiqueCode Harness composes panel, proof, and adjudication into one evidence-derived report', async () => {
  const fx = fixture()
  const transitions: string[] = []
  const harness = new CritiqueCodeHarness({
    panel: { plan: () => fx.plan, async run() { return { record: fx.panelRecord, ledger: fx.ledger } } },
    campaigns: { async run(_hypothesis, options) {
      assert.equal(options.budget_limit_units, 8)
      return fx.campaign
    } },
    adjudicator: { async adjudicate() {
      const recommendation = adjudicatorRecommendationSchema.parse({
        schema_version: 'critique.adjudicator-recommendation.v1', hypothesis_id: fx.hypothesis.hypothesis_id,
        session_id: 'pi_judge', model: judge, fresh_context: true, context_policy: 'isolated_evidence_only',
        recommendation: 'promote_proven', narrowed_claim: 'Zero is rejected by the truthiness guard.', rationale: 'Reproduced.',
        considered_evidence_ids: ['ev_zero'], missing_evidence: [],
      })
      const decision = adjudicationDecisionSchema.parse({
        schema_version: 'critique.adjudication-decision.v1', decision_id: `adj_${'8'.repeat(24)}`,
        hypothesis_id: fx.hypothesis.hypothesis_id, outcome: 'promoted_proven', proof_state: 'PROVEN', promoted: true,
        claim: recommendation.narrowed_claim, accepted_evidence_ids: ['ev_zero'], rejected_evidence_ids: [],
        rationale: 'Behavioral proof passed.', decided_at: '2026-08-13T12:00:03.000Z',
      })
      return { recommendation, decision, model_selection: { model: judge, relation_to_origins: 'different_family' as const, limitation: 'Different family.' } }
    } },
    replay: { async append(input) { transitions.push((input.input as { stage: string }).stage); return {} as never } },
    now: () => new Date('2026-08-13T12:00:04.000Z'),
  })
  const report = await harness.review({
    review_run_id: 'review_native', repository_state_digest: stateDigest, source_repository: '/repo', command, capsule,
    specialist_models: [model], adjudicator_models: [judge], proof_budget_units: 8, timeout_ms: 1_000,
    preflight: await testAllowedPreflight({ review_run_id: 'review_native', repository_state_digest: stateDigest, capsule, command, depth: 'standard' }),
  })
  assert.equal(report.status, 'complete')
  assert.equal(report.conclusion, 'findings_promoted')
  assert.equal(report.findings[0]?.proof_state, 'PROVEN')
  assert.equal(report.findings[0]?.evidence_ids[0], 'ev_zero')
  assert.deepEqual(report.proof_budget, { limit_units: 8, spent_units: 8, remaining_units: 0 })
  assert.deepEqual(transitions, ['panel.planned', 'panel.completed', 'campaign.completed', 'adjudication.completed', 'review.completed'])
  const root = await mkdtemp(join(tmpdir(), 'critique-native-report-'))
  try {
    const store = new FileCritiqueCodeReportStore(root)
    await store.save(report)
    await store.save(report)
    assert.deepEqual(await store.load(report.review_run_id), report)
    await assert.rejects(() => store.save({ ...report, limitations: [...report.limitations, 'different'] }), /different immutable content/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('adjudicator failure yields an honest partial report and never promotes a Finding', async () => {
  const fx = fixture()
  const harness = new CritiqueCodeHarness({
    panel: { plan: () => fx.plan, async run() { return { record: fx.panelRecord, ledger: fx.ledger } } },
    campaigns: { async run() { return fx.campaign } },
    adjudicator: { async adjudicate() { throw new Error('judge unavailable sk-proj-abcdefghijklmnopqrstuvwx') } },
    now: () => new Date('2026-08-13T12:00:04.000Z'),
  })
  const report = await harness.review({
    review_run_id: 'review_native', repository_state_digest: stateDigest, source_repository: '/repo', command, capsule,
    specialist_models: [model], adjudicator_models: [judge], proof_budget_units: 8, timeout_ms: 1_000,
    preflight: await testAllowedPreflight({ review_run_id: 'review_native', repository_state_digest: stateDigest, capsule, command, depth: 'standard' }),
  })
  assert.equal(report.status, 'partial')
  assert.equal(report.conclusion, 'incomplete')
  assert.equal(report.findings.length, 0)
  assert.equal(report.cases[0]?.status, 'failed')
  assert.match(report.cases[0]?.error_message ?? '', /REDACTED/)
})

function multiFixture(count: number) {
  const base = fixture()
  const ledger = new HypothesisLedger()
  const severities = ['critical', 'high', 'medium', 'low'] as const
  const submission = {
    schema_version: 'critique.specialist-lane.v1' as const, lane_id: base.plan.assignments[0]!.lane_id, session_id: 'pi_specialist',
    repository_state_digest: stateDigest, lens: base.plan.assignments[0]!.lens, model, fresh_context: true as const,
    hypotheses: Array.from({ length: count }, (_, index) => ({
      subject: { criterion_id: `c${index}`, defect_class: 'correctness' as const, behavior_key: `behavior-${index}`, affected_code: [{ path: 'value.ts', start_line: index + 1, end_line: index + 1 }] },
      claim: `Defect ${index}.`, mechanism: `Mechanism ${index}.`, expected_bad_behavior: `Bad ${index}.`,
      disconfirming_conditions: ['None.'], severity: severities[index % severities.length]!, confidence: 0.8,
      proof_plan: [proofRequest], threat_model_refs: [],
    })),
    clearances: [], limitations: [], submitted_at: '2026-08-13T12:00:00.000Z',
  }
  ledger.ingest(submission)
  const ids = ledger.records().map((record) => record.hypothesis_id).sort()
  const panelRecord = specialistPanelRunSchema.parse({
    ...base.panelRecord,
    lanes: [{ ...base.panelRecord.lanes[0]!, submission }],
    accepted_hypothesis_ids: ids,
  })
  const campaignFor = (hypothesisId: string, limit: number, spend: number) => {
    const used = Math.min(limit, spend)
    return proofCampaignRecordSchema.parse({
      ...base.campaign,
      hypothesis_id: hypothesisId,
      status: 'complete',
      budget: { limit_units: limit, spent_units: used, remaining_units: limit - used },
      steps: used === 0 ? [] : [{
        ...base.campaign.steps[0]!,
        cost_units: used,
        queue_entry: { ...base.campaign.steps[0]!.queue_entry, hypothesis_id: hypothesisId },
        attempts: [{
          ...base.campaign.steps[0]!.attempts[0]!, cost_units: used,
          execution: { ...base.campaign.steps[0]!.attempts[0]!.execution!, hypothesis_id: hypothesisId },
        }],
      }],
      evidence_ids: used === 0 ? [] : base.campaign.evidence_ids,
    })
  }
  // A Campaign whose reproduction step could not be afforded: nothing ran.
  const exhaustedFor = (hypothesisId: string, limit: number) => proofCampaignRecordSchema.parse({
    ...base.campaign,
    hypothesis_id: hypothesisId,
    status: 'budget_exhausted',
    budget: { limit_units: limit, spent_units: 0, remaining_units: limit },
    steps: [{
      ...base.campaign.steps[0]!,
      queue_entry: { ...base.campaign.steps[0]!.queue_entry, hypothesis_id: hypothesisId },
      status: 'pending', reason: `Step requires 8 units but only ${limit} remain.`, attempts: [],
    }],
    evidence_ids: [],
  })
  return { ...base, ledger, panelRecord, campaignFor, exhaustedFor }
}

function failingJudge(): { adjudicate(): Promise<never> } {
  return { async adjudicate() { throw new Error('judge unavailable') } }
}

test('hypotheses are proven and adjudicated in parallel without overspending, then reported in risk order', async () => {
  const fx = multiFixture(4)
  const limits: number[] = []
  const transitions: string[] = []
  let active = 0
  let peak = 0
  const harness = new CritiqueCodeHarness({
    hypothesis_concurrency: 4,
    panel: { plan: () => fx.plan, async run() { return { record: fx.panelRecord, ledger: fx.ledger } } },
    campaigns: { async run(hypothesis, options) {
      limits.push(options.budget_limit_units)
      active += 1
      peak = Math.max(peak, active)
      // Higher-risk hypotheses finish last to prove ordering is not completion order.
      const rank = fx.ledger.records().findIndex((record) => record.hypothesis_id === hypothesis.hypothesis_id)
      await new Promise((resolve) => setTimeout(resolve, 40 - rank * 8))
      active -= 1
      return fx.campaignFor(hypothesis.hypothesis_id, options.budget_limit_units, 4)
    } },
    adjudicator: failingJudge(),
    replay: { async append(input) {
      const stage = (input.input as { stage: string }).stage
      const output = input.output as { hypothesis_id?: string }
      transitions.push(output?.hypothesis_id && stage !== 'panel.completed' ? `${stage}:${output.hypothesis_id}` : stage)
      return {} as never
    } },
    now: () => new Date('2026-08-13T12:00:04.000Z'),
  })
  const started = Date.now()
  const report = await harness.review({
    review_run_id: 'review_native', repository_state_digest: stateDigest, source_repository: '/repo', command, capsule,
    specialist_models: [model], adjudicator_models: [judge], proof_budget_units: 36, timeout_ms: 1_000,
    preflight: await testAllowedPreflight({ review_run_id: 'review_native', repository_state_digest: stateDigest, capsule, command, depth: 'standard' }),
  })
  const elapsed = Date.now() - started
  assert.equal(peak, 4)
  assert.ok(elapsed < 40 * 3, `parallel campaigns took ${elapsed}ms`)
  // Each plan is one focused reproduction (8 units): reservations are capped
  // at what a Campaign can spend instead of splitting the whole pool.
  assert.deepEqual(limits, [8, 8, 8, 8])
  assert.equal(report.proof_budget.spent_units, 16)
  assert.equal(report.proof_budget.spent_units + report.proof_budget.remaining_units, 36)
  const expectedOrder = [...fx.ledger.records()].sort((left, right) =>
    ({ critical: 0, high: 1, medium: 2, low: 3 })[left.severity] - ({ critical: 0, high: 1, medium: 2, low: 3 })[right.severity])
    .map((record) => record.hypothesis_id)
  assert.deepEqual(report.cases.map((item) => item.hypothesis.hypothesis_id), expectedOrder)
  const caseTransitions = transitions.filter((item) => item.startsWith('campaign.completed') || item.startsWith('adjudication.failed'))
  assert.deepEqual(caseTransitions, expectedOrder.flatMap((id) => [`campaign.completed:${id}`, `adjudication.failed:${id}`]))
})

test('a quick budget proves the riskiest hypotheses instead of starving every concurrent Campaign', async () => {
  // 16 units across four 8-unit reproductions: an even split (4 each) can
  // afford none of them. Risk-ordered reservations fund two whole proofs and
  // hand returned units to the next-riskiest Hypothesis.
  const fx = multiFixture(4)
  const granted = new Map<string, number>()
  const harness = new CritiqueCodeHarness({
    hypothesis_concurrency: 4,
    panel: { plan: () => fx.plan, async run() { return { record: fx.panelRecord, ledger: fx.ledger } } },
    campaigns: { async run(hypothesis, options) {
      granted.set(hypothesis.hypothesis_id, options.budget_limit_units)
      await new Promise((resolve) => setTimeout(resolve, 5))
      // Like the real controller, an unaffordable reproduction runs nothing.
      return options.budget_limit_units < 8
        ? fx.exhaustedFor(hypothesis.hypothesis_id, options.budget_limit_units)
        : fx.campaignFor(hypothesis.hypothesis_id, options.budget_limit_units, 8)
    } },
    adjudicator: failingJudge(),
  })
  const report = await harness.review({
    review_run_id: 'review_native', repository_state_digest: stateDigest, source_repository: '/repo', command, capsule,
    specialist_models: [model], adjudicator_models: [judge], proof_budget_units: 16, timeout_ms: 1_000,
    preflight: await testAllowedPreflight({ review_run_id: 'review_native', repository_state_digest: stateDigest, capsule, command, depth: 'standard' }),
  })
  const byRisk = report.cases.map((item) => granted.get(item.hypothesis.hypothesis_id))
  assert.deepEqual(byRisk, [8, 8, 0, 0])
  assert.deepEqual(report.cases.map((item) => item.campaign.status), ['complete', 'complete', 'budget_exhausted', 'budget_exhausted'])
  assert.deepEqual(report.proof_budget, { limit_units: 16, spent_units: 16, remaining_units: 0 })
  assert.ok(report.limitations.some((item) => /proof budget was exhausted/.test(item)))
})

test('budget returned by a finished Campaign funds the next-riskiest waiting Hypothesis', async () => {
  const fx = multiFixture(4)
  const granted = new Map<string, number>()
  const harness = new CritiqueCodeHarness({
    hypothesis_concurrency: 4,
    panel: { plan: () => fx.plan, async run() { return { record: fx.panelRecord, ledger: fx.ledger } } },
    campaigns: { async run(hypothesis, options) {
      granted.set(hypothesis.hypothesis_id, options.budget_limit_units)
      await new Promise((resolve) => setTimeout(resolve, 5))
      return fx.campaignFor(hypothesis.hypothesis_id, options.budget_limit_units, 3)
    } },
    adjudicator: failingJudge(),
  })
  const report = await harness.review({
    review_run_id: 'review_native', repository_state_digest: stateDigest, source_repository: '/repo', command, capsule,
    specialist_models: [model], adjudicator_models: [judge], proof_budget_units: 16, timeout_ms: 1_000,
    preflight: await testAllowedPreflight({ review_run_id: 'review_native', repository_state_digest: stateDigest, capsule, command, depth: 'standard' }),
  })
  const byRisk = report.cases.map((item) => granted.get(item.hypothesis.hypothesis_id)!)
  assert.ok(byRisk.slice(0, 3).every((units) => units === 8), `reservations ${byRisk.join(',')}`)
  assert.equal(report.proof_budget.spent_units, byRisk.reduce((sum, units) => sum + Math.min(units, 3), 0))
  assert.ok(report.proof_budget.spent_units <= 16)
})

test('sequential hypothesis mode keeps the greedy remaining-budget policy', async () => {
  const fx = multiFixture(3)
  const limits: number[] = []
  const harness = new CritiqueCodeHarness({
    hypothesis_concurrency: 1,
    panel: { plan: () => fx.plan, async run() { return { record: fx.panelRecord, ledger: fx.ledger } } },
    campaigns: { async run(hypothesis, options) {
      limits.push(options.budget_limit_units)
      return fx.campaignFor(hypothesis.hypothesis_id, options.budget_limit_units, 3)
    } },
    adjudicator: failingJudge(),
  })
  const report = await harness.review({
    review_run_id: 'review_native', repository_state_digest: stateDigest, source_repository: '/repo', command, capsule,
    specialist_models: [model], adjudicator_models: [judge], proof_budget_units: 7, timeout_ms: 1_000,
    preflight: await testAllowedPreflight({ review_run_id: 'review_native', repository_state_digest: stateDigest, capsule, command, depth: 'standard' }),
  })
  assert.deepEqual(limits, [7, 4, 1])
  assert.equal(report.proof_budget.spent_units, 7)
})

test('a Campaign that spends beyond its reservation fails the run instead of overspending', async () => {
  const fx = multiFixture(2)
  const harness = new CritiqueCodeHarness({
    panel: { plan: () => fx.plan, async run() { return { record: fx.panelRecord, ledger: fx.ledger } } },
    campaigns: { async run(hypothesis, options) {
      const campaign = fx.campaignFor(hypothesis.hypothesis_id, 8, 8)
      return options.budget_limit_units < 8 ? campaign : fx.campaignFor(hypothesis.hypothesis_id, options.budget_limit_units, 1)
    } },
    adjudicator: failingJudge(),
  })
  const preflight = await testAllowedPreflight({ review_run_id: 'review_native', repository_state_digest: stateDigest, capsule, command, depth: 'standard' })
  await assert.rejects(() => harness.review({
    review_run_id: 'review_native', repository_state_digest: stateDigest, source_repository: '/repo', command, capsule,
    specialist_models: [model], adjudicator_models: [judge], proof_budget_units: 8, timeout_ms: 1_000,
    preflight,
  }), /reservation/)
})

test('an unaffordable proof campaign with a pending follow-up marks the report partial/incomplete (Probe B)', async () => {
  const fx = fixture()
  const controller = new RefuteOrPromoteController()
  let adjudicatorCalls = 0
  const harness = new CritiqueCodeHarness({
    panel: { plan: () => fx.plan, async run() { return { record: fx.panelRecord, ledger: fx.ledger } } },
    campaigns: new ProofCampaignController({
      proofs: { async execute() { throw new Error('should not execute when budget is 7 < 8') } },
    }),
    adjudicator: {
      async adjudicate({ hypothesis, campaign }) {
        adjudicatorCalls += 1
        const recommendation = adjudicatorRecommendationSchema.parse({
          schema_version: 'critique.adjudicator-recommendation.v1',
          hypothesis_id: hypothesis.hypothesis_id,
          session_id: 'pi_judge',
          model: judge,
          fresh_context: true,
          context_policy: 'isolated_evidence_only',
          recommendation: 'request_followup',
          narrowed_claim: hypothesis.claim,
          rationale: 'Need the focused reproduction.',
          considered_evidence_ids: [],
          missing_evidence: ['Missing reproduction.'],
          followup_request: hypothesis.proof_plan[0],
        })
        return {
          recommendation,
          decision: controller.decide({ hypothesis, campaign, recommendation }),
          model_selection: { model: judge, relation_to_origins: 'different_family' as const, limitation: 'Different family.' },
        }
      },
    },
    now: () => new Date('2026-08-13T12:00:04.000Z'),
  })
  const report = await harness.review({
    review_run_id: 'review_native', repository_state_digest: stateDigest, source_repository: '/repo', command, capsule,
    specialist_models: [model], adjudicator_models: [judge], proof_budget_units: 7, timeout_ms: 1_000,
    preflight: await testAllowedPreflight({ review_run_id: 'review_native', repository_state_digest: stateDigest, capsule, command, depth: 'standard' }),
  })
  assert.equal(adjudicatorCalls, 1)
  assert.equal(report.cases[0]?.campaign.status, 'budget_exhausted')
  assert.equal(report.cases[0]?.decision?.outcome, 'followup_requested')
  assert.equal(report.status, 'partial')
  assert.equal(report.conclusion, 'incomplete')
  assert.ok(report.limitations.some((item) => /unexecuted follow-up proof request/.test(item)))
})

test('a follow-up request resumes the campaign once when pool budget is available, without double-charging earlier spend', async () => {
  const fx = fixture()
  const controller = new RefuteOrPromoteController()
  let campaignCalls = 0
  let adjudicatorCalls = 0
  const harness = new CritiqueCodeHarness({
    panel: { plan: () => fx.plan, async run() { return { record: fx.panelRecord, ledger: fx.ledger } } },
    campaigns: {
      async run(hypothesis, options) {
        campaignCalls += 1
        if (campaignCalls === 1) {
          // Initial attempt failed with a transient error after spending 0 units,
          // leaving the 8-unit reproduction step retryable.
          return proofCampaignRecordSchema.parse({
            ...fx.campaign,
            revision: 1,
            hypothesis_id: hypothesis.hypothesis_id,
            status: 'budget_exhausted',
            budget: { limit_units: options.budget_limit_units, spent_units: 0, remaining_units: options.budget_limit_units },
            steps: [{
              ...fx.campaign.steps[0]!,
              status: 'pending',
              reason: 'Deferred for follow-up.',
              attempts: [],
            }],
            evidence_ids: [],
          })
        }
        assert.ok(options.previous, 'follow-up must pass previous campaign')
        assert.equal(options.budget_limit_units, 8)
        return proofCampaignRecordSchema.parse({
          ...fx.campaign,
          revision: 2,
          hypothesis_id: hypothesis.hypothesis_id,
          status: 'complete',
          budget: { limit_units: 8, spent_units: 8, remaining_units: 0 },
        })
      },
    },
    adjudicator: {
      async adjudicate({ hypothesis, campaign }) {
        adjudicatorCalls += 1
        if (adjudicatorCalls === 1) {
          const recommendation = adjudicatorRecommendationSchema.parse({
            schema_version: 'critique.adjudicator-recommendation.v1',
            hypothesis_id: hypothesis.hypothesis_id,
            session_id: 'pi_judge_1',
            model: judge,
            fresh_context: true,
            context_policy: 'isolated_evidence_only',
            recommendation: 'request_followup',
            narrowed_claim: hypothesis.claim,
            rationale: 'Need the reproduction.',
            considered_evidence_ids: [],
            missing_evidence: ['Need focused reproduction.'],
            followup_request: hypothesis.proof_plan[0],
          })
          const decision = adjudicationDecisionSchema.parse({
            schema_version: 'critique.adjudication-decision.v1',
            decision_id: `adj_${'9'.repeat(24)}`,
            hypothesis_id: hypothesis.hypothesis_id,
            outcome: 'followup_requested',
            proof_state: 'HYPOTHESIS',
            promoted: false,
            claim: recommendation.narrowed_claim,
            accepted_evidence_ids: [],
            rejected_evidence_ids: [],
            followup_request: hypothesis.proof_plan[0],
            rationale: 'Requesting follow-up.',
            decided_at: '2026-08-13T12:00:03.000Z',
          })
          return { recommendation, decision, model_selection: { model: judge, relation_to_origins: 'different_family' as const, limitation: 'Different family.' } }
        }
        const recommendation = adjudicatorRecommendationSchema.parse({
          schema_version: 'critique.adjudicator-recommendation.v1',
          hypothesis_id: hypothesis.hypothesis_id,
          session_id: 'pi_judge_2',
          model: judge,
          fresh_context: true,
          context_policy: 'isolated_evidence_only',
          recommendation: 'promote_proven',
          narrowed_claim: 'Zero is rejected by the truthiness guard.',
          rationale: 'Follow-up reproduced the defect.',
          considered_evidence_ids: campaign.evidence_ids,
          missing_evidence: [],
        })
        const decision = adjudicationDecisionSchema.parse({
          schema_version: 'critique.adjudication-decision.v1',
          decision_id: `adj_${'8'.repeat(24)}`,
          hypothesis_id: hypothesis.hypothesis_id,
          outcome: 'promoted_proven',
          proof_state: 'PROVEN',
          promoted: true,
          claim: recommendation.narrowed_claim,
          accepted_evidence_ids: campaign.evidence_ids,
          rejected_evidence_ids: [],
          rationale: 'Behavioral proof passed on follow-up.',
          decided_at: '2026-08-13T12:00:04.000Z',
        })
        return { recommendation, decision, model_selection: { model: judge, relation_to_origins: 'different_family' as const, limitation: 'Different family.' } }
      },
    },
    now: () => new Date('2026-08-13T12:00:05.000Z'),
  })
  void controller
  const report = await harness.review({
    review_run_id: 'review_native', repository_state_digest: stateDigest, source_repository: '/repo', command, capsule,
    specialist_models: [model], adjudicator_models: [judge], proof_budget_units: 8, timeout_ms: 1_000,
    preflight: await testAllowedPreflight({ review_run_id: 'review_native', repository_state_digest: stateDigest, capsule, command, depth: 'standard' }),
  })
  assert.equal(campaignCalls, 2)
  assert.equal(adjudicatorCalls, 2)
  assert.equal(report.status, 'complete')
  assert.equal(report.conclusion, 'findings_promoted')
  assert.equal(report.findings.length, 1)
  assert.deepEqual(report.proof_budget, { limit_units: 8, spent_units: 8, remaining_units: 0 })
})

function promotingJudge(fx: ReturnType<typeof multiFixture>) {
  const ids = fx.ledger.records().map((record) => record.hypothesis_id)
  return async ({ hypothesis }: { hypothesis: { hypothesis_id: string; claim: string } }) => {
    const index = ids.indexOf(hypothesis.hypothesis_id)
    const recommendation = adjudicatorRecommendationSchema.parse({
      schema_version: 'critique.adjudicator-recommendation.v1', hypothesis_id: hypothesis.hypothesis_id,
      session_id: 'pi_judge', model: judge, fresh_context: true, context_policy: 'isolated_evidence_only',
      recommendation: 'promote_proven', narrowed_claim: hypothesis.claim, rationale: 'Reproduced.',
      considered_evidence_ids: ['ev_zero'], missing_evidence: [],
    })
    const decision = adjudicationDecisionSchema.parse({
      schema_version: 'critique.adjudication-decision.v1', decision_id: `adj_${String(index).repeat(24)}`,
      hypothesis_id: hypothesis.hypothesis_id, outcome: 'promoted_proven', proof_state: 'PROVEN', promoted: true,
      claim: hypothesis.claim, accepted_evidence_ids: ['ev_zero'], rejected_evidence_ids: [],
      rationale: 'Behavioral proof passed.', decided_at: '2026-08-13T12:00:03.000Z',
    })
    return { recommendation, decision, model_selection: { model: judge, relation_to_origins: 'different_family' as const, limitation: 'Different family.' } }
  }
}

test('on_finding streams validated Findings incrementally in deterministic risk order', async () => {
  const fx = multiFixture(3)
  const riskOrder = [...fx.ledger.records()].sort((left, right) =>
    ({ critical: 0, high: 1, medium: 2, low: 3 })[left.severity] - ({ critical: 0, high: 1, medium: 2, low: 3 })[right.severity])
    .map((record) => record.hypothesis_id)
  const events: string[] = []
  const streamed: unknown[] = []
  const harness = new CritiqueCodeHarness({
    hypothesis_concurrency: 3,
    panel: { plan: () => fx.plan, async run() { return { record: fx.panelRecord, ledger: fx.ledger } } },
    campaigns: { async run(hypothesis, options) {
      // The riskiest case settles first; the least risky one much later.
      const rank = riskOrder.indexOf(hypothesis.hypothesis_id)
      await new Promise((resolve) => setTimeout(resolve, rank === 0 ? 5 : 60 * rank))
      events.push(`campaign:${rank}`)
      return fx.campaignFor(hypothesis.hypothesis_id, options.budget_limit_units, 8)
    } },
    adjudicator: { adjudicate: promotingJudge(fx) },
    now: () => new Date('2026-08-13T12:00:04.000Z'),
  })
  let calls = 0
  const report = await harness.review({
    review_run_id: 'review_native', repository_state_digest: stateDigest, source_repository: '/repo', command, capsule,
    specialist_models: [model], adjudicator_models: [judge], proof_budget_units: 24, timeout_ms: 1_000,
    preflight: await testAllowedPreflight({ review_run_id: 'review_native', repository_state_digest: stateDigest, capsule, command, depth: 'standard' }),
    on_finding: (finding) => {
      calls += 1
      events.push(`finding:${riskOrder.indexOf(finding.hypothesis_id)}`)
      streamed.push(structuredClone(finding))
      finding.claim = 'mutated by observer'
      if (calls === 2) throw new Error('observer failure must not change the report')
    },
  })
  assert.equal(report.findings.length, 3)
  assert.deepEqual(streamed, report.findings, 'streamed Findings match the report, in report order')
  assert.deepEqual(report.findings.map((finding) => finding.hypothesis_id), riskOrder)
  assert.ok(report.findings.every((finding) => finding.claim !== 'mutated by observer'))
  assert.ok(events.indexOf('finding:0') < events.indexOf('campaign:2'),
    `the riskiest Finding streams before slower cases finish: ${events.join(', ')}`)
  assert.deepEqual(events.filter((event) => event.startsWith('finding:')), ['finding:0', 'finding:1', 'finding:2'])
})

function leaseTracker() {
  const events: string[] = []
  let allocations = 0
  const released: string[] = []
  const allocateLease = async () => {
    allocations += 1
    const id = `workspace_judge_${allocations}`
    events.push(`allocate:${id}`)
    return {
      id, root: `/workspaces/${id}`, purpose: 'adjudicator' as const, isolation: 'filesystem_clone' as const,
      async captureDiff() { return { patch: '', changed_paths: [] } },
      async reset() {},
      async release() { released.push(id); events.push(`release:${id}`) },
    }
  }
  return { events, released, allocateLease, allocations: () => allocations }
}

test('adjudicator leases are pre-allocated during proof, used by adjudication, and released on success', async () => {
  const fx = fixture()
  const tracker = leaseTracker()
  const usedLeases: Array<string | undefined> = []
  const harness = new CritiqueCodeHarness({
    panel: { plan: () => fx.plan, async run() { return { record: fx.panelRecord, ledger: fx.ledger } } },
    campaigns: { async run() {
      tracker.events.push('campaign:start')
      await new Promise((resolve) => setTimeout(resolve, 20))
      tracker.events.push('campaign:done')
      return fx.campaign
    } },
    adjudicator: {
      allocateLease: tracker.allocateLease,
      async adjudicate(input) {
        usedLeases.push(input.preallocated_lease?.id)
        tracker.events.push('adjudicate')
        throw new Error('judge unavailable')
      },
    },
    now: () => new Date('2026-08-13T12:00:04.000Z'),
  })
  const report = await harness.review({
    review_run_id: 'review_native', repository_state_digest: stateDigest, source_repository: '/repo', command, capsule,
    specialist_models: [model], adjudicator_models: [judge], proof_budget_units: 8, timeout_ms: 1_000,
    preflight: await testAllowedPreflight({ review_run_id: 'review_native', repository_state_digest: stateDigest, capsule, command, depth: 'standard' }),
  })
  assert.equal(report.cases[0]?.status, 'failed')
  assert.deepEqual(usedLeases, ['workspace_judge_1'])
  assert.ok(tracker.events.indexOf('allocate:workspace_judge_1') < tracker.events.indexOf('campaign:done'),
    `lease allocation overlaps the Campaign: ${tracker.events.join(', ')}`)
  assert.deepEqual(tracker.released, ['workspace_judge_1'], 'released exactly once even when adjudication fails')
  assert.ok(tracker.events.indexOf('release:workspace_judge_1') > tracker.events.indexOf('adjudicate'))
})

test('a pre-allocated adjudicator lease is released when the Campaign fails the run', async () => {
  const fx = fixture()
  const tracker = leaseTracker()
  let adjudications = 0
  const harness = new CritiqueCodeHarness({
    panel: { plan: () => fx.plan, async run() { return { record: fx.panelRecord, ledger: fx.ledger } } },
    campaigns: { async run() { throw new Error('campaign compiler exploded') } },
    adjudicator: {
      allocateLease: async () => {
        await new Promise((resolve) => setTimeout(resolve, 10))
        return tracker.allocateLease()
      },
      async adjudicate() { adjudications += 1; throw new Error('unreachable') },
    },
    now: () => new Date('2026-08-13T12:00:04.000Z'),
  })
  const preflight = await testAllowedPreflight({ review_run_id: 'review_native', repository_state_digest: stateDigest, capsule, command, depth: 'standard' })
  await assert.rejects(() => harness.review({
    review_run_id: 'review_native', repository_state_digest: stateDigest, source_repository: '/repo', command, capsule,
    specialist_models: [model], adjudicator_models: [judge], proof_budget_units: 8, timeout_ms: 1_000, preflight,
  }), /could not be compiled/)
  assert.equal(adjudications, 0)
  assert.equal(tracker.allocations(), 1)
  assert.deepEqual(tracker.released, ['workspace_judge_1'], 'a slow allocation is still awaited and released')
})
