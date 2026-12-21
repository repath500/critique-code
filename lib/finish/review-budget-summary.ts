// Review budget transparency: an upfront, pre-spend estimate of a routed
// review (depth, risk, specialist lanes, proof-budget units, model-call
// envelope) and a post-run per-lane usage summary (tokens, cache use,
// duration). Pure formatters — they never dispatch model calls or checks.

import type { CritiqueCodeReviewRoute, CritiqueDepth } from '@critique/protocol'

export type ReviewDepthLabel = 'quick' | 'standard' | 'deep'

export type ReviewBudgetPlanLine = {
  depth: CritiqueDepth
  /** Human label: `paranoid` routes are presented as `deep`. */
  depth_label: ReviewDepthLabel
  selected_depth: CritiqueDepth
  recommended_depth: CritiqueDepth
  risk_level: CritiqueCodeReviewRoute['risk_level']
  spend_tier: CritiqueCodeReviewRoute['spend_tier']
  /** Active specialist lanes (review lenses) selected by the route. */
  lanes: string[]
  specialist_lanes: string[]
  lane_count: number
  obligation_count: number
  traits: string[]
  proof_budget_units: number
  /** Upper-bound estimate of provider model calls for this route. */
  estimated_model_calls: number
  estimated_model_calls_label: string
  under_provisioned: boolean
  review_run_id: string
}

// Mirrors `proofBudgetForDepth` in critique-code-kernel.ts; kept local so
// this pure formatter does not pull the kernel module graph into CLIs that
// only render a plan line.
const PROOF_BUDGET_UNITS_BY_DEPTH: Record<CritiqueDepth, number> = {
  quick: 16,
  standard: 48,
  paranoid: 120,
}

function depthLabelFor(depth: CritiqueDepth): ReviewDepthLabel {
  if (depth === 'paranoid') return 'deep'
  return depth
}

export function buildReviewBudgetPlan(route: CritiqueCodeReviewRoute): ReviewBudgetPlanLine {
  const lanes = [...route.lenses]
  const laneCount = lanes.length
  const samplesPerLane = route.selected_depth === 'paranoid' ? 2 : 1
  const estimatedModelCalls = route.spend_tier === 'deterministic_only'
    ? 0
    : Math.max(1, laneCount) * samplesPerLane
  return {
    depth: route.selected_depth,
    depth_label: depthLabelFor(route.selected_depth),
    selected_depth: route.selected_depth,
    recommended_depth: route.recommended_depth,
    risk_level: route.risk_level,
    spend_tier: route.spend_tier,
    lanes,
    specialist_lanes: lanes,
    lane_count: laneCount,
    obligation_count: route.obligation_ids.length,
    traits: [...route.traits],
    proof_budget_units: PROOF_BUDGET_UNITS_BY_DEPTH[route.selected_depth],
    estimated_model_calls: estimatedModelCalls,
    estimated_model_calls_label: estimatedModelCalls === 0 ? 'no model calls' : `≤${estimatedModelCalls} model calls`,
    under_provisioned: route.under_provisioned,
    review_run_id: route.review_run_id,
  }
}

export function formatReviewBudgetPlanText(plan: ReviewBudgetPlanLine): string {
  const laneText = plan.lane_count === 0
    ? 'no specialist lanes'
    : `${plan.lane_count} specialist lane${plan.lane_count === 1 ? '' : 's'} (${plan.lanes.join(', ')})`
  const first = `Review plan: ${plan.depth_label} depth · risk ${plan.risk_level} · ${laneText} · ${plan.proof_budget_units} proof units · ${plan.estimated_model_calls_label}`
  if (!plan.under_provisioned) return `${first}\n`
  return `${first}\nUnder-provisioned: recommended depth is ${depthLabelFor(plan.recommended_depth)}.`
}

