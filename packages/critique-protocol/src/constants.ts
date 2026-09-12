export const FINISH_RESULT_SCHEMA_VERSION = 'finish.v1' as const
export const FINISH_COMMAND_SCHEMA_VERSION = 'finish.command.v1' as const
export const FINISH_PROOF_SCHEMA_VERSION = 'finish.proof.v1' as const
export const REPAIR_PACKAGE_SCHEMA_VERSION = 'finish.repair-pack.v1' as const
export const CRITIQUE_REQUEST_SCHEMA_VERSION = 'critique.request.v1' as const
export const CRITIQUE_HANDOFF_SCHEMA_VERSION = 'critique.handoff.v1' as const
export const CRITIQUE_EVENT_SCHEMA_VERSION = 'critique.event.v1' as const
export const COMPLETION_PROOF_SCHEMA_VERSION = 'completion.v1' as const

export const FINISH_EXIT_CODES = {
  verified: 0,
  no_proven_defect: 0,
  repaired_verified: 0,
  partially_repaired: 3,
  repair_rejected: 4,
  repair_ready: 2,
  decision_required: 3,
  unverified: 4,
  infrastructure_error: 5,
} as const
