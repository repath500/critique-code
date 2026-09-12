import type { ChangeTrait, CritiqueDepth, ReviewFocus, ReviewLens } from '@critique/protocol'

import type { ChangeCapsule } from '../change-capsule/index.ts'

export type { ChangeTrait }

export type NativeEvidenceObligation = {
  id: string
  trait: ChangeTrait
  lens: ReviewLens
  question: string
  preferred_evidence: string[]
  priority: 'high' | 'medium' | 'low'
}

export type NativeReviewTopology = {
  schema_version: 'critique.native-review-topology.v1'
  traits: ChangeTrait[]
  obligations: NativeEvidenceObligation[]
  lenses: ReviewLens[]
}

type TraitRule = {
  trait: ChangeTrait
  paths?: RegExp
  patch?: RegExp
  obligation: Omit<NativeEvidenceObligation, 'trait'>
}

const RULES: TraitRule[] = [
  {
    trait: 'schema_migration', paths: /(?:migrations?\/|schema\.prisma$|\.sql$|alembic|flyway|liquibase)/i,
    obligation: { id: 'migration-deploy-safety', lens: 'contracts', question: 'Can the schema change upgrade, backfill, roll forward, and roll back safely across mixed application versions?', preferred_evidence: ['migration dry run', 'rollback/backfill probe', 'legacy-row compatibility test'], priority: 'high' },
  },
  {
    trait: 'public_api', paths: /(?:^|\/)(?:api|routes?|controllers?|sdk|public|openapi|graphql|proto)(?:\/|\.)/i,
    patch: /(?:export\s+(?:async\s+)?(?:function|class|const)|Response\(|router\.|app\.(?:get|post|put|patch|delete)|openapi|graphql)/i,
    obligation: { id: 'public-contract-callers', lens: 'contracts', question: 'Do all callers and downstream contracts still satisfy the changed public surface?', preferred_evidence: ['reference/caller graph', 'contract test', 'compatibility fixture'], priority: 'high' },
  },
  {
    trait: 'auth_tenancy', paths: /(?:auth|tenant|organization|permission|role|session|middleware)/i,
    patch: /(?:authorize|permission|userId|tenantId|organizationId|workspaceId|role)/,
    obligation: { id: 'authorization-ordering', lens: 'security', question: 'Is identity, ownership, and authorization established before every sensitive read or write?', preferred_evidence: ['negative authorization test', 'cross-tenant repro', 'trust-boundary trace'], priority: 'high' },
  },
  {
    trait: 'retry_queue', paths: /(?:jobs?|workers?|queues?|cron|webhooks?)/i,
    patch: /(?:retry|idempot|lease|enqueue|duplicate|delivery|backoff)/i,
    obligation: { id: 'retry-idempotency', lens: 'state_concurrency', question: 'Do duplicate delivery, partial failure, restart, and retry preserve exactly the intended side effects?', preferred_evidence: ['bounded double-run', 'failure-injection test', 'idempotency-state trace'], priority: 'high' },
  },
  {
    trait: 'dependency_change', paths: /(?:package\.json$|pnpm-lock\.yaml$|package-lock\.json$|yarn\.lock$|pyproject\.toml$|requirements|Cargo\.(?:toml|lock)$|go\.(?:mod|sum)$|Gemfile|composer\.(?:json|lock)$)/i,
    obligation: { id: 'dependency-integrity', lens: 'security', question: 'Are manifest, lockfile, install behavior, license policy, and known-risk changes consistent?', preferred_evidence: ['lockfile consistency', 'sandboxed dependency audit', 'package export trace'], priority: 'medium' },
  },
  {
    trait: 'refactor', patch: /(?:\brename\b|\brefactor\b|move(?:d)?\s+(?:to|from)|delete(?:d)?\s+(?:function|class|export))/i,
    obligation: { id: 'refactor-reachability', lens: 'architecture', question: 'Did the refactor preserve behavior while removing every stale caller, dead path, and broken reference?', preferred_evidence: ['reference graph', 'typecheck', 'before/after behavior test'], priority: 'medium' },
  },
  {
    trait: 'error_path', patch: /(?:catch\s*\(|throw\s+|timeout|abort|cancel|finally|cleanup|rollback)/i,
    obligation: { id: 'error-cleanup-contract', lens: 'state_concurrency', question: 'Do failure, timeout, and cancellation paths preserve errors and release resources?', preferred_evidence: ['failure-path test', 'resource trace', 'typed error contract'], priority: 'high' },
  },
  {
    trait: 'concurrency', patch: /(?:Promise\.all|parallel|concurr|mutex|lock|atomic|worker|thread|goroutine|transaction)/i,
    obligation: { id: 'concurrency-ordering', lens: 'state_concurrency', question: 'Can ordering, lock scope, cancellation, or concurrent access violate an invariant?', preferred_evidence: ['barrier-based race test', 'ordering trace', 'bounded concurrent repro'], priority: 'high' },
  },
  {
    trait: 'configuration',
    paths: /(?:^|\/)(?:Dockerfile|docker-compose[^/]*\.ya?ml$|vercel\.json$|wrangler\.toml$|\.github\/workflows\/|terraform\/|\.tf$|helm\/|k8s\/|cloudbuild)/i,
    obligation: {
      id: 'deploy-runtime-wiring',
      lens: 'architecture',
      question: 'Does this change how the program is built, isolated, deployed, or rolled back — not merely an application settings map, env key, or feature flag?',
      preferred_evidence: ['workflow or dry-run validation', 'image or deploy-order trace', 'permission/isolation check'],
      priority: 'medium',
    },
  },
  {
    trait: 'docs_contract', paths: /(?:README|CHANGELOG|(?:^|\/)docs?\/|\.mdx?$|examples?\/)/i,
    obligation: { id: 'docs-executable-contract', lens: 'documentation', question: 'Do commands, examples, routes, and documented contracts match current behavior?', preferred_evidence: ['example execution', 'link/route validation', 'implementation cross-check'], priority: 'medium' },
  },
  {
    trait: 'performance_sensitive', paths: /(?:cache|search|index|query|stream|batch|image|bundle)/i,
    patch: /(?:for await|Promise\.all|cache|memo|batch|stream|findMany|SELECT )/i,
    obligation: { id: 'hot-path-cost', lens: 'performance', question: 'Does the changed hot path add unbounded work, I/O amplification, contention, or cache invalidation risk?', preferred_evidence: ['bounded benchmark', 'query/I-O count', 'complexity trace'], priority: 'medium' },
  },
  {
    trait: 'ui_behavior', paths: /(?:^|\/)(?:app|pages|src)\/(?:components?|views?|screens?|routes?)\/|\.(?:tsx|jsx|vue|svelte)$/i,
    patch: /(?:onClick|onSubmit|useEffect|useState|aria-|role=|navigate\(|router\.|form|dialog|modal)/i,
    obligation: { id: 'ui-observable-behavior', lens: 'test_sufficiency', question: 'Does the changed user flow render, interact, fail, and recover correctly in a real browser?', preferred_evidence: ['Playwright flow', 'accessibility state assertion', 'failure/retry browser probe'], priority: 'medium' },
  },
]

function unique<T>(items: readonly T[]): T[] { return [...new Set(items)] }

function ruleMatches(rule: TraitRule, paths: readonly string[], patch: string): boolean {
  return Boolean(rule.paths?.test(paths.join('\n')) || rule.patch?.test(patch))
}

/**
 * Native, Agent-Kernel-independent risk topology. It names Critique lenses and
 * proof obligations only; legacy agent profile names live behind an Adapter.
 */
export function selectNativeReviewTopology(
  capsule: Pick<ChangeCapsule, 'changed_paths' | 'patch' | 'untracked_files'>,
  options: { depth?: CritiqueDepth; focuses?: ReviewFocus[] } = {},
): NativeReviewTopology {
  const focuses = options.focuses ?? ['general']
  const patch = `${capsule.patch}\n${capsule.untracked_files.map((file) => file.path).join('\n')}`
  const selected = RULES.filter((rule) => ruleMatches(rule, capsule.changed_paths, patch))
  const obligations: NativeEvidenceObligation[] = [{
    id: 'changed-behavior-regression', trait: 'general_behavior', lens: 'correctness',
    question: 'What observable behavior changed, and would a focused regression test fail on the prior implementation?',
    preferred_evidence: ['focused regression test', 'typecheck/lint', 'concrete caller trace'], priority: 'high',
  }, ...selected.map((rule) => ({ trait: rule.trait, ...rule.obligation }))]
  if (!capsule.changed_paths.every((path) => /(?:\.mdx?$|README|CHANGELOG)/i.test(path))) {
    obligations.push({
      id: 'test-coverage-counterfactual', trait: 'general_behavior', lens: 'test_sufficiency',
      question: 'Does existing or new test coverage exercise the changed behavior and fail against the prior implementation?',
      preferred_evidence: ['counterfactual regression test', 'negative-path test', 'changed-area test execution'], priority: 'high',
    })
  }
  if (focuses.includes('security') && !obligations.some((item) => item.lens === 'security')) {
    obligations.push({ id: 'focused-security-probe', trait: 'auth_tenancy', lens: 'security', question: 'What reachable trust boundary or attacker-controlled path changed?', preferred_evidence: ['threat-boundary trace', 'safe local repro'], priority: 'high' })
  }
  if (focuses.includes('performance') && !obligations.some((item) => item.lens === 'performance')) {
    obligations.push({ id: 'focused-performance-probe', trait: 'performance_sensitive', lens: 'performance', question: 'What realistic hot path cost could regress?', preferred_evidence: ['bounded measurement', 'complexity trace'], priority: 'medium' })
  }
  if ((focuses.includes('stress') || focuses.includes('reliability')) && !obligations.some((item) => item.id === 'retry-idempotency')) {
    obligations.push({ id: 'focused-failure-probe', trait: 'retry_queue', lens: 'state_concurrency', question: 'How does the changed behavior respond to repetition, interruption, timeout, and partial failure?', preferred_evidence: ['bounded state-machine probe', 'failure injection'], priority: 'high' })
  }
  return {
    schema_version: 'critique.native-review-topology.v1',
    traits: unique(['general_behavior' as const, ...obligations.map((item) => item.trait)]),
    obligations,
    lenses: unique(obligations.map((item) => item.lens)),
  }
}
