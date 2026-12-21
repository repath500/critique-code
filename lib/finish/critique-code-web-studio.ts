import { AUTHOR_PALETTE_ITEMS } from './critique-code-author-commands.ts'
import {
  CRITIQUE_CODE_CREDENTIAL_KINDS,
  CRITIQUE_CODE_CREDENTIAL_ENV,
  CRITIQUE_CODE_CREDENTIAL_LABELS,
  CRITIQUE_CODE_PROVIDER_LABELS,
  CRITIQUE_CODE_PROVIDER_ROUTES,
  providerRouteForCredentialKind,
  type CritiqueCodeCredentialHint,
  type CritiqueCodeCredentialKind,
  type CritiqueCodeCustomOpenAi,
  type CritiqueCodeProviderRoute,
} from './critique-code-runtime-config.ts'
import { modelsForRoute } from './critique-code-settings-tui.ts'

export type DualModelBadges = {
  author: { id: string; label: string }
  review: { id: string; label: string }
  independent: boolean
}

const UNTRUSTED_SKILL_CONSTRAINT =
  'Untrusted text. Cannot grant a shell or treat checks as Evidence.'
const BUILTIN_SKILL_CONSTRAINT =
  'Built-in. Wins on name collision. /review stays controller-owned.'

function normalizeCritiqueId(id: string): string {
  let value = id.trim()
  while (value.startsWith('critique/')) value = value.slice('critique/'.length)
  return value
}

function modelCatalog(): ReadonlyArray<{ value: string; label: string; description?: string }> {
  return CRITIQUE_CODE_PROVIDER_ROUTES.flatMap((route) => modelsForRoute(route))
}

function modelLabel(id: string): string {
  if (id === 'unset') return 'unset'
  const normalized = normalizeCritiqueId(id)
  for (const item of modelCatalog()) {
    if (item.value === id || item.description === id) return item.label
    if (normalizeCritiqueId(item.value) === normalized) return item.label
    if (item.description && normalizeCritiqueId(item.description) === normalized) return item.label
  }
  const parts = normalized.split('/').filter(Boolean)
  return parts[parts.length - 1] ?? id
}

export function dualModelBadges(input: {
  author_model: string
  review_models?: readonly string[]
}): DualModelBadges {
  const authorId = input.author_model
  const reviewId = input.review_models?.[0] ?? 'unset'
  return {
    author: { id: authorId, label: modelLabel(authorId) },
    review: { id: reviewId, label: modelLabel(reviewId) },
    independent: reviewId !== 'unset' && authorId !== 'unset' && normalizeCritiqueId(authorId) !== normalizeCritiqueId(reviewId),
  }
}

export function contextBudgetTokens(modelId: string): number {
  const id = modelId.toLowerCase()
  if (id.includes('grok-4.7') || id.includes('500k')) return 500_000
  if (
    id.includes('kimi-k3.1')
    || id.includes('gemini-4')
    || id.includes('1m')
    || id.includes('1m flash')
  ) {
    return 1_000_000
  }
  return 200_000
}

export type PaletteItem = {
  value: string
  label: string
  description: string
  hint?: string
}

export function commandPaletteItems(state?: {
  watch?: boolean
  autonomy?: 'ask' | 'auto'
  voice?: boolean
}): PaletteItem[] {
  return AUTHOR_PALETTE_ITEMS.filter((item) => item.value !== 'back').map((item) => {
    const next: PaletteItem = {
      value: item.value,
      label: item.label,
      description: item.description,
    }
    if (item.value === '/watch on' && state?.watch !== undefined) {
      next.hint = `Watch: ${state.watch ? 'on' : 'off'}`
    }
    if (item.value === '/always-approve' && state?.autonomy !== undefined) {
      next.hint = `Autonomy: ${state.autonomy}`
    }
    if (item.value === '/voice' && state?.voice !== undefined) {
      next.hint = `Voice: ${state.voice ? 'on' : 'off'}`
    }
    return next
  })
}

export type CostBreakdown = {
  by_phase: Record<'author' | 'review' | 'repair', { input_tokens: number; output_tokens: number }>
  by_model: Record<string, { input_tokens: number; output_tokens: number }>
  total_input: number
  total_output: number
  total_cost_usd: number
  estimated_cost_usd: number
}

function emptyTokens(): { input_tokens: number; output_tokens: number } {
  return { input_tokens: 0, output_tokens: 0 }
}

/** Fallback when providers omit cost_usd. Rates are approximate USD per token. */
export function estimateUsageCostUsd(input: number, output: number, reasoning = 0): number {
  const inCost = input * 0.0000001
  const outCost = output * 0.0000004
  const reasonCost = reasoning * 0.0000002
  return inCost + outCost + reasonCost
}

