export * from './constants.js'
export * from './agent-protocol.js'
export * from './check-runtime.js'
export * from './repository-intelligence.js'
export * from './review-controller.js'
export * from './review-routing.js'
export * from './repair-controller.js'
export * from './author-controller.js'
export * from './review-lab.js'
export * from './critique-code-harness.js'
export * from './context-pack.js'
export * from './decision-model.js'
export * from './threat-model.js'
export * from './dynamic-proof.js'
export * from './dynamic-proof-driver.js'
export * from './schemas.js'

import { FINISH_EXIT_CODES } from './constants.js'
import type { FinishOutcome, FinishResult, FinishResultV2 } from './schemas.js'

export function exitCodeForOutcome(outcome: FinishOutcome): number {
  // A newer server may send an outcome this build does not know. Returning
  // `undefined` would exit 0 and pass CI, so treat it as an infrastructure error.
  return Object.hasOwn(FINISH_EXIT_CODES, outcome)
    ? FINISH_EXIT_CODES[outcome]
    : FINISH_EXIT_CODES.infrastructure_error
}

export function exitCodeForResult(result: FinishResult | FinishResultV2): number {
  if (!result.outcome) return 5
  return exitCodeForOutcome(result.outcome)
}