export type LaneUsageInput = {
  lane?: string
  lens?: string
  lane_id?: string
  phase?: string
  model?: string | { provider?: string; family?: string; model_id?: string }
  model_id?: string
  status?: string
  input_tokens?: number
  output_tokens?: number
  cache_read_tokens?: number
  cached_input_tokens?: number
  cache_write_tokens?: number
  duration_ms?: number
  cost_usd?: number
  usage?: {
    input_tokens?: number
    output_tokens?: number
    reasoning_tokens?: number
    cache_read_tokens?: number
    cached_input_tokens?: number
    cache_write_tokens?: number
    cost_usd?: number
  }
  assignment?: { lane_id?: string; lens?: string; model?: { provider?: string; family?: string; model_id?: string } }
  started_at?: string
  completed_at?: string
  request_started_at?: string
  response_completed_at?: string
}

export type ReviewUsageInputObject = {
  lanes?: readonly LaneUsageInput[]
  generations?: readonly LaneUsageInput[]
  records?: readonly LaneUsageInput[]
  runs?: readonly LaneUsageInput[]
  usage?: readonly LaneUsageInput[]
}

export type LaneUsageRow = {
  lane: string
  model: string
  calls: number
  run_count: number
  completed_runs: number
  failed_runs: number
  status: 'completed' | 'failed' | 'partial' | 'unknown'
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  total_tokens: number
  duration_ms: number
  cost_usd: number
  has_cost: boolean
  /** `cache_read / (input + cache_read)`, or 0 when the denominator is 0. */
  cache_hit_ratio: number
}

export type ReviewUsageTotals = {
  calls: number
  run_count: number
  lane_count: number
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  total_tokens: number
  duration_ms: number
  cost_usd: number
  has_cost: boolean
  cache_hit_ratio: number
}

export type ReviewUsageSummary = {
  schema_version: 'critique.review-usage-summary.v1'
  lanes: LaneUsageRow[]
  rows: LaneUsageRow[]
  totals: ReviewUsageTotals
  cache_hit_ratio: number
}

function nonNegativeInt(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0
  return Math.floor(value)
}

function nonNegativeNumber(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0
  return value
}

function cacheHitRatio(inputTokens: number, cacheReadTokens: number): number {
  const denominator = inputTokens + cacheReadTokens
  if (denominator <= 0) return 0
  return cacheReadTokens / denominator
}

function modelLabel(input: LaneUsageInput): string {
  if (typeof input.model === 'string' && input.model.trim()) return input.model.trim()
  if (input.model && typeof input.model === 'object') {
    if (input.model.model_id?.trim()) return input.model.model_id.trim()
    const providerFamily = [input.model.provider, input.model.family].filter(Boolean).join('/')
    if (providerFamily) return providerFamily
  }
  if (input.model_id?.trim()) return input.model_id.trim()
  const assignmentModel = input.assignment?.model
  if (assignmentModel?.model_id?.trim()) return assignmentModel.model_id.trim()
  if (assignmentModel) {
    const providerFamily = [assignmentModel.provider, assignmentModel.family].filter(Boolean).join('/')
    if (providerFamily) return providerFamily
  }
  return 'unknown'
}

function laneLabel(input: LaneUsageInput): string {
  const raw = input.lane ?? input.lens ?? input.assignment?.lens ?? input.phase ?? input.lane_id ?? input.assignment?.lane_id
  return raw?.trim() ? raw.trim() : 'unknown'
}

function durationForInput(input: LaneUsageInput): number {
  if (typeof input.duration_ms === 'number') return nonNegativeInt(input.duration_ms)
  const start = input.started_at ?? input.request_started_at
  const end = input.completed_at ?? input.response_completed_at
  if (start && end) {
    const startMs = Date.parse(start)
    const endMs = Date.parse(end)
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) return Math.round(endMs - startMs)
  }
  return 0
}

function statusBucket(status: string | undefined): 'completed' | 'failed' | 'other' {
  const value = (status ?? '').trim().toLowerCase()
  if (['completed', 'complete', 'passed', 'pass', 'ok', 'success', 'verified', 'done'].includes(value)) return 'completed'
  if (['failed', 'fail', 'error', 'rejected', 'blocked'].includes(value)) return 'failed'
  return 'other'
}

function collectUsageInputs(input: readonly LaneUsageInput[] | ReviewUsageInputObject): LaneUsageInput[] {
  if (Array.isArray(input)) return [...input]
  const objectInput = input as ReviewUsageInputObject
  return [
    ...(objectInput.lanes ?? []),
    ...(objectInput.generations ?? []),
    ...(objectInput.records ?? []),
    ...(objectInput.runs ?? []),
    ...(objectInput.usage ?? []),
  ]
}

