import { z } from 'zod'

import { critiqueDigestSchema, stateRefSchema } from './agent-protocol.js'

const boundedText = (max: number) => z.string().trim().min(1).max(max)
const relativePathSchema = z.string().trim().min(1).max(1_024).refine(
  (value) => !value.includes('\0')
    && !value.includes('\r')
    && !value.includes('\n')
    && !value.startsWith('/')
    && !value.startsWith('\\')
    && !/^[A-Za-z]:[\\/]/.test(value)
    && !value.split(/[\\/]/).includes('..'),
  'Expected a repository-relative path without parent traversal.',
)
export const checkRelativePathSchema = relativePathSchema
const safeArgumentSchema = z.string().min(1).max(2_000).refine(
  (value) => !value.includes('\0') && !value.includes('\r') && !value.includes('\n'),
  'Arguments cannot contain NUL or newline characters.',
)

export const checkCapabilityIdSchema = z.enum([
  'search.literal',
  'search.structural',
  'scan.secrets',
  'scan.dependencies',
  'scan.static',
  'scan.dataflow',
  'scan.codeql',
  'typecheck.native',
  'lint.native',
  'lint.shell',
  'test.focused',
  'test.project',
  'reference.trace',
  'architecture.dependencies',
  'contract.openapi',
  'contract.protobuf',
  'contract.graphql',
  'browser.test',
  'browser.probe',
  'coverage.changed',
  'mutation.changed',
  'performance.benchmark',
  'proof.property',
  'docs.check',
])

export const checkOperationSchema = z.enum([
  'query',
  'scan',
  'run',
  'reproduce',
  'compare',
  'measure',
])

export const checkBudgetClassSchema = z.enum(['metadata', 'light', 'focused', 'deep'])

const checkSourceRegionSchema = z.object({
  path: relativePathSchema,
  start_line: z.number().int().positive(),
  end_line: z.number().int().positive(),
}).strict().refine((value) => value.end_line >= value.start_line, {
  message: 'Source region end line cannot precede its start line.', path: ['end_line'],
})

export const checkRequestTargetSchema = z.object({
  paths: z.array(relativePathSchema).max(500).default([]),
  regions: z.array(checkSourceRegionSchema).max(500).default([]),
  symbols: z.array(boundedText(512)).max(200).default([]),
  test_ids: z.array(boundedText(1_024)).max(100).default([]),
  contract_ids: z.array(boundedText(512)).max(100).default([]),
  query: boundedText(4_000).optional(),
}).strict().default({}).superRefine((value, context) => {
  const paths = new Set(value.paths)
  for (const [index, region] of value.regions.entries()) {
    if (!paths.has(region.path)) {
      context.addIssue({
        code: z.ZodIssueCode.custom, path: ['regions', index, 'path'],
        message: 'Source region paths must also appear in target paths.',
      })
    }
  }
})

export const checkRequestSchema = z.object({
  schema_version: z.literal('critique.check-request.v1'),
  request_id: z.string().regex(/^chkreq_[A-Za-z0-9_-]{1,128}$/),
  capability: checkCapabilityIdSchema,
  operation: checkOperationSchema,
  target: checkRequestTargetSchema,
  purpose: boundedText(2_000),
  expected_observation: boundedText(2_000).optional(),
  budget_class: checkBudgetClassSchema.default('focused'),
}).strict()

export const checkResourceEnvelopeSchema = z.object({
  wall_timeout_ms: z.number().int().min(100).max(3_600_000),
  cpu_time_ms: z.number().int().min(100).max(3_600_000),
  memory_mb: z.number().int().min(32).max(131_072),
  process_limit: z.number().int().min(1).max(4_096),
  open_file_limit: z.number().int().min(16).max(1_048_576),
  output_bytes: z.number().int().min(1_024).max(1_000_000_000),
  artifact_bytes: z.number().int().min(0).max(10_000_000_000),
}).strict()

