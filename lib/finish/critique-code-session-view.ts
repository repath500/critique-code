/** User-facing task state comes from controller events and workspace evidence. */
export type SessionPhase = 'idle' | 'working' | 'checking' | 'reviewing' | 'fixing' | 'needs_input' | 'ready'
export type SessionTaskView = { phase: SessionPhase; label: string; detail?: string; action?: { label: string; command: string } }

export function deriveSessionTaskView(input: {
  busy: boolean; implemented: boolean; checking?: boolean; reviewing?: boolean; repairing?: boolean;
  completion_verified?: boolean; completion_overridden?: boolean; conclusion?: string; limitation?: string; promoted_count?: number;
}): SessionTaskView {
  if (input.checking) return { phase: 'checking', label: 'Checking' }
  if (input.reviewing) return { phase: 'reviewing', label: 'Reviewing' }
  if (input.repairing) return { phase: 'fixing', label: 'Fixing findings' }
  if (input.busy) return { phase: 'working', label: 'Working' }
  if (input.completion_verified) return { phase: 'ready', label: 'Changes ready', detail: 'Required checks and the completion gate passed.' }
  if (input.completion_overridden) return {
    phase: 'ready', label: 'Completed by override', detail: 'The user accepted unresolved verification; this result is not verified.',
  }
  if (input.conclusion === 'failed' || input.conclusion === 'incomplete') return {
    phase: 'needs_input', label: 'Review could not finish', detail: input.limitation || 'The patch is retained. Retry review or choose another reviewer.',
    action: { label: 'Retry review', command: '/review' },
  }
  if (input.limitation) return { phase: 'needs_input', label: 'Needs your input', detail: input.limitation, action: { label: 'Inspect status', command: '/status' } }
  if (input.implemented) return {
    phase: 'needs_input', label: (input.promoted_count ?? 0) > 0 ? 'Findings need repair' : 'Changes need verification',
    action: { label: 'Finish and verify', command: '/done' },
  }
  return { phase: 'idle', label: 'Ready for a task' }
}
