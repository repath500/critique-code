export type CritiqueFeatureFlags = {
  protocol_v1: boolean
  handoff_v1: boolean
  evidence_v1: boolean
  live_events_v1: boolean
  specialists_v1: boolean
  workspace_pool_v1: boolean
  daemon_v1: boolean
  assets_v1: boolean
  cloud_snapshots_v1: boolean
  cloud_confirmation_v1: boolean
  /** Decision-model triage of candidate findings. Opt-in; shadow unless mode says active. */
  decision_triage_v1: boolean
  /** ScaleDown toolcall routing of checks/lenses. Opt-in; shadow unless mode says active. */
  toolcall_routing_v1: boolean
  /** SCIP exact code graph candidates in the context pack. Opt-in. */
  scip_v1: boolean
  /** Hybrid (BM25 + optional semantic) retrieval in the context pack. Opt-in. */
  semantic_retrieval_v1: boolean
  /** Cloud dynamic-proof recipes (mutation/property/browser). Opt-in, deep profile only. */
  dynamic_proof_v1: boolean
  /** CodeQL SARIF capability. Opt-in, deep profile only, licence-gated. */
  codeql_v1: boolean
}

export type DecisionBackedMode = 'shadow' | 'active'

/**
 * Rollout mode for a decision-backed feature. Unset/invalid means `shadow`:
 * scores/proposals are recorded but never change the result. `active` lets
 * the (demote/merge-only) or bounded-routing logic take effect.
 */
export function readDecisionBackedMode(value: string | undefined): DecisionBackedMode {
  return value?.trim().toLowerCase() === 'active' ? 'active' : 'shadow'
}

function enabled(value: string | undefined): boolean {
  return value === '1' || value?.toLowerCase() === 'true'
}

/** On unless explicitly disabled with 0 or false. */
function enabledByDefault(value: string | undefined): boolean {
  return value !== '0' && value?.toLowerCase() !== 'false'
}

export function readCritiqueFeatureFlags(environment: NodeJS.ProcessEnv = process.env): CritiqueFeatureFlags {
  return {
    protocol_v1: enabled(environment.CRITIQUE_PROTOCOL_V1),
    handoff_v1: enabled(environment.CRITIQUE_HANDOFF_V1),
    // Pre-model deterministic evidence (standard/paranoid depths; see
    // shouldRunPreModelDeterministicEvidence). Opt-in during staged rollout.
    evidence_v1: enabled(environment.CRITIQUE_EVIDENCE_V1),
    live_events_v1: enabled(environment.CRITIQUE_LIVE_EVENTS_V1),
    specialists_v1: enabled(environment.CRITIQUE_SPECIALISTS_V1),
    // Copy-on-write worktrees avoid a full `git clone --no-hardlinks` per stage.
    workspace_pool_v1: enabledByDefault(environment.CRITIQUE_WORKSPACE_POOL_V1),
    daemon_v1: enabled(environment.CRITIQUE_DAEMON_V1),
    assets_v1: enabled(environment.CRITIQUE_ASSETS_V1),
    // Snapshot-first provisioning (see shouldUseCloudSnapshots). Opt-in during
    // staged rollout; off keeps the per-stage archive-upload path.
    cloud_snapshots_v1: enabled(environment.CRITIQUE_CLOUD_SNAPSHOTS_V1),
    // Per-finding cloud confirmation (one credential-free sandbox per
    // executable-grade critic defect, with a base-tree baseline). Opt-in.
    cloud_confirmation_v1: enabled(environment.CRITIQUE_CLOUD_CONFIRMATION_V1),
    // Decision-model triage (see lib/finish/decision/decision-triage.ts).
    // Opt-in; mode via CRITIQUE_DECISION_TRIAGE_MODE (default shadow).
    decision_triage_v1: enabled(environment.CRITIQUE_DECISION_TRIAGE_V1),
    // ScaleDown toolcall routing (see lib/finish/decision/toolcall-dispatcher.ts).
    // Opt-in; mode via CRITIQUE_TOOLCALL_ROUTING_MODE (default shadow).
    toolcall_routing_v1: enabled(environment.CRITIQUE_TOOLCALL_ROUTING_V1),
    // Deep-evidence layer. Every component also takes an explicit options
    // object ({ scip?: boolean }, ...); these env flags are the fallback
    // opt-in when the caller does not pass one. All default off: customer
    // code never leaves the box and no paid tool runs unless opted in.
    scip_v1: enabled(environment.CRITIQUE_SCIP_V1),
    semantic_retrieval_v1: enabled(environment.CRITIQUE_SEMANTIC_RETRIEVAL_V1),
    dynamic_proof_v1: enabled(environment.CRITIQUE_DYNAMIC_PROOF_V1),
    codeql_v1: enabled(environment.CRITIQUE_CODEQL_V1),
  }
}