export const checkArtifactCaptureSchema = z.object({
  files: z.array(z.object({
    path: relativePathSchema,
    media_type: boundedText(255),
    required: z.boolean().default(true),
    max_bytes: z.number().int().min(1).max(1_000_000_000),
  }).strict()).max(100).default([]),
}).strict().default({ files: [] }).superRefine((value, context) => {
  const paths = value.files.map((file) => file.path)
  if (new Set(paths).size !== paths.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['files'], message: 'Artifact capture paths must be unique.' })
  }
})

export const checkNetworkPolicySchema = z.object({
  mode: z.enum(['disabled', 'localhost_only', 'restricted']),
  allowed_hosts: z.array(boundedText(253)).max(100).default([]),
}).strict().superRefine((value, context) => {
  if (value.mode === 'restricted' && value.allowed_hosts.length === 0) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['allowed_hosts'],
      message: 'Restricted network policy requires at least one allowed host.',
    })
  }
  if (value.mode !== 'restricted' && value.allowed_hosts.length > 0) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['allowed_hosts'],
      message: 'Allowed hosts are valid only for restricted network policy.',
    })
  }
})

export const checkWritePolicySchema = z.object({
  mode: z.enum(['none', 'temporary_only', 'workspace_scoped']),
  allowed_paths: z.array(relativePathSchema).max(100).default([]),
}).strict().superRefine((value, context) => {
  if (value.mode === 'workspace_scoped' && value.allowed_paths.length === 0) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['allowed_paths'],
      message: 'Workspace-scoped writes require at least one allowed path.',
    })
  }
  if (value.mode !== 'workspace_scoped' && value.allowed_paths.length > 0) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['allowed_paths'],
      message: 'Allowed paths are valid only for workspace-scoped writes.',
    })
  }
})

export const checkEnvironmentSchema = z.record(
  z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'Environment keys must be POSIX identifiers.'),
  z.string().min(1).max(4_096).refine(
    (value) => !value.includes('\0') && !value.includes('\r') && !value.includes('\n'),
    'Environment values cannot contain NUL or newline characters.',
  ),
).superRefine((value, context) => {
  if (Object.keys(value).length > 32) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Resolved Checks may bind at most 32 environment variables.',
    })
  }
}).default({})

export const checkParserIdSchema = z.enum([
  'exit-code.v1',
  'json.v1',
  'critique-observations-json.v1',
  'ripgrep-json.v1',
  'ast-grep-json.v1',
  'buf-breaking-json.v1',
  'contract-state.v1',
  'dependency-cruiser-json.v1',
  'graphql-inspector-json.v1',
  'sarif.v2.1.0',
  'gitleaks-json.v1',
  'shellcheck-json.v1',
  'junit.v1',
  'lcov.v1',
  'attested-lcov.v1',
  'coverage-py-json.v1',
  'go-coverprofile.v1',
  'mutation-testing-report.v2',
  'playwright-json.v1',
  'browser-probe-json.v1',
  'hyperfine-json.v1',
])

export const checkEvidencePolicyIdSchema = z.enum([
  'context-only.v1',
  'static-observation.v1',
  'structural-trace.v1',
  'behavioral-reproduction.v1',
  'controlled-before-after.v1',
  'falsification-resistant.v1',
])

export const checkProofSemanticsSchema = z.enum([
  'context_only',
  'diagnostic_findings',
  'structural_presence',
  'repository_test',
  'reproduction_probe',
  'contract_break',
  'coverage_threshold',
  'mutation_survivors',
  'benchmark_regression',
])

export const toolProvenanceSchema = z.object({
  tool_id: boundedText(128),
  version: boundedText(255),
  binary_digest: critiqueDigestSchema,
  source: z.enum(['repository_pinned', 'critique_managed', 'user_installed']),
  license_class: z.enum(['permissive', 'copyleft_reviewed', 'licensed_optional', 'customer_supplied']),
}).strict()

export const managedToolPlatformSchema = z.enum(['linux', 'darwin'])
export const managedToolArchitectureSchema = z.enum(['x64', 'arm64'])