export function buildReviewUsageSummary(
  input: readonly LaneUsageInput[] | ReviewUsageInputObject,
): ReviewUsageSummary {
  const records = collectUsageInputs(input)
  type Accumulator = {
    lane: string
    model: string
    calls: number
    completedRuns: number
    failedRuns: number
    otherRuns: number
    inputTokens: number
    outputTokens: number
    cacheReadTokens: number
    cacheWriteTokens: number
    durationMs: number
    costUsd: number
    hasCost: boolean
  }
  const byKey = new Map<string, Accumulator>()
  for (const record of records) {
    const lane = laneLabel(record)
    const model = modelLabel(record)
    const key = `${lane}\u0000${model}`
    const acc = byKey.get(key) ?? {
      lane,
      model,
      calls: 0,
      completedRuns: 0,
      failedRuns: 0,
      otherRuns: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      durationMs: 0,
      costUsd: 0,
      hasCost: false,
    }
    const usage = record.usage ?? {}
    acc.calls += 1
    const bucket = statusBucket(record.status)
    if (bucket === 'completed') acc.completedRuns += 1
    else if (bucket === 'failed') acc.failedRuns += 1
    else acc.otherRuns += 1
    acc.inputTokens += nonNegativeInt(record.input_tokens ?? usage.input_tokens)
    acc.outputTokens += nonNegativeInt(record.output_tokens ?? usage.output_tokens)
    acc.cacheReadTokens += nonNegativeInt(record.cache_read_tokens ?? record.cached_input_tokens ?? usage.cache_read_tokens ?? usage.cached_input_tokens)
    acc.cacheWriteTokens += nonNegativeInt(record.cache_write_tokens ?? usage.cache_write_tokens)
    acc.durationMs += durationForInput(record)
    const cost = record.cost_usd ?? usage.cost_usd
    if (typeof cost === 'number' && Number.isFinite(cost)) {
      acc.costUsd += nonNegativeNumber(cost)
      acc.hasCost = true
    }
    byKey.set(key, acc)
  }

  const rows: LaneUsageRow[] = [...byKey.values()]
    .sort((left, right) => left.lane.localeCompare(right.lane) || left.model.localeCompare(right.model))
    .map((acc) => {
      let status: LaneUsageRow['status']
      if (acc.calls === 0 || (acc.completedRuns === 0 && acc.failedRuns === 0 && acc.otherRuns > 0)) status = 'unknown'
      else if (acc.failedRuns > 0 && acc.completedRuns === 0 && acc.otherRuns === 0) status = 'failed'
      else if (acc.failedRuns === 0 && acc.otherRuns === 0) status = 'completed'
      else status = 'partial'
      return {
        lane: acc.lane,
        model: acc.model,
        calls: acc.calls,
        run_count: acc.calls,
        completed_runs: acc.completedRuns,
        failed_runs: acc.failedRuns,
        status,
        input_tokens: acc.inputTokens,
        output_tokens: acc.outputTokens,
        cache_read_tokens: acc.cacheReadTokens,
        cache_write_tokens: acc.cacheWriteTokens,
        total_tokens: acc.inputTokens + acc.outputTokens + acc.cacheReadTokens + acc.cacheWriteTokens,
        duration_ms: acc.durationMs,
        cost_usd: acc.costUsd,
        has_cost: acc.hasCost,
        cache_hit_ratio: cacheHitRatio(acc.inputTokens, acc.cacheReadTokens),
      }
    })

  const totals: ReviewUsageTotals = {
    calls: rows.reduce((sum, row) => sum + row.calls, 0),
    run_count: rows.reduce((sum, row) => sum + row.run_count, 0),
    lane_count: new Set(rows.map((row) => row.lane)).size,
    input_tokens: rows.reduce((sum, row) => sum + row.input_tokens, 0),
    output_tokens: rows.reduce((sum, row) => sum + row.output_tokens, 0),
    cache_read_tokens: rows.reduce((sum, row) => sum + row.cache_read_tokens, 0),
    cache_write_tokens: rows.reduce((sum, row) => sum + row.cache_write_tokens, 0),
    total_tokens: rows.reduce((sum, row) => sum + row.total_tokens, 0),
    duration_ms: rows.reduce((sum, row) => sum + row.duration_ms, 0),
    cost_usd: rows.reduce((sum, row) => sum + row.cost_usd, 0),
    has_cost: rows.some((row) => row.has_cost),
    cache_hit_ratio: 0,
  }
  totals.cache_hit_ratio = cacheHitRatio(totals.input_tokens, totals.cache_read_tokens)

  return {
    schema_version: 'critique.review-usage-summary.v1',
    lanes: rows,
    rows,
    totals,
    cache_hit_ratio: totals.cache_hit_ratio,
  }
}

