/** exec_approval is canonical; autonomy is a compatibility/UI projection. */
export type ApprovalPolicy = 'prompt' | 'always'
export function resolveApprovalPolicy(settings?: { exec_approval?: ApprovalPolicy; autonomy?: 'ask' | 'auto' }): ApprovalPolicy {
  // Conflicting legacy settings resolve to the least permissive policy.
  if (settings?.exec_approval === 'prompt' || settings?.autonomy === 'ask') return 'prompt'
  return settings?.exec_approval === 'always' || settings?.autonomy === 'auto' ? 'always' : 'prompt'
}
export function approvalSettings(policy: ApprovalPolicy) {
  return { exec_approval: policy, autonomy: policy === 'always' ? 'auto' as const : 'ask' as const }
}
export function updateApprovalPolicy(current: ApprovalPolicy, patch?: { exec_approval?: ApprovalPolicy; autonomy?: 'ask' | 'auto' }): ApprovalPolicy {
  return patch?.exec_approval !== undefined || patch?.autonomy !== undefined ? resolveApprovalPolicy(patch) : current
}