export const managedToolArtifactSchema = z.object({
  artifact_id: z.string().regex(/^toolart_[a-f0-9]{24}$/),
  tool_id: boundedText(128),
  version: boundedText(255),
  platform: managedToolPlatformSchema,
  architecture: managedToolArchitectureSchema,
  kind: z.literal('executable'),
  artifact_ref: boundedText(2_000),
  artifact_digest: critiqueDigestSchema,
  binary_digest: critiqueDigestSchema,
  size_bytes: z.number().int().positive().max(2 * 1024 * 1024 * 1024),
  executable_name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/),
  license_class: toolProvenanceSchema.shape.license_class,
  capabilities: z.array(checkCapabilityIdSchema).min(1).max(50),
}).strict().superRefine((value, context) => {
  if (value.kind === 'executable' && value.artifact_digest !== value.binary_digest) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['artifact_digest'], message: 'Direct executable artifact and binary digests must match.' })
  }
  if (new Set(value.capabilities).size !== value.capabilities.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['capabilities'], message: 'Managed tool capabilities must be unique.' })
  }
})

export const managedToolLockManifestSchema = z.object({
  schema_version: z.literal('critique.managed-tool-lock.v1'),
  manifest_version: z.number().int().positive(),
  artifacts: z.array(managedToolArtifactSchema).max(1_000),
  generated_at: z.string().datetime(),
  expires_at: z.string().datetime(),
  manifest_digest: critiqueDigestSchema,
  signing: z.object({
    algorithm: z.literal('ed25519'),
    key_id: z.string().regex(/^key_[A-Za-z0-9_-]{1,128}$/),
    signature_base64: z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/).max(1_024),
  }).strict(),
}).strict().superRefine((value, context) => {
  const identities = value.artifacts.map((item) => `${item.tool_id}:${item.platform}:${item.architecture}`)
  if (new Set(identities).size !== identities.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['artifacts'], message: 'A lock manifest may select only one tool version per platform and architecture.' })
  }
  if (Date.parse(value.expires_at) <= Date.parse(value.generated_at)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['expires_at'], message: 'Managed tool lock expiry must follow generation time.' })
  }
})

export const managedDependencyArtifactSchema = z.object({
  artifact_id: z.string().regex(/^depart_[a-f0-9]{24}$/),
  kind: z.enum(['rules', 'database', 'config', 'runtime']),
  version: boundedText(255),
  artifact_ref: boundedText(2_000),
  digest: critiqueDigestSchema,
  size_bytes: z.number().int().positive().max(2 * 1024 * 1024 * 1024),
  file_name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/),
  license_class: toolProvenanceSchema.shape.license_class,
  capabilities: z.array(checkCapabilityIdSchema).min(1).max(50),
}).strict().superRefine((value, context) => {
  if (new Set(value.capabilities).size !== value.capabilities.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['capabilities'], message: 'Managed dependency capabilities must be unique.' })
  }
})

export const managedDependencyLockManifestSchema = z.object({
  schema_version: z.literal('critique.managed-dependency-lock.v1'),
  manifest_version: z.number().int().positive(),
  artifacts: z.array(managedDependencyArtifactSchema).max(2_000),
  generated_at: z.string().datetime(),
  expires_at: z.string().datetime(),
  manifest_digest: critiqueDigestSchema,
  signing: z.object({
    algorithm: z.literal('ed25519'),
    key_id: z.string().regex(/^key_[A-Za-z0-9_-]{1,128}$/),
    signature_base64: z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/).max(1_024),
  }).strict(),
}).strict().superRefine((value, context) => {
  const identities = value.artifacts.map((item) => item.artifact_id)
  if (new Set(identities).size !== identities.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['artifacts'], message: 'Managed dependency artifact identities must be unique.' })
  }
  if (Date.parse(value.expires_at) <= Date.parse(value.generated_at)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['expires_at'], message: 'Managed dependency lock expiry must follow generation time.' })
  }
})

export const checkExecutionDependencySchema = z.object({
  dependency_id: z.string().regex(/^dep_[a-f0-9]{24}$/),
  kind: z.enum(['rules', 'database', 'config', 'runtime']),
  path: safeArgumentSchema.refine((value) => value.startsWith('/'), 'Execution dependency path must be absolute.'),
  version: boundedText(255),
  digest: critiqueDigestSchema,
}).strict()