function formatInt(value: number): string {
  return String(value)
}

function formatDuration(ms: number): string {
  return `${formatInt(ms)}ms`
}

function formatRatio(ratio: number): string {
  if (!Number.isFinite(ratio) || ratio <= 0) return '0%'
  if (ratio >= 1) return '100%'
  return `${Math.round(ratio * 100)}%`
}

const TABLE_HEADERS = ['Lane', 'Model', 'Calls', 'Input', 'Output', 'Cache R', 'Cache W', 'Cache hit', 'Duration'] as const

function tableRowCells(row: LaneUsageRow): string[] {
  return [
    row.lane,
    row.model,
    formatInt(row.calls),
    formatInt(row.input_tokens),
    formatInt(row.output_tokens),
    formatInt(row.cache_read_tokens),
    formatInt(row.cache_write_tokens),
    formatRatio(row.cache_hit_ratio),
    formatDuration(row.duration_ms),
  ]
}

function totalsRowCells(totals: ReviewUsageTotals): string[] {
  return [
    'TOTAL',
    '',
    formatInt(totals.calls),
    formatInt(totals.input_tokens),
    formatInt(totals.output_tokens),
    formatInt(totals.cache_read_tokens),
    formatInt(totals.cache_write_tokens),
    formatRatio(totals.cache_hit_ratio),
    formatDuration(totals.duration_ms),
  ]
}

export function formatReviewUsageTableText(summary: ReviewUsageSummary): string {
  const bodyRows = summary.rows.map(tableRowCells)
  const totalCells = totalsRowCells(summary.totals)
  const widths = TABLE_HEADERS.map((header, index) => Math.max(
    header.length,
    totalCells[index]?.length ?? 0,
    ...bodyRows.map((row) => row[index]?.length ?? 0),
  ))
  const renderLine = (cells: readonly string[]) => cells
    .map((cell, index) => (index === 0 ? cell.padEnd(widths[index]!) : cell.padStart(widths[index]!)))
    .join('  ')
    .trimEnd()
  const lines: string[] = []
  lines.push(renderLine([...TABLE_HEADERS]))
  lines.push(widths.map((width) => '-'.repeat(width)).join('  '))
  if (bodyRows.length === 0) lines.push('No model usage recorded.')
  for (const row of bodyRows) lines.push(renderLine(row))
  lines.push(renderLine(totalCells))
  return `${lines.join('\n')}\n`
}

function mdEscape(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

export function formatReviewUsageMarkdown(summary: ReviewUsageSummary): string {
  const lines: string[] = []
  lines.push('### Review usage', '')
  if (summary.rows.length === 0) {
    lines.push('No model usage recorded.', '')
  }
  lines.push(`| ${TABLE_HEADERS.join(' | ')} |`)
  lines.push(`| ${TABLE_HEADERS.map(() => '---').join(' | ')} |`)
  for (const row of summary.rows) {
    lines.push(`| ${tableRowCells(row).map(mdEscape).join(' | ')} |`)
  }
  lines.push(`| ${totalsRowCells(summary.totals).map(mdEscape).join(' | ')} |`)
  lines.push('')
  lines.push(`Cache hit ratio: ${formatRatio(summary.cache_hit_ratio)} (${formatInt(summary.totals.cache_read_tokens)} cache-read tokens of ${formatInt(summary.totals.input_tokens + summary.totals.cache_read_tokens)} input-side tokens).`)
  lines.push('')
  return `${lines.join('\n')}\n`
}