export type CritiqueFeatureFlagsWithModes = CritiqueFeatureFlags & {
  decision_triage_mode: DecisionBackedMode
  toolcall_routing_mode: DecisionBackedMode
}

export function readCritiqueFeatureFlagsWithModes(
  environment: NodeJS.ProcessEnv = process.env,
): CritiqueFeatureFlagsWithModes {
  return {
    ...readCritiqueFeatureFlags(environment),
    decision_triage_mode: readDecisionBackedMode(environment.CRITIQUE_DECISION_TRIAGE_MODE),
    toolcall_routing_mode: readDecisionBackedMode(environment.CRITIQUE_TOOLCALL_ROUTING_MODE),
  }
}

/** Explicit per-component options; entitlement booleans wire in here. */
export type DeepEvidenceOptions = {
  scip?: boolean
  semanticRetrieval?: boolean
  dynamicProof?: boolean
  codeql?: boolean
}

/**
 * Resolve deep-evidence options: an explicit boolean always wins, otherwise
 * fall back to the component's env flag. Defaults are false.
 */
export function resolveDeepEvidenceOptions(
  flags: Pick<CritiqueFeatureFlags, 'scip_v1' | 'semantic_retrieval_v1' | 'dynamic_proof_v1' | 'codeql_v1'>,
  options: DeepEvidenceOptions = {},
): Required<DeepEvidenceOptions> {
  return {
    scip: options.scip ?? flags.scip_v1,
    semanticRetrieval: options.semanticRetrieval ?? flags.semantic_retrieval_v1,
    dynamicProof: options.dynamicProof ?? flags.dynamic_proof_v1,
    codeql: options.codeql ?? flags.codeql_v1,
  }
}

/**
 * Dynamic proof and CodeQL are expensive: they run only on the deepest
 * review profile (`paranoid` is the repo's deep profile) when enabled.
 */
export function shouldRunDeepEvidence(flags: Pick<CritiqueFeatureFlags, 'dynamic_proof_v1' | 'codeql_v1'>, depth: string, options: DeepEvidenceOptions = {}): { dynamicProof: boolean; codeql: boolean } {
  const isDeep = depth === 'paranoid' || depth === 'deep'
  const resolved = resolveDeepEvidenceOptions({ scip_v1: false, semantic_retrieval_v1: false, dynamic_proof_v1: flags.dynamic_proof_v1, codeql_v1: flags.codeql_v1 }, options)
  return {
    dynamicProof: isDeep && resolved.dynamicProof,
    codeql: isDeep && resolved.codeql,
  }
}

/**
 * Snapshot-first provisioning runs whenever the flag is on and a
 * snapshot pool store + Boat key are configured. Any failure to acquire a
 * snapshot falls back to the legacy per-stage upload path at the call site.
 */
export function shouldUseCloudSnapshots(
  flags: Pick<CritiqueFeatureFlags, 'cloud_snapshots_v1'>,
  input: { boatApiKeyConfigured: boolean; poolStoreConfigured?: boolean },
): boolean {
  return flags.cloud_snapshots_v1 && input.boatApiKeyConfigured && (input.poolStoreConfigured ?? true)
}

/** Pre-model deterministic evidence runs at standard/paranoid depth when enabled. */
export function shouldRunPreModelDeterministicEvidence(
  flags: Pick<CritiqueFeatureFlags, 'evidence_v1'>,
  depth: string,
): boolean {
  return flags.evidence_v1 && depth !== 'quick'
}