export const resolvedCheckSchema = z.object({
  schema_version: z.literal('critique.resolved-check.v1'),
  check_id: z.string().regex(/^chk_[A-Za-z0-9_-]{1,128}$/),
  request: checkRequestSchema,
  executable: safeArgumentSchema,
  args: z.array(safeArgumentSchema).max(256),
  cwd: relativePathSchema,
  state: stateRefSchema,
  tool: toolProvenanceSchema,
  dependencies: z.array(checkExecutionDependencySchema).max(50).default([]),
  environment: checkEnvironmentSchema,
  resources: checkResourceEnvelopeSchema,
  artifact_capture: checkArtifactCaptureSchema,
  network: checkNetworkPolicySchema,
  writes: checkWritePolicySchema,
  parser: checkParserIdSchema,
  evidence_policy: checkEvidencePolicyIdSchema,
  proof_semantics: checkProofSemanticsSchema,
  relevant_paths: z.array(relativePathSchema).max(1_000).default([]),
  selection_source: z.enum(['repository_script', 'repository_tool', 'critique_managed', 'explicit_policy']),
}).strict().superRefine((value, context) => {
  const dependencyIds = value.dependencies.map((item) => item.dependency_id)
  if (new Set(dependencyIds).size !== dependencyIds.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['dependencies'], message: 'Resolved Check dependency identities must be unique.' })
  }
  if (value.artifact_capture.files.length > 0 && value.writes.mode === 'none') {
    context.addIssue({
      code: z.ZodIssueCode.custom, path: ['writes', 'mode'],
      message: 'Artifact-producing checks require a temporary or workspace-scoped write policy.',
    })
  }
})

export const checkExecutionStatusSchema = z.enum([
  'completed',
  'wall_timeout',
  'cpu_limit',
  'memory_limit',
  'process_limit',
  'output_limit',
  'artifact_limit',
  'policy_denied',
  'capability_unavailable',
  'tool_error',
  'parser_error',
  'state_mismatch',
])

export const checkResourceEnforcementSchema = z.enum(['enforced', 'best_effort', 'unsupported'])

export const checkRunnerAttestationSchema = z.object({
  isolation: z.enum(['process', 'sandbox', 'cgroup_v2']),
  workspace_state_digest: critiqueDigestSchema,
  tool_binary_digest: critiqueDigestSchema,
  dependency_digests: z.record(z.string().regex(/^dep_[a-f0-9]{24}$/), critiqueDigestSchema).default({}),
  network: z.enum(['enforced', 'workspace_enforced', 'unsupported']),
  writes: z.enum(['enforced', 'workspace_enforced', 'unsupported']),
  resources: z.object({
    wall_timeout: checkResourceEnforcementSchema,
    cpu_time: checkResourceEnforcementSchema,
    memory: checkResourceEnforcementSchema,
    process_count: checkResourceEnforcementSchema,
    open_files: checkResourceEnforcementSchema,
    output_bytes: checkResourceEnforcementSchema,
    artifact_bytes: checkResourceEnforcementSchema,
  }).strict(),
}).strict()

export const checkExecutionResultSchema = z.object({
  schema_version: z.literal('critique.check-result.v1'),
  check_id: z.string().regex(/^chk_[A-Za-z0-9_-]{1,128}$/),
  status: checkExecutionStatusSchema,
  exit_code: z.number().int().optional(),
  signal: boundedText(64).optional(),
  duration_ms: z.number().int().nonnegative(),
  stdout_digest: critiqueDigestSchema,
  stderr_digest: critiqueDigestSchema,
  output_summary: z.string().trim().max(8_000).default(''),
  state: stateRefSchema,
  attestation: checkRunnerAttestationSchema,
  artifacts: z.array(z.object({
    path: relativePathSchema,
    digest: critiqueDigestSchema,
    bytes: z.number().int().nonnegative(),
    media_type: boundedText(255).optional(),
  }).strict()).max(100).default([]),
}).strict().superRefine((value, context) => {
  if (value.status === 'completed' && value.exit_code === undefined) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['exit_code'],
      message: 'Completed checks require an exit code.',
    })
  }
  const workspaceStateMatches = value.state.tree_digest === value.attestation.workspace_state_digest
  if (!workspaceStateMatches && value.status !== 'state_mismatch') {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['attestation', 'workspace_state_digest'],
      message: 'A mismatched runner workspace attestation requires state_mismatch status.',
    })
  }
  if (workspaceStateMatches && value.status === 'state_mismatch') {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['status'],
      message: 'state_mismatch requires a runner workspace digest different from the expected result state.',
    })
  }
})