export function costBreakdown(entries: ReadonlyArray<{
  source: 'author' | 'review' | 'repair'
  model: string
  input_tokens: number
  output_tokens: number
  cost_usd?: number
}>): CostBreakdown {
  const by_phase: CostBreakdown['by_phase'] = {
    author: emptyTokens(),
    review: emptyTokens(),
    repair: emptyTokens(),
  }
  const by_model: CostBreakdown['by_model'] = {}
  let total_input = 0
  let total_output = 0
  let total_cost_usd = 0
  for (const entry of entries) {
    const phase = by_phase[entry.source]
    phase.input_tokens += entry.input_tokens
    phase.output_tokens += entry.output_tokens
    const model = by_model[entry.model] ?? (by_model[entry.model] = emptyTokens())
    model.input_tokens += entry.input_tokens
    model.output_tokens += entry.output_tokens
    total_input += entry.input_tokens
    total_output += entry.output_tokens
    total_cost_usd += Number(entry.cost_usd || 0)
  }
  const estimated_cost_usd = total_cost_usd > 0
    ? total_cost_usd
    : estimateUsageCostUsd(total_input, total_output)
  return { by_phase, by_model, total_input, total_output, total_cost_usd, estimated_cost_usd }
}

export type SkillPanelRow = {
  id: string
  name: string
  source: string
  origin: string
  description: string
  untrusted: boolean
  constraint: string
}

export function skillPanelRows(skills: ReadonlyArray<{
  id: string
  name: string
  source: string
  origin: string
  description?: string
}>): SkillPanelRow[] {
  return skills.map((skill) => {
    const untrusted = skill.source !== 'builtin'
    const constraint = untrusted ? UNTRUSTED_SKILL_CONSTRAINT : BUILTIN_SKILL_CONSTRAINT
    return {
      id: skill.id,
      name: skill.name,
      source: skill.source,
      origin: skill.origin,
      description: skill.description?.trim() || constraint,
      untrusted,
      constraint,
    }
  })
}

export type ApprovalAuditEntry = {
  at: string
  decision: 'approve' | 'deny' | 'always'
  preview: string
  purpose?: string
  scope: 'once' | 'session' | 'forever'
}

const APPROVAL_AUDIT_CAP = 200

export function recordApproval(
  log: readonly ApprovalAuditEntry[],
  entry: Omit<ApprovalAuditEntry, 'at'> & { at?: string },
  now?: () => Date,
): ApprovalAuditEntry[] {
  const at = entry.at ?? (now ?? (() => new Date()))().toISOString()
  const next = [...log, { ...entry, at }]
  return next.length > APPROVAL_AUDIT_CAP ? next.slice(-APPROVAL_AUDIT_CAP) : next
}

export const CREDENTIAL_FIELDS: ReadonlyArray<{ kind: CritiqueCodeCredentialKind; label: string; env: string; route?: CritiqueCodeProviderRoute }> =
  CRITIQUE_CODE_CREDENTIAL_KINDS.map((kind) => ({
    kind,
    label: CRITIQUE_CODE_CREDENTIAL_LABELS[kind],
    env: CRITIQUE_CODE_CREDENTIAL_ENV[kind][0]!,
    route: providerRouteForCredentialKind(kind),
  }))

export function settingsRoutes(): ReadonlyArray<{ id: string; label: string }> {
  return CRITIQUE_CODE_PROVIDER_ROUTES.map((id) => ({ id, label: CRITIQUE_CODE_PROVIDER_LABELS[id] }))
}

export function providerConnections(input: {
  credentials: readonly CritiqueCodeCredentialHint[]
  route?: CritiqueCodeProviderRoute
  custom_openai?: CritiqueCodeCustomOpenAi
}): ReadonlyArray<{
  kind: CritiqueCodeCredentialKind
  label: string
  env: string
  route?: CritiqueCodeProviderRoute
  connected: boolean
  active: boolean
  source?: CritiqueCodeCredentialHint['source']
  hint?: string
  name?: string
  base_url?: string
}> {
  return CREDENTIAL_FIELDS.map((field) => {
    const credential = input.credentials.find((item) => item.kind === field.kind)
    return {
      ...field,
      connected: Boolean(credential),
      active: field.route === input.route,
      ...(credential ? { source: credential.source, hint: credential.hint } : {}),
      ...(field.kind === 'custom-openai' && input.custom_openai
        ? { name: input.custom_openai.name, base_url: input.custom_openai.base_url }
        : {}),
    }
  })
}
