export type WebTrustClass = 'evidence' | 'unverified' | 'none_promoted' | 'verified_repair'

export type WebTrustKind =
  | 'author_chat'
  | 'thinking'
  | 'tool'
  | 'worker'
  | 'sidecar'
  | 'exec'
  | 'terminal'
  | 'named_check'
  | 'review_finding'
  | 'review_none_promoted'
  | 'verified_repair'
  | 'controller_note'

export type ShipGateStep = 'implement' | 'review' | 'repair' | 'ship'
export type ShipGateStatus = 'idle' | 'active' | 'blocked' | 'ready' | 'verified'

export type ShipGateState = {
  steps: ReadonlyArray<{ id: ShipGateStep; label: string; status: ShipGateStatus; detail: string }>
  current: ShipGateStep
  shippable: boolean
}

export const NONE_PROMOTED_COPY =
  'No findings promoted — this is not proof the tree is correct.'

const TRUST_LABEL: Record<WebTrustClass, string> = {
  evidence: 'Evidence',
  unverified: 'Not Evidence',
  none_promoted: 'Not a proof',
  verified_repair: 'Verified repair',
}

const TRUST_HINT: Record<WebTrustClass, string> = {
  evidence: 'Controller output: independent review, named checks, and verified repair are Evidence.',
  unverified: 'Author output is not Evidence. Chat, thinking, tools, workers, sidecar, exec, and terminals are claims.',
  none_promoted: 'No findings promoted — this is not proof the tree is correct.',
  verified_repair: 'A verified repair was applied by the controller. That is Evidence, not author chat.',
}

const KIND_TRUST: Record<WebTrustKind, WebTrustClass> = {
  review_finding: 'evidence',
  named_check: 'evidence',
  controller_note: 'evidence',
  review_none_promoted: 'none_promoted',
  verified_repair: 'verified_repair',
  author_chat: 'unverified',
  thinking: 'unverified',
  tool: 'unverified',
  worker: 'unverified',
  sidecar: 'unverified',
  exec: 'unverified',
  terminal: 'unverified',
}

const STEP_LABEL: Record<ShipGateStep, string> = {
  implement: 'Implement',
  review: 'Review',
  repair: 'Repair',
  ship: 'Ship',
}

export const TRUST_LEGEND: ReadonlyArray<{ trust: WebTrustClass; title: string; body: string }> = [
  { trust: 'evidence', title: TRUST_LABEL.evidence, body: TRUST_HINT.evidence },
  { trust: 'unverified', title: TRUST_LABEL.unverified, body: TRUST_HINT.unverified },
  { trust: 'none_promoted', title: TRUST_LABEL.none_promoted, body: TRUST_HINT.none_promoted },
  { trust: 'verified_repair', title: TRUST_LABEL.verified_repair, body: TRUST_HINT.verified_repair },
]

export function classifyWebTrust(kind: WebTrustKind): WebTrustClass {
  return KIND_TRUST[kind]
}

export function trustLabel(trust: WebTrustClass): string {
  return TRUST_LABEL[trust]
}

export function trustHint(trust: WebTrustClass): string {
  return TRUST_HINT[trust]
}

export function reviewCardTrust(conclusion?: string): WebTrustClass {
  const text = (conclusion ?? '').trim()
  if (!text) return 'unverified'
  if (/\bnone_promoted\b/i.test(text) || /no findings promoted/i.test(text)) return 'none_promoted'
  if (/verified[\s_-]?repair/i.test(text)) return 'verified_repair'
  if (/\bfindings_promoted\b/i.test(text)) return 'evidence'
  if (
    /evidence harness|checkpoint|Repair Portfolio|not a correctness proof|transcript is withheld/i.test(text)
    || /^Verdict:/i.test(text)
    || /\b\/review\b/i.test(text)
  ) {
    return 'evidence'
  }
  return 'unverified'
}

export function deriveShipGate(input: {
  implemented: boolean
  reviewing?: boolean
  repairing?: boolean
  conclusion?: 'findings_promoted' | 'none_promoted' | 'incomplete' | 'failed' | string
  promoted_count?: number
  repaired_verified?: boolean
  shippable?: boolean
  completion_verified?: boolean
  completion_overridden?: boolean
}): ShipGateState {
  const implemented = input.implemented
  const reviewing = input.reviewing === true
  const repairing = input.repairing === true
  const repairedVerified = input.repaired_verified === true
  const conclusion = input.conclusion
  const nonePromoted = conclusion === 'none_promoted'
  const findingsPromoted = conclusion === 'findings_promoted'
  const promotedCount = input.promoted_count ?? 0
  const outstandingPromoted = findingsPromoted && promotedCount > 0 && !repairedVerified
  const completionOverridden = input.completion_overridden === true
  const shippable = input.completion_verified === true
    || completionOverridden
    || (input.shippable === true && !nonePromoted)

  const implement = implemented
    ? { status: 'verified' as const, detail: 'Implemented' }
    : { status: 'active' as const, detail: 'Author is implementing' }

  let reviewStatus: ShipGateStatus = 'idle'
  let reviewDetail = ''
  if (input.completion_verified) {
    reviewStatus = 'verified'
    reviewDetail = 'Review complete; required checks passed'
  } else if (completionOverridden) {
    reviewStatus = 'blocked'
    reviewDetail = 'Completed by explicit user override; verification did not pass'
  } else if (nonePromoted) {
    reviewStatus = 'blocked'
    reviewDetail = NONE_PROMOTED_COPY
  } else if (reviewing) {
    reviewStatus = 'active'
    reviewDetail = 'Review running'
  } else if (conclusion) {
    reviewStatus = conclusion === 'failed' || conclusion === 'incomplete' ? 'blocked' : 'ready'
    reviewDetail = findingsPromoted ? `${promotedCount} promoted` : String(conclusion)
  } else if (implemented) {
    reviewStatus = 'active'
    reviewDetail = 'Ready for review'
  }

  let repairStatus: ShipGateStatus = 'idle'
  let repairDetail = ''
  if (repairing) {
    repairStatus = 'active'
    repairDetail = 'Repairing promoted findings'
  } else if (repairedVerified) {
    repairStatus = 'verified'
    repairDetail = 'Verified repair'
  } else if (findingsPromoted) {
    repairStatus = 'active'
    repairDetail = 'Repair promoted findings'
  }

  let shipStatus: ShipGateStatus = 'idle'
  let shipDetail = ''
  if (shippable) {
    shipStatus = repairedVerified ? 'verified' : 'ready'
    shipDetail = completionOverridden ? 'Shippable by user override' : 'Shippable'
  } else if (repairedVerified && !outstandingPromoted && !nonePromoted) {
    shipStatus = 'ready'
    shipDetail = 'Ready'
  }

  let current: ShipGateStep = 'implement'
  if (shippable) current = 'ship'
  else if (repairing || (findingsPromoted && !repairedVerified)) current = 'repair'
  else if (reviewing || implemented || Boolean(conclusion)) current = 'review'

  return {
    current,
    shippable,
    steps: [
      { id: 'implement', label: STEP_LABEL.implement, ...implement },
      { id: 'review', label: STEP_LABEL.review, status: reviewStatus, detail: reviewDetail },
      { id: 'repair', label: STEP_LABEL.repair, status: repairStatus, detail: repairDetail },
      { id: 'ship', label: STEP_LABEL.ship, status: shipStatus, detail: shipDetail },
    ],
  }
}