export const observationSeveritySchema = z.enum(['info', 'warning', 'error', 'critical'])

export const toolObservationSchema = z.object({
  schema_version: z.literal('critique.tool-observation.v1'),
  observation_id: z.string().regex(/^obs_[A-Za-z0-9_-]{1,128}$/),
  check_id: z.string().regex(/^chk_[A-Za-z0-9_-]{1,128}$/),
  kind: z.enum([
    'diagnostic',
    'secret',
    'vulnerability',
    'contract_change',
    'test_result',
    'coverage',
    'mutation',
    'benchmark',
    'reference',
    'execution',
  ]),
  rule_id: boundedText(512).optional(),
  severity: observationSeveritySchema,
  message: boundedText(8_000),
  path: relativePathSchema.optional(),
  start_line: z.number().int().min(1).optional(),
  end_line: z.number().int().min(1).optional(),
  fingerprint: critiqueDigestSchema,
  metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).default({}),
}).strict().superRefine((value, context) => {
  if (value.start_line && value.end_line && value.end_line < value.start_line) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['end_line'],
      message: 'Observation end line cannot precede its start line.',
    })
  }
})

export const baselineDispositionSchema = z.enum([
  'introduced',
  'resolved',
  'pre_existing',
  'worsened',
  'moved_or_uncertain',
])

export const evidenceStrengthSchema = z.enum([
  'E0_ASSERTION',
  'E1_STATIC_OBSERVATION',
  'E2_STRUCTURAL_TRACE',
  'E3_BEHAVIORAL_REPRODUCTION',
  'E4_CONTROLLED_BEFORE_AFTER',
  'E5_FALSIFICATION_RESISTANT',
])

export const observationDeltaSchema = z.object({
  schema_version: z.literal('critique.observation-delta.v1'),
  disposition: baselineDispositionSchema,
  fingerprint: critiqueDigestSchema,
  baseline: toolObservationSchema.optional(),
  candidate: toolObservationSchema.optional(),
  reason: boundedText(2_000),
}).strict().superRefine((value, context) => {
  if (!value.baseline && !value.candidate) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['baseline'],
      message: 'An observation delta requires a baseline or candidate observation.',
    })
  }
  if (value.disposition === 'introduced' && (!value.candidate || value.baseline)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['disposition'], message: 'Introduced observations exist only in the candidate.' })
  }
  if (value.disposition === 'resolved' && (!value.baseline || value.candidate)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['disposition'], message: 'Resolved observations exist only in the baseline.' })
  }
  if (['pre_existing', 'worsened', 'moved_or_uncertain'].includes(value.disposition) && (!value.baseline || !value.candidate)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['disposition'], message: 'Paired dispositions require baseline and candidate observations.' })
  }
})

const differentialCheckSideSchema = z.object({
  state: stateRefSchema,
  result: checkExecutionResultSchema,
  proof_semantics: checkProofSemanticsSchema,
  assessment: z.object({
    binding: z.enum(['valid', 'invalid']),
    evidence_eligible: z.boolean(),
    maximum_strength: evidenceStrengthSchema,
    limitations: z.array(boundedText(2_000)).max(50),
  }).strict(),
  observations: z.array(toolObservationSchema).max(100_000),
}).strict().superRefine((value, context) => {
  if (value.result.state.tree_digest !== value.state.tree_digest
    || value.result.attestation.workspace_state_digest !== value.state.tree_digest) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['result', 'state'], message: 'Differential side Result must bind its declared repository state.' })
  }
  if (value.observations.some((item) => item.check_id !== value.result.check_id)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['observations'], message: 'Differential side Observations must belong to its resolved Check.' })
  }
})

export const differentialCheckRecordSchema = z.object({
  schema_version: z.literal('critique.differential-check.v1'),
  differential_id: z.string().regex(/^diffchk_[a-f0-9]{24}$/),
  request: checkRequestSchema,
  status: z.enum(['compared', 'inconclusive']),
  baseline: differentialCheckSideSchema,
  candidate: differentialCheckSideSchema,
  deltas: z.array(observationDeltaSchema).max(200_000),
  limitations: z.array(boundedText(2_000)).max(100),
  completed_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  if (value.baseline.state.tree_digest === value.candidate.state.tree_digest) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['candidate', 'state'], message: 'Differential Check requires distinct baseline and candidate states.' })
  }
  if (value.status === 'compared' && value.deltas.length === 0
    && value.baseline.observations.length + value.candidate.observations.length > 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['deltas'], message: 'Compared Differential Checks must account for every non-empty Observation set.' })
  }
  if (value.status === 'inconclusive' && (value.deltas.length > 0 || value.limitations.length === 0)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['status'], message: 'Inconclusive Differential Checks require limitations and cannot claim deltas.' })
  }
  if (value.status === 'compared' && value.baseline.proof_semantics !== value.candidate.proof_semantics) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['candidate', 'proof_semantics'], message: 'Compared sides require identical proof semantics.' })
  }
})

export const findingProofStateSchema = z.enum(['PROVEN', 'SUPPORTED', 'HYPOTHESIS', 'REFUTED', 'STALE'])

export const egressArtifactKindSchema = z.enum([
  'change_patch',
  'source_context',
  'tool_output',
  'observation',
  'repair_patch',
  'replay_artifact',
  'model_prompt',
  'model_response',
])

export const egressSecretFindingSchema = z.object({
  finding_id: z.string().regex(/^sec_[A-Za-z0-9_-]{1,128}$/),
  fingerprint: critiqueDigestSchema,
  rule_id: boundedText(255),
  category: z.enum(['credential', 'private_key', 'connection_string', 'token', 'generic_secret']),
  path: relativePathSchema.optional(),
  start_line: z.number().int().min(1).optional(),
}).strict()

export const egressDecisionSchema = z.object({
  schema_version: z.literal('critique.egress-decision.v1'),
  decision_id: z.string().regex(/^egr_[A-Za-z0-9_-]{1,128}$/),
  artifact_kind: egressArtifactKindSchema,
  path: relativePathSchema.optional(),
  policy: z.enum(['block', 'redact']),
  outcome: z.enum(['allowed', 'redacted', 'blocked', 'scanner_error', 'limit_exceeded']),
  input_digest: critiqueDigestSchema,
  output_digest: critiqueDigestSchema.optional(),
  input_bytes: z.number().int().nonnegative(),
  output_bytes: z.number().int().nonnegative().optional(),
  scanner: toolProvenanceSchema,
  finding_count: z.number().int().nonnegative(),
  findings: z.array(egressSecretFindingSchema).max(500).default([]),
  limitations: z.array(boundedText(2_000)).max(20).default([]),
  decided_at: z.string().datetime(),
}).strict().superRefine((value, context) => {
  const released = value.outcome === 'allowed' || value.outcome === 'redacted'
  if (released && (!value.output_digest || value.output_bytes === undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['output_digest'], message: 'Released egress requires output digest and byte count.' })
  }
  if (!released && (value.output_digest || value.output_bytes !== undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['output_digest'], message: 'Blocked egress cannot claim released output.' })
  }
  if (value.outcome === 'allowed' && value.input_digest !== value.output_digest) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['output_digest'], message: 'Allowed clean egress must preserve the input digest.' })
  }
  if (value.outcome === 'redacted' && (value.finding_count === 0 || value.input_digest === value.output_digest)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['outcome'], message: 'Redacted egress requires findings and changed output.' })
  }
  if (value.finding_count !== value.findings.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['finding_count'], message: 'Egress finding count must match normalized findings.' })
  }
})

export const repositoryProjectCapabilitySchema = z.object({
  project_id: boundedText(255),
  root: relativePathSchema,
  languages: z.array(boundedText(64)).max(32).default([]),
  package_manager: boundedText(64).optional(),
  configured_capabilities: z.array(checkCapabilityIdSchema).max(100).default([]),
}).strict()

export const capabilityManifestSchema = z.object({
  schema_version: z.literal('critique.capability-manifest.v1'),
  repository_state: stateRefSchema,
  manifest_digest: critiqueDigestSchema,
  projects: z.array(repositoryProjectCapabilitySchema).max(1_000),
  available_capabilities: z.array(checkCapabilityIdSchema).max(100),
  unavailable_capabilities: z.array(z.object({
    capability: checkCapabilityIdSchema,
    project_id: boundedText(255).optional(),
    variant_id: boundedText(64).optional(),
    reason: boundedText(2_000),
  }).strict()).max(100).default([]),
  tool_manifest_digest: critiqueDigestSchema.optional(),
  dependency_manifest_digest: critiqueDigestSchema.optional(),
  discovered_at: z.string().datetime(),
}).strict()

export type CheckCapabilityId = z.infer<typeof checkCapabilityIdSchema>
export type CheckOperation = z.infer<typeof checkOperationSchema>
export type CheckBudgetClass = z.infer<typeof checkBudgetClassSchema>
export type CheckRequest = z.infer<typeof checkRequestSchema>
export type CheckResourceEnvelope = z.infer<typeof checkResourceEnvelopeSchema>
export type CheckArtifactCapture = z.infer<typeof checkArtifactCaptureSchema>
export type CheckNetworkPolicy = z.infer<typeof checkNetworkPolicySchema>
export type CheckWritePolicy = z.infer<typeof checkWritePolicySchema>
export type CheckEnvironment = z.infer<typeof checkEnvironmentSchema>
export type CheckParserId = z.infer<typeof checkParserIdSchema>
export type CheckEvidencePolicyId = z.infer<typeof checkEvidencePolicyIdSchema>
export type CheckProofSemantics = z.infer<typeof checkProofSemanticsSchema>
export type ToolProvenance = z.infer<typeof toolProvenanceSchema>
export type ManagedToolPlatform = z.infer<typeof managedToolPlatformSchema>
export type ManagedToolArchitecture = z.infer<typeof managedToolArchitectureSchema>
export type ManagedToolArtifact = z.infer<typeof managedToolArtifactSchema>
export type ManagedToolLockManifest = z.infer<typeof managedToolLockManifestSchema>
export type ManagedDependencyArtifact = z.infer<typeof managedDependencyArtifactSchema>
export type ManagedDependencyLockManifest = z.infer<typeof managedDependencyLockManifestSchema>
export type CheckExecutionDependency = z.infer<typeof checkExecutionDependencySchema>
export type ResolvedCheck = z.infer<typeof resolvedCheckSchema>
export type CheckExecutionStatus = z.infer<typeof checkExecutionStatusSchema>
export type CheckRunnerAttestation = z.infer<typeof checkRunnerAttestationSchema>
export type CheckExecutionResult = z.infer<typeof checkExecutionResultSchema>
export type ToolObservation = z.infer<typeof toolObservationSchema>
export type BaselineDisposition = z.infer<typeof baselineDispositionSchema>
export type ObservationDelta = z.infer<typeof observationDeltaSchema>
export type DifferentialCheckRecord = z.infer<typeof differentialCheckRecordSchema>
export type EvidenceStrength = z.infer<typeof evidenceStrengthSchema>
export type FindingProofState = z.infer<typeof findingProofStateSchema>
export type EgressArtifactKind = z.infer<typeof egressArtifactKindSchema>
export type EgressSecretFinding = z.infer<typeof egressSecretFindingSchema>
export type EgressDecision = z.infer<typeof egressDecisionSchema>
export type CapabilityManifest = z.infer<typeof capabilityManifestSchema>
export type RepositoryProjectCapability = z.infer<typeof repositoryProjectCapabilitySchema>
