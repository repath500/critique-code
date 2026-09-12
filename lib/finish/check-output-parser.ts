import { createHash } from 'node:crypto'
import { z } from 'zod'

import {
  checkExecutionResultSchema,
  checkRelativePathSchema,
  resolvedCheckSchema,
  toolObservationSchema,
  type CheckExecutionResult,
  type CheckParserId,
  type ResolvedCheck,
  type ToolObservation,
} from '@critique/protocol'
import { redactCapsuleText } from '../change-capsule/index.ts'
import { assessCheckResult, type CheckResultAssessment } from './check-result-controller.ts'
import { canonicalCritiqueJson } from './handoff.ts'

const observationDraftSchema = z.object({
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
  rule_id: z.string().trim().min(1).max(512).optional(),
  severity: z.enum(['info', 'warning', 'error', 'critical']),
  message: z.string().trim().min(1).max(8_000),
  path: z.string().trim().min(1).max(1_024).optional(),
  start_line: z.number().int().min(1).optional(),
  end_line: z.number().int().min(1).optional(),
  metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).default({}),
}).strict()

export type CheckRawOutput = {
  stdout: string
  stderr: string
  artifacts?: CheckRawArtifact[]
}

export type CheckRawArtifact = {
  path: string
  media_type: string
  digest: `sha256:${string}`
  bytes: number
  content: Uint8Array
}

export type CheckParseInput = {
  check: ResolvedCheck
  result: CheckExecutionResult
  output: CheckRawOutput
}

export type CheckParseResult = {
  assessment: CheckResultAssessment
  observations: ToolObservation[]
}

export type ObservationDraft = z.infer<typeof observationDraftSchema>

export interface CheckOutputParser {
  readonly id: CheckParserId
  parse(input: CheckParseInput): ObservationDraft[]
}

function outputDigest(value: string): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`
}

function artifactDigest(value: Uint8Array): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`
}

function validateArtifacts(result: CheckExecutionResult, output: CheckRawOutput): CheckRawArtifact[] {
  const raw = output.artifacts ?? []
  const rawPaths = raw.map((artifact) => artifact.path)
  if (new Set(rawPaths).size !== rawPaths.length) throw new Error('Raw check output contains duplicate artifact paths.')
  if (raw.length !== result.artifacts.length) throw new Error('Raw artifact content does not match the Check Result manifest.')
  const byPath = new Map(result.artifacts.map((artifact) => [artifact.path, artifact]))
  for (const artifact of raw) {
    const declared = byPath.get(artifact.path)
    if (!declared) throw new Error(`Raw artifact ${artifact.path} is absent from the Check Result manifest.`)
    const content = Buffer.from(artifact.content)
    if (content.byteLength !== artifact.bytes || artifact.bytes !== declared.bytes) {
      throw new Error(`Raw artifact ${artifact.path} byte count does not match the Check Result manifest.`)
    }
    if (artifactDigest(content) !== artifact.digest || artifact.digest !== declared.digest) {
      throw new Error(`Raw artifact ${artifact.path} digest does not match the Check Result manifest.`)
    }
    if (artifact.media_type !== declared.media_type) {
      throw new Error(`Raw artifact ${artifact.path} media type does not match the Check Result manifest.`)
    }
  }
  return raw
}

function observationFingerprint(check: ResolvedCheck, draft: ObservationDraft): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(canonicalCritiqueJson({
    capability: check.request.capability,
    tool_id: check.tool.tool_id,
    tool_version: check.tool.version,
    kind: draft.kind,
    rule_id: draft.rule_id ?? null,
    severity: draft.severity,
    message: draft.message.trim().toLowerCase().replace(/\s+/g, ' '),
    path: draft.path ?? null,
    start_line: draft.start_line ?? null,
    end_line: draft.end_line ?? null,
  })).digest('hex')}`
}

function observationId(fingerprint: string): string {
  return `obs_${fingerprint.slice('sha256:'.length, 'sha256:'.length + 24)}`
}

function normalizeDraft(check: ResolvedCheck, input: ObservationDraft): ToolObservation {
  const redactedMessage = redactCapsuleText(input.message).text.slice(0, 8_000).trim() || '(redacted observation)'
  const draft = observationDraftSchema.parse({ ...input, message: redactedMessage })
  const fingerprint = observationFingerprint(check, draft)
  return toolObservationSchema.parse({
    schema_version: 'critique.tool-observation.v1',
    observation_id: observationId(fingerprint),
    check_id: check.check_id,
    ...draft,
    fingerprint,
  })
}

/**
 * Parser registry that verifies raw-output integrity before allowing a tool
 * adapter to produce normalized Observations.
 */
export class CheckOutputParserRegistry {
  readonly #parsers: ReadonlyMap<CheckParserId, CheckOutputParser>

  constructor(parsers: readonly CheckOutputParser[]) {
    const byId = new Map<CheckParserId, CheckOutputParser>()
    for (const parser of parsers) {
      if (byId.has(parser.id)) throw new Error(`Duplicate check output parser: ${parser.id}.`)
      byId.set(parser.id, parser)
    }
    this.#parsers = byId
  }

  parse(raw: CheckParseInput): CheckParseResult {
    const check = resolvedCheckSchema.parse(raw.check)
    const result = checkExecutionResultSchema.parse(raw.result)
    const parser = this.#parsers.get(check.parser)
    if (!parser) throw new Error(`Check output parser ${check.parser} is unavailable.`)
    if (outputDigest(raw.output.stdout) !== result.stdout_digest) {
      throw new Error('Raw stdout does not match the runner result digest.')
    }
    if (outputDigest(raw.output.stderr) !== result.stderr_digest) {
      throw new Error('Raw stderr does not match the runner result digest.')
    }
    validateArtifacts(result, raw.output)

    const assessment = assessCheckResult(check, result)
    if (assessment.binding === 'invalid') {
      throw new Error(`Cannot parse an invalidly bound check result: ${assessment.limitations.join(' ')}`)
    }
    if (result.status !== 'completed') return { assessment, observations: [] }

    const drafts = parser.parse({ check, result, output: structuredClone(raw.output) })
    return {
      assessment,
      observations: drafts.map((draft) => normalizeDraft(check, draft)),
    }
  }
}

export class ExitCodeObservationParser implements CheckOutputParser {
  readonly id = 'exit-code.v1' as const

  parse(input: CheckParseInput): ObservationDraft[] {
    return [observationDraftSchema.parse({
      kind: 'execution',
      severity: 'info',
      message: `Command completed with exit code ${input.result.exit_code}.`,
      metadata: { exit_code: input.result.exit_code ?? null },
    })]
  }
}

export class CanonicalJsonObservationParser implements CheckOutputParser {
  readonly id = 'critique-observations-json.v1' as const

  parse(input: CheckParseInput): ObservationDraft[] {
    let payload: unknown
    try {
      payload = JSON.parse(input.output.stdout)
    } catch {
      throw new Error('Canonical observation output is not valid JSON.')
    }
    const envelope = z.object({ observations: z.array(observationDraftSchema).max(10_000) }).strict().parse(payload)
    return envelope.observations
  }
}

const ripgrepMatchSchema = z.object({
  type: z.literal('match'),
  data: z.object({
    path: z.object({ text: z.string() }).passthrough(),
    lines: z.object({ text: z.string() }).passthrough(),
    line_number: z.number().int().min(1).optional(),
    submatches: z.array(z.object({
      match: z.object({ text: z.string() }).passthrough(),
      start: z.number().int().nonnegative(),
      end: z.number().int().nonnegative(),
    }).passthrough()).default([]),
  }).passthrough(),
}).passthrough()

export class RipgrepJsonObservationParser implements CheckOutputParser {
  readonly id = 'ripgrep-json.v1' as const

  parse(input: CheckParseInput): ObservationDraft[] {
    const observations: ObservationDraft[] = []
    for (const [index, line] of input.output.stdout.split(/\r?\n/).entries()) {
      if (!line.trim()) continue
      let payload: unknown
      try {
        payload = JSON.parse(line)
      } catch {
        throw new Error(`ripgrep JSON line ${index + 1} is invalid.`)
      }
      const match = ripgrepMatchSchema.safeParse(payload)
      if (!match.success) continue
      observations.push(observationDraftSchema.parse({
        kind: 'reference',
        severity: 'info',
        message: match.data.data.lines.text.trim() || '(empty matching line)',
        path: match.data.data.path.text,
        ...(match.data.data.line_number ? {
          start_line: match.data.data.line_number,
          end_line: match.data.data.line_number,
        } : {}),
        metadata: {
          matches: match.data.data.submatches.length,
          query: input.check.request.target.query ?? '',
        },
      }))
    }
    return observations
  }
}

const astGrepMatchSchema = z.object({
  file: z.string().trim().min(1),
  text: z.string().optional(),
  lines: z.string().optional(),
  ruleId: z.string().optional(),
  range: z.object({
    start: z.object({ line: z.number().int().nonnegative(), column: z.number().int().nonnegative().optional() }).passthrough(),
    end: z.object({ line: z.number().int().nonnegative(), column: z.number().int().nonnegative().optional() }).passthrough(),
  }).passthrough(),
}).passthrough()

export class AstGrepJsonObservationParser implements CheckOutputParser {
  readonly id = 'ast-grep-json.v1' as const

  parse(input: CheckParseInput): ObservationDraft[] {
    let payload: unknown
    try {
      payload = JSON.parse(input.output.stdout || '[]')
    } catch {
      throw new Error('ast-grep output is not valid JSON.')
    }
    const matches = z.array(astGrepMatchSchema).max(10_000).parse(payload)
    return matches.map((match) => observationDraftSchema.parse({
      kind: 'diagnostic',
      severity: 'warning',
      message: (match.text ?? match.lines ?? input.check.request.target.query ?? 'Structural match').trim(),
      path: match.file,
      start_line: match.range.start.line + 1,
      end_line: Math.max(match.range.start.line + 1, match.range.end.line + 1),
      ...(match.ruleId ? { rule_id: match.ruleId } : {}),
      metadata: {
        query: input.check.request.target.query ?? '',
        start_column: match.range.start.column ?? 0,
        end_column: match.range.end.column ?? 0,
      },
    }))
  }
}

const bufBreakingViolationSchema = z.object({
  path: z.string().trim().min(1),
  start_line: z.number().int().positive().optional(),
  end_line: z.number().int().positive().optional(),
  type: z.string().trim().min(1).max(512),
  message: z.string().trim().min(1).max(8_000),
}).passthrough()

export class BufBreakingJsonObservationParser implements CheckOutputParser {
  readonly id = 'buf-breaking-json.v1' as const

  parse(input: CheckParseInput): ObservationDraft[] {
    const violations: z.infer<typeof bufBreakingViolationSchema>[] = []
    for (const [index, line] of input.output.stdout.split(/\r?\n/).entries()) {
      if (!line.trim()) continue
      let payload: unknown
      try { payload = JSON.parse(line) } catch { throw new Error(`Buf breaking JSON line ${index + 1} is invalid.`) }
      const parsed = z.union([bufBreakingViolationSchema, z.array(bufBreakingViolationSchema).max(100_000)]).parse(payload)
      violations.push(...(Array.isArray(parsed) ? parsed : [parsed]))
    }
    return violations.map((violation) => {
      const path = repositoryPath(input.check, violation.path)
      const startLine = violation.start_line
      return observationDraftSchema.parse({
        kind: 'contract_change', severity: 'error', rule_id: violation.type,
        message: violation.message,
        ...(path ? { path } : {}),
        ...(startLine ? { start_line: startLine, end_line: Math.max(startLine, violation.end_line ?? startLine) } : {}),
        metadata: { contract: 'protobuf', location_resolved: Boolean(path) },
      })
    })
  }
}

export class ContractStateObservationParser implements CheckOutputParser {
  readonly id = 'contract-state.v1' as const

  parse(input: CheckParseInput): ObservationDraft[] {
    const state = z.enum(['no_changes', 'compatible', 'incompatible']).parse(input.output.stdout.trim())
    const path = input.check.request.target.paths[0]
    return [observationDraftSchema.parse({
      kind: 'contract_change', severity: state === 'incompatible' ? 'error' : 'info',
      rule_id: `openapi.${state}`,
      message: state === 'incompatible'
        ? 'The candidate OpenAPI specification is backward incompatible with the controller baseline.'
        : state === 'compatible'
          ? 'The candidate OpenAPI specification changed without a detected backward incompatibility.'
          : 'The candidate OpenAPI specification has no detected contract changes.',
      ...(path ? { path } : {}),
      metadata: { contract: 'openapi', state },
    })]
  }
}

const dependencyCruiserViolationSchema = z.object({
  from: z.string().trim().min(1),
  to: z.string().trim().min(1),
  type: z.string().trim().min(1).max(255).optional(),
  rule: z.object({
    name: z.string().trim().min(1).max(512),
    severity: z.enum(['error', 'warn', 'info', 'ignore']),
  }).strict(),
  cycle: z.array(z.object({ name: z.string() }).passthrough()).max(10_000).optional(),
  via: z.array(z.object({ name: z.string() }).passthrough()).max(10_000).optional(),
  comment: z.string().trim().max(4_000).optional(),
}).passthrough()

function scopedArchitecturePath(check: ResolvedCheck, raw: string): string | undefined {
  const normalized = raw.replace(/\\/g, '/').replace(/^\.\//, '')
  const local = checkRelativePathSchema.safeParse(normalized)
  if (!local.success) return undefined
  const repositoryPath = check.cwd === '.' ? local.data : `${check.cwd}/${local.data}`
  const safe = checkRelativePathSchema.safeParse(repositoryPath)
  if (!safe.success) return undefined
  return check.relevant_paths.some((target) => safe.data === target || safe.data.startsWith(`${target}/`)) ? safe.data : undefined
}

export class DependencyCruiserJsonObservationParser implements CheckOutputParser {
  readonly id = 'dependency-cruiser-json.v1' as const

  parse(input: CheckParseInput): ObservationDraft[] {
    let payload: unknown
    try { payload = JSON.parse(input.output.stdout || '{}') } catch { throw new Error('dependency-cruiser output is not valid JSON.') }
    const report = z.object({
      summary: z.object({ violations: z.array(dependencyCruiserViolationSchema).max(100_000) }).passthrough(),
      modules: z.array(z.unknown()).max(1_000_000),
    }).passthrough().parse(payload)
    return report.summary.violations.filter((violation) => violation.rule.severity !== 'ignore').map((violation) => {
      const path = scopedArchitecturePath(input.check, violation.from)
      const destination = scopedArchitecturePath(input.check, violation.to)
      return observationDraftSchema.parse({
        kind: 'diagnostic',
        severity: violation.rule.severity === 'error' ? 'error' : violation.rule.severity === 'warn' ? 'warning' : 'info',
        rule_id: violation.rule.name,
        message: `${violation.from} → ${violation.to} violates ${violation.rule.name}.${violation.comment ? ` ${violation.comment}` : ''}`,
        ...(path ? { path } : {}),
        metadata: {
          architecture: true, destination: destination ?? violation.to,
          violation_type: violation.type ?? 'dependency', cycle_length: violation.cycle?.length ?? 0,
          via_length: violation.via?.length ?? 0, location_resolved: Boolean(path),
        },
      })
    })
  }
}

const graphQlInspectorChangeSchema = z.object({
  criticality: z.object({
    level: z.enum(['BREAKING', 'DANGEROUS', 'NON_BREAKING']),
    reason: z.string().trim().max(4_000).optional(),
  }).strict(),
  type: z.string().trim().min(1).max(512),
  message: z.string().trim().min(1).max(8_000),
  path: z.string().trim().max(1_024).optional(),
}).strict()

export class GraphQlInspectorJsonObservationParser implements CheckOutputParser {
  readonly id = 'graphql-inspector-json.v1' as const

  parse(input: CheckParseInput): ObservationDraft[] {
    let payload: unknown
    try { payload = JSON.parse(input.output.stdout || '{}') } catch { throw new Error('GraphQL Inspector wrapper output is not valid JSON.') }
    const report = z.object({
      schema_version: z.literal('critique.graphql-inspector-output.v1'),
      changes: z.array(graphQlInspectorChangeSchema).max(100_000),
    }).strict().parse(payload)
    const sourcePath = input.check.request.target.paths[0]
    return report.changes.map((change) => observationDraftSchema.parse({
      kind: 'contract_change',
      severity: change.criticality.level === 'BREAKING' ? 'error'
        : change.criticality.level === 'DANGEROUS' ? 'warning' : 'info',
      rule_id: change.type,
      message: change.criticality.reason ? `${change.message} ${change.criticality.reason}` : change.message,
      ...(sourcePath ? { path: sourcePath } : {}),
      metadata: { contract: 'graphql', criticality: change.criticality.level, schema_path: change.path ?? '' },
    }))
  }
}

type PlaywrightResult = { status: string; error?: { message?: string; stack?: string }; errors?: Array<{ message?: string; stack?: string }> }
type PlaywrightTest = { projectName?: string; status?: string; results: PlaywrightResult[] }
type PlaywrightSpec = { title?: string; file?: string; line?: number; tests: PlaywrightTest[] }
type PlaywrightSuite = { file?: string; specs: PlaywrightSpec[]; suites: PlaywrightSuite[] }

const playwrightResultSchema: z.ZodType<PlaywrightResult, z.ZodTypeDef, unknown> = z.object({
  status: z.string(),
  error: z.object({ message: z.string().optional(), stack: z.string().optional() }).passthrough().optional(),
  errors: z.array(z.object({ message: z.string().optional(), stack: z.string().optional() }).passthrough()).optional(),
}).passthrough()
const playwrightTestSchema: z.ZodType<PlaywrightTest, z.ZodTypeDef, unknown> = z.object({
  projectName: z.string().optional(), status: z.string().optional(), results: z.array(playwrightResultSchema).default([]),
}).passthrough()
const playwrightSpecSchema: z.ZodType<PlaywrightSpec, z.ZodTypeDef, unknown> = z.object({
  title: z.string().optional(), file: z.string().optional(), line: z.number().int().positive().optional(),
  tests: z.array(playwrightTestSchema).default([]),
}).passthrough()
const playwrightSuiteSchema: z.ZodType<PlaywrightSuite, z.ZodTypeDef, unknown> = z.lazy(() => z.object({
  file: z.string().optional(), specs: z.array(playwrightSpecSchema).default([]),
  suites: z.array(playwrightSuiteSchema).default([]),
}).passthrough())

export class PlaywrightJsonObservationParser implements CheckOutputParser {
  readonly id = 'playwright-json.v1' as const

  parse(input: CheckParseInput): ObservationDraft[] {
    let payload: unknown
    try {
      payload = JSON.parse(input.output.stdout || '{}')
    } catch {
      throw new Error('Playwright JSON report is not valid JSON.')
    }
    const report = z.object({ suites: z.array(playwrightSuiteSchema).default([]) }).passthrough().parse(payload)
    const observations: ObservationDraft[] = []
    const visit = (suite: PlaywrightSuite) => {
      for (const spec of suite.specs) {
        for (const test of spec.tests) {
          const failed = test.results.find((result) => ['failed', 'timedOut', 'interrupted'].includes(result.status))
          if (!failed && test.status !== 'unexpected') continue
          const error = failed?.error ?? failed?.errors?.[0]
          observations.push(observationDraftSchema.parse({
            kind: 'test_result', severity: 'error',
            message: [spec.title ?? 'Playwright test failed', error?.message ?? error?.stack].filter(Boolean).join(': ').slice(0, 8_000),
            ...(spec.file ?? suite.file ? { path: spec.file ?? suite.file } : {}),
            ...(spec.line ? { start_line: spec.line, end_line: spec.line } : {}),
            metadata: { framework: 'playwright', project: test.projectName ?? '', status: failed?.status ?? test.status ?? 'unexpected' },
          }))
        }
      }
      for (const nested of suite.suites) visit(nested)
    }
    for (const suite of report.suites) visit(suite)
    return observations
  }
}

function textArtifact(input: CheckParseInput, mediaTypes: readonly string[]): { path: string; text: string } {
  const artifacts = input.output.artifacts?.filter((candidate) => mediaTypes.includes(candidate.media_type)) ?? []
  if (artifacts.length !== 1) throw new Error(`Expected exactly one ${mediaTypes.join(' or ')} report artifact.`)
  const artifact = artifacts[0]!
  return { path: artifact.path, text: Buffer.from(artifact.content).toString('utf8') }
}

const browserProbeStepSchema = z.object({
  index: z.number().int().nonnegative(),
  operation: z.enum(['goto', 'click', 'fill', 'press', 'assert_visible', 'assert_text', 'assert_url', 'screenshot']),
  status: z.enum(['passed', 'failed', 'skipped']),
  duration_ms: z.number().int().nonnegative().max(3_600_000),
  message: z.string().trim().max(2_000).optional(),
}).strict()

export class BrowserProbeJsonObservationParser implements CheckOutputParser {
  readonly id = 'browser-probe-json.v1' as const

  parse(input: CheckParseInput): ObservationDraft[] {
    const { text } = textArtifact(input, ['application/vnd.critique.browser-probe+json', 'application/json'])
    let payload: unknown
    try { payload = JSON.parse(text) } catch { throw new Error('Browser Probe artifact is not valid JSON.') }
    const report = z.object({
      schema_version: z.literal('critique.browser-probe-output.v1'),
      recipe_id: z.string().regex(/^dpr_[a-f0-9]{24}$/),
      runtime_digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
      disposition: z.enum(['reproduced', 'not_reproduced']),
      summary: z.string().trim().min(1).max(8_000),
      steps: z.array(browserProbeStepSchema).max(1_000),
    }).strict().parse(payload)
    const recipeFlag = input.check.args.indexOf('--recipe-id')
    if (recipeFlag < 0 || input.check.args[recipeFlag + 1] !== report.recipe_id) {
      throw new Error('Browser Probe report does not match the Resolved Check recipe identity.')
    }
    const runtimeDependencies = input.check.dependencies.filter((dependency) => dependency.kind === 'runtime')
    if (runtimeDependencies.length !== 1 || runtimeDependencies[0]!.digest !== report.runtime_digest) {
      throw new Error('Browser Probe report does not match the attested browser runtime dependency.')
    }
    const expectedExit = report.disposition === 'reproduced' ? 0 : 1
    if (input.result.exit_code !== expectedExit) {
      throw new Error(`Browser Probe disposition ${report.disposition} requires exit code ${expectedExit}.`)
    }
    const indexes = report.steps.map((step) => step.index)
    if (indexes.some((index, position) => index !== position)) throw new Error('Browser Probe step indexes must be contiguous and zero-based.')
    const failed = report.steps.filter((step) => step.status === 'failed').length
    return [observationDraftSchema.parse({
      kind: 'test_result', severity: report.disposition === 'reproduced' ? 'error' : 'info',
      rule_id: `browser.probe.${report.disposition}`, message: report.summary,
      ...(input.check.request.target.paths[0] ? { path: input.check.request.target.paths[0] } : {}),
      metadata: {
        framework: 'critique-browser-probe', recipe_id: report.recipe_id,
        disposition: report.disposition, steps: report.steps.length, failed_steps: failed,
      },
    })]
  }
}

const hyperfineResultSchema = z.object({
  command: z.string().max(8_000),
  mean: z.number().finite().positive(),
  stddev: z.number().finite().nonnegative().nullable().optional(),
  median: z.number().finite().nonnegative(),
  user: z.number().finite().nonnegative(),
  system: z.number().finite().nonnegative(),
  min: z.number().finite().nonnegative(),
  max: z.number().finite().nonnegative(),
  times: z.array(z.number().finite().nonnegative()).min(5).max(1_000).optional(),
  exit_codes: z.array(z.number().int().nullable()).min(1).max(1_000),
  parameters: z.record(z.string(), z.string()).default({}),
}).passthrough()

export class HyperfineJsonObservationParser implements CheckOutputParser {
  readonly id = 'hyperfine-json.v1' as const

  parse(input: CheckParseInput): ObservationDraft[] {
    const { text } = textArtifact(input, ['application/vnd.hyperfine+json', 'application/json'])
    let payload: unknown
    try { payload = JSON.parse(text) } catch { throw new Error('Hyperfine artifact is not valid JSON.') }
    const report = z.object({ results: z.array(hyperfineResultSchema).length(2) }).strict().parse(payload)
    const byRole = new Map(report.results.map((result) => [result.parameters.critique_role, result]))
    const baseline = byRole.get('baseline')
    const candidate = byRole.get('candidate')
    if (!baseline || !candidate || byRole.size !== 2) throw new Error('Hyperfine comparison requires one baseline and one candidate result.')
    if ([...report.results].some((result) => result.exit_codes.some((code) => code !== 0))) {
      throw new Error('Hyperfine comparison contains a failed benchmark invocation.')
    }
    const benchmarkId = candidate.parameters.critique_benchmark_id
    if (!benchmarkId || benchmarkId !== baseline.parameters.critique_benchmark_id || benchmarkId.length > 512) {
      throw new Error('Hyperfine comparison benchmark identity is missing or inconsistent.')
    }
    const threshold = Number(candidate.parameters.critique_max_regression_percent)
    if (!Number.isFinite(threshold) || threshold < 0.1 || threshold > 100) {
      throw new Error('Hyperfine comparison has an invalid regression threshold.')
    }
    if (!baseline.times || !candidate.times) return []
    if (baseline.exit_codes.length !== baseline.times.length || candidate.exit_codes.length !== candidate.times.length) {
      throw new Error('Hyperfine sample and exit-code counts do not match.')
    }
    const baselineStatistics = benchmarkSampleStatistics(baseline.times)
    const candidateStatistics = benchmarkSampleStatistics(candidate.times)
    const baselineDesign = baseline.parameters.critique_sampling_design
    const candidateDesign = candidate.parameters.critique_sampling_design
    if (baselineDesign !== candidateDesign) throw new Error('Hyperfine comparison sampling designs are inconsistent.')
    const paired = baselineDesign === 'alternating_paired_v1'
    if (baselineDesign && !paired) throw new Error('Hyperfine comparison uses an unsupported sampling design.')
    if (paired && baseline.times.length !== candidate.times.length) {
      throw new Error('Paired Hyperfine comparison requires equal sample counts.')
    }
    const difference = candidateStatistics.mean - baselineStatistics.mean
    let standardError: number
    let degreesOfFreedom: number
    if (paired) {
      const differences = candidate.times.map((value, index) => value - baseline.times![index]!)
      const meanDifference = differences.reduce((total, value) => total + value, 0) / differences.length
      const variance = differences.reduce((total, value) => total + (value - meanDifference) ** 2, 0) / (differences.length - 1)
      standardError = Math.sqrt(variance / differences.length)
      degreesOfFreedom = differences.length - 1
    } else {
      const baselineVariance = (baselineStatistics.stddev ** 2) / baseline.times.length
      const candidateVariance = (candidateStatistics.stddev ** 2) / candidate.times.length
      standardError = Math.sqrt(baselineVariance + candidateVariance)
      const denominator = (baselineVariance ** 2) / (baseline.times.length - 1)
        + (candidateVariance ** 2) / (candidate.times.length - 1)
      degreesOfFreedom = denominator === 0 ? Number.POSITIVE_INFINITY
        : ((baselineVariance + candidateVariance) ** 2) / denominator
    }
    const critical = studentTCritical95(degreesOfFreedom)
    const lower = ((difference - critical * standardError) / baselineStatistics.mean) * 100
    const upper = ((difference + critical * standardError) / baselineStatistics.mean) * 100
    if (lower <= threshold && upper > threshold) return []
    const regression = lower > threshold
    const ratio = candidateStatistics.mean / baselineStatistics.mean
    return [observationDraftSchema.parse({
      kind: 'benchmark', severity: regression ? 'warning' : 'info', rule_id: benchmarkId,
      message: regression
        ? `The candidate mean runtime is ${(ratio * 100 - 100).toFixed(2)}% slower and its 95% interval exceeds the ${threshold}% regression threshold.`
        : `The benchmark's 95% interval stays below the ${threshold}% regression threshold.`,
      ...(input.check.request.target.paths[0] ? { path: input.check.request.target.paths[0] } : {}),
      metadata: {
        baseline_mean_seconds: baselineStatistics.mean, candidate_mean_seconds: candidateStatistics.mean,
        regression_percent: Math.round((ratio * 100 - 100) * 10_000) / 10_000,
        interval_lower_percent: Math.round(lower * 10_000) / 10_000,
        interval_upper_percent: Math.round(upper * 10_000) / 10_000,
        threshold_percent: threshold, baseline_samples: baseline.times.length, candidate_samples: candidate.times.length,
        sampling_design: paired ? 'alternating_paired_v1' : 'independent',
        confidence_degrees_of_freedom: Number.isFinite(degreesOfFreedom)
          ? Math.round(degreesOfFreedom * 10_000) / 10_000 : 'infinite',
      },
    })]
  }
}

function studentTCritical95(degreesOfFreedom: number): number {
  if (!Number.isFinite(degreesOfFreedom)) return 1.959963984540054
  const table = [
    Number.POSITIVE_INFINITY, 12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262,
    2.228, 2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11, 2.101, 2.093,
    2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042,
  ]
  if (degreesOfFreedom <= 30) return table[Math.max(1, Math.floor(degreesOfFreedom))]!
  if (degreesOfFreedom <= 40) return 2.021
  if (degreesOfFreedom <= 60) return 2
  if (degreesOfFreedom <= 120) return 1.98
  return 1.959963984540054
}

function benchmarkSampleStatistics(values: readonly number[]): { mean: number; stddev: number } {
  const mean = values.reduce((total, value) => total + value, 0) / values.length
  if (!Number.isFinite(mean) || mean <= 0) throw new Error('Benchmark samples must have a positive finite mean.')
  const variance = values.reduce((total, value) => total + (value - mean) ** 2, 0) / (values.length - 1)
  return { mean, stddev: Math.sqrt(variance) }
}

function repositoryPath(check: ResolvedCheck, reportedPath: string): string | undefined {
  let normalized = reportedPath.replaceAll('\\', '/')
  if (normalized.startsWith('file://')) {
    try { normalized = decodeURIComponent(new URL(normalized).pathname) } catch { return undefined }
  }
  const candidates = [...new Set(check.request.target.paths)].sort((left, right) => right.length - left.length)
  for (const candidate of candidates) {
    const projectRelative = check.cwd === '.' || !candidate.startsWith(`${check.cwd}/`)
      ? candidate
      : candidate.slice(check.cwd.length + 1)
    if (normalized === candidate || normalized.endsWith(`/${candidate}`)
      || normalized === projectRelative || normalized.endsWith(`/${projectRelative}`)) return candidate
  }
  return undefined
}

const sarifRegionSchema = z.object({
  startLine: z.number().int().positive().optional(),
  endLine: z.number().int().positive().optional(),
}).passthrough()
const sarifLocationSchema = z.object({
  physicalLocation: z.object({
    artifactLocation: z.object({ uri: z.string().optional() }).passthrough().optional(),
    region: sarifRegionSchema.optional(),
  }).passthrough().optional(),
}).passthrough()
const sarifResultSchema = z.object({
  ruleId: z.string().trim().min(1).max(512).optional(),
  level: z.enum(['none', 'note', 'warning', 'error']).optional(),
  message: z.object({ text: z.string().optional(), markdown: z.string().optional() }).passthrough(),
  locations: z.array(sarifLocationSchema).max(100).default([]),
  properties: z.record(z.string(), z.unknown()).optional(),
}).passthrough()
const sarifRuleSchema = z.object({
  id: z.string().trim().min(1).max(512),
  properties: z.record(z.string(), z.unknown()).optional(),
}).passthrough()
const sarifRunSchema = z.object({
  tool: z.object({ driver: z.object({
    name: z.string().trim().min(1).max(255),
    rules: z.array(sarifRuleSchema).max(100_000).default([]),
  }).passthrough() }).passthrough(),
  results: z.array(sarifResultSchema).max(100_000).default([]),
}).passthrough()

function numericProperty(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value)
  return undefined
}

function sarifSeverity(
  level: z.infer<typeof sarifResultSchema>['level'],
  resultProperties: Record<string, unknown> | undefined,
  ruleProperties: Record<string, unknown> | undefined,
): ObservationDraft['severity'] {
  const score = numericProperty(resultProperties?.['security-severity'])
    ?? numericProperty(ruleProperties?.['security-severity'])
    ?? numericProperty(resultProperties?.['cvss'])
    ?? numericProperty(ruleProperties?.['cvss'])
  if (score !== undefined) {
    if (score >= 9) return 'critical'
    if (score >= 7) return 'error'
    if (score >= 4) return 'warning'
    return 'info'
  }
  if (level === 'error') return 'error'
  if (level === 'warning') return 'warning'
  return 'info'
}

function sarifKind(check: ResolvedCheck): ObservationDraft['kind'] {
  if (check.request.capability === 'scan.dependencies') return 'vulnerability'
  if (check.request.capability === 'scan.secrets') return 'secret'
  if (['contract.openapi', 'contract.protobuf', 'contract.graphql'].includes(check.request.capability)) return 'contract_change'
  return 'diagnostic'
}

export class SarifObservationParser implements CheckOutputParser {
  readonly id = 'sarif.v2.1.0' as const

  parse(input: CheckParseInput): ObservationDraft[] {
    let payload: unknown
    try { payload = JSON.parse(input.output.stdout || '{}') } catch { throw new Error('SARIF output is not valid JSON.') }
    const report = z.object({
      version: z.literal('2.1.0'),
      runs: z.array(sarifRunSchema).max(1_000),
    }).passthrough().parse(payload)
    const observations: ObservationDraft[] = []
    for (const run of report.runs) {
      const rules = new Map(run.tool.driver.rules.map((rule) => [rule.id, rule]))
      for (const result of run.results) {
        const location = result.locations[0]?.physicalLocation
        const reportedPath = location?.artifactLocation?.uri
        const path = reportedPath ? repositoryPath(input.check, reportedPath) : undefined
        const startLine = location?.region?.startLine
        const endLine = location?.region?.endLine
        const rule = result.ruleId ? rules.get(result.ruleId) : undefined
        const message = (result.message.text ?? result.message.markdown ?? result.ruleId ?? 'SARIF finding').trim()
        observations.push(observationDraftSchema.parse({
          kind: sarifKind(input.check),
          severity: sarifSeverity(result.level, result.properties, rule?.properties),
          message,
          ...(result.ruleId ? { rule_id: result.ruleId } : {}),
          ...(path ? { path } : {}),
          ...(startLine ? { start_line: startLine, end_line: Math.max(startLine, endLine ?? startLine) } : {}),
          metadata: {
            tool: run.tool.driver.name,
            sarif_level: result.level ?? 'none',
            location_resolved: Boolean(path),
          },
        }))
      }
    }
    return observations
  }
}

const gitleaksFindingSchema = z.object({
  RuleID: z.string().trim().min(1).max(255),
  File: z.string().trim().max(4_096).optional(),
  StartLine: z.number().int().min(1).optional(),
  EndLine: z.number().int().min(1).optional(),
}).passthrough()

function gitleaksSeverity(ruleId: string): ObservationDraft['severity'] {
  const normalized = ruleId.toLowerCase()
  if (normalized.includes('private-key') || normalized.includes('private_key')) return 'critical'
  return 'error'
}

const shellcheckFindingSchema = z.object({
  file: z.string().trim().max(4_096).optional(),
  line: z.number().int().min(1).optional(),
  endLine: z.number().int().min(1).optional(),
  column: z.number().int().min(0).optional(),
  endColumn: z.number().int().min(0).optional(),
  level: z.enum(['error', 'warning', 'info', 'style']),
  code: z.number().int(),
  message: z.string().trim().min(1).max(8_000),
}).passthrough()

function shellcheckSeverity(level: z.infer<typeof shellcheckFindingSchema>['level']): ObservationDraft['severity'] {
  if (level === 'error') return 'error'
  if (level === 'warning') return 'warning'
  return 'info'
}

export class ShellcheckJsonObservationParser implements CheckOutputParser {
  readonly id = 'shellcheck-json.v1' as const

  parse(input: CheckParseInput): ObservationDraft[] {
    const stdout = input.output.stdout.trim()
    if (!stdout) return []
    let payload: unknown
    try { payload = JSON.parse(stdout) } catch { throw new Error('ShellCheck report is not valid JSON.') }
    const findings = z.array(shellcheckFindingSchema).max(500).parse(payload ?? [])
    const observations: ObservationDraft[] = []
    for (const finding of findings) {
      const path = finding.file ? repositoryPath(input.check, finding.file) : undefined
      const startLine = finding.line
      const endLine = Math.max(startLine ?? 1, finding.endLine ?? startLine ?? 1)
      observations.push(observationDraftSchema.parse({
        kind: 'diagnostic',
        rule_id: `SC${finding.code}`,
        severity: shellcheckSeverity(finding.level),
        message: finding.message,
        ...(path ? { path } : {}),
        ...(startLine ? { start_line: startLine, end_line: endLine } : {}),
        metadata: { tool: 'shellcheck', location_resolved: Boolean(path) },
      }))
    }
    return observations
  }
}

export class GitleaksJsonObservationParser implements CheckOutputParser {
  readonly id = 'gitleaks-json.v1' as const

  parse(input: CheckParseInput): ObservationDraft[] {
    const stdout = input.output.stdout.trim()
    if (!stdout) return []
    let payload: unknown
    try { payload = JSON.parse(stdout) } catch { throw new Error('Gitleaks report is not valid JSON.') }
    const findings = z.array(gitleaksFindingSchema).max(500).parse(payload ?? [])
    const observations: ObservationDraft[] = []
    for (const finding of findings) {
      const path = finding.File ? repositoryPath(input.check, finding.File) : undefined
      const startLine = finding.StartLine
      const endLine = Math.max(startLine ?? 1, finding.EndLine ?? startLine ?? 1)
      observations.push(observationDraftSchema.parse({
        kind: 'secret',
        rule_id: finding.RuleID,
        severity: gitleaksSeverity(finding.RuleID),
        message: `Secret scanning matched rule ${finding.RuleID}.`,
        ...(path ? { path } : {}),
        ...(startLine ? { start_line: startLine, end_line: endLine } : {}),
        metadata: { tool: 'gitleaks', location_resolved: Boolean(path) },
      }))
    }
    return observations
  }
}

type CoverageUnit = { start: number; end: number; hits: number }

function coverageObservations(check: ResolvedCheck, unitsByPath: ReadonlyMap<string, readonly CoverageUnit[]>, unitName: 'lines' | 'blocks'): ObservationDraft[] {
  const observations: ObservationDraft[] = []
  for (const region of check.request.target.regions) {
    const overlapping = (unitsByPath.get(region.path) ?? []).filter((unit) => unit.end >= region.start_line && unit.start <= region.end_line)
    const deduplicated = new Map<string, CoverageUnit>()
    for (const unit of overlapping) {
      const key = `${unit.start}:${unit.end}`
      const prior = deduplicated.get(key)
      if (!prior || unit.hits > prior.hits) deduplicated.set(key, unit)
    }
    const units = [...deduplicated.values()]
    if (units.length === 0) continue
    const covered = units.filter((unit) => unit.hits > 0).length
    const uncovered = units.length - covered
    const percentage = Math.round((covered / units.length) * 10_000) / 100
    observations.push(observationDraftSchema.parse({
      kind: 'coverage', severity: uncovered > 0 ? 'warning' : 'info', path: region.path,
      start_line: region.start_line, end_line: region.end_line,
      message: uncovered > 0
        ? `${uncovered} of ${units.length} instrumented ${unitName} in the changed region were not executed.`
        : `All ${units.length} instrumented ${unitName} in the changed region were executed.`,
      metadata: {
        unit: unitName, covered, uncovered, instrumented: units.length, coverage_percent: percentage,
      },
    }))
  }
  return observations
}

function parseLcov(input: CheckParseInput): ObservationDraft[] {
  const { text } = textArtifact(input, ['application/lcov', 'text/plain'])
  const units = new Map<string, CoverageUnit[]>()
  let current: string | undefined
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('SF:')) current = repositoryPath(input.check, line.slice(3).trim())
    else if (line === 'end_of_record') current = undefined
    else if (current && line.startsWith('DA:')) {
      const [lineNumber, hits] = line.slice(3).split(',').map(Number)
      if (Number.isInteger(lineNumber) && lineNumber! > 0 && Number.isFinite(hits)) {
        const values = units.get(current) ?? []
        values.push({ start: lineNumber!, end: lineNumber!, hits: Math.max(0, hits!) })
        units.set(current, values)
      }
    }
  }
  return coverageObservations(input.check, units, 'lines')
}

export class LcovObservationParser implements CheckOutputParser {
  readonly id = 'lcov.v1' as const
  parse(input: CheckParseInput): ObservationDraft[] { return parseLcov(input) }
}

const javascriptCoverageRegionSchema = z.object({
  path: checkRelativePathSchema,
  start_line: z.number().int().positive(),
  end_line: z.number().int().positive(),
}).strict().refine((value) => value.end_line >= value.start_line, { path: ['end_line'], message: 'Invalid region bounds.' })

export class AttestedLcovObservationParser implements CheckOutputParser {
  readonly id = 'attested-lcov.v1' as const

  parse(input: CheckParseInput): ObservationDraft[] {
    const { text } = textArtifact(input, ['application/vnd.critique.javascript-coverage+json'])
    let payload: unknown
    try { payload = JSON.parse(text) } catch { throw new Error('JavaScript Coverage attestation is not valid JSON.') }
    const report = z.object({
      schema_version: z.literal('critique.javascript-coverage-output.v1'),
      recipe_id: z.string().regex(/^dpr_[a-f0-9]{24}$/),
      runtime_digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
      runtime_version: z.string().regex(/^v(?:2[0-9]|[3-9][0-9]|[1-9][0-9]{2,})\.[0-9]+\.[0-9]+$/),
      runner: z.literal('node-test'),
      test_files: z.array(checkRelativePathSchema).min(1).max(200),
      test_name_patterns: z.array(z.string().trim().min(1).max(512)).max(100),
      regions: z.array(javascriptCoverageRegionSchema).min(1).max(500),
      test_status: z.enum(['passed', 'failed']),
      test_exit_code: z.number().int().min(0).max(255),
    }).strict().parse(payload)
    const canonical = (items: readonly string[]) => new Set(items).size === items.length
      && canonicalCritiqueJson([...items].sort()) === canonicalCritiqueJson(items)
    if (!canonical(report.test_files) || !canonical(report.test_name_patterns)) {
      throw new Error('JavaScript Coverage attestation test selection is not canonical.')
    }
    const recipeFlag = input.check.args.indexOf('--recipe-id')
    if (recipeFlag < 0 || input.check.args[recipeFlag + 1] !== report.recipe_id) {
      throw new Error('JavaScript Coverage attestation does not match the Resolved Check recipe identity.')
    }
    const runtimeDependencies = input.check.dependencies.filter((dependency) => dependency.kind === 'runtime')
    if (runtimeDependencies.length !== 1 || runtimeDependencies[0]!.digest !== report.runtime_digest) {
      throw new Error('JavaScript Coverage attestation does not match the attested runtime dependency.')
    }
    const expectedRegions: string[] = []
    for (let index = 0; index < input.check.args.length; index += 1) {
      if (input.check.args[index] === '--region') expectedRegions.push(input.check.args[index + 1] ?? '')
    }
    const attestedRegions = report.regions.map((region) => `${region.path}:${region.start_line}-${region.end_line}`)
    if (new Set(attestedRegions).size !== attestedRegions.length
      || canonicalCritiqueJson(attestedRegions) !== canonicalCritiqueJson(expectedRegions)) {
      throw new Error('JavaScript Coverage attestation does not match the Resolved Check regions.')
    }
    if ((report.test_status === 'passed') !== (report.test_exit_code === 0)) {
      throw new Error('JavaScript Coverage attestation test status contradicts its test exit code.')
    }
    const expectedDriverExit = report.test_status === 'passed' ? 0 : 1
    if (input.result.exit_code !== expectedDriverExit) {
      throw new Error(`JavaScript Coverage test status ${report.test_status} requires driver exit code ${expectedDriverExit}.`)
    }
    return parseLcov(input)
  }
}

const coveragePyFileSchema = z.object({
  executed_lines: z.array(z.number().int().positive()).default([]),
  missing_lines: z.array(z.number().int().positive()).default([]),
}).passthrough()

export class CoveragePyJsonObservationParser implements CheckOutputParser {
  readonly id = 'coverage-py-json.v1' as const

  parse(input: CheckParseInput): ObservationDraft[] {
    const { text } = textArtifact(input, ['application/vnd.coverage.py+json', 'application/json'])
    let payload: unknown
    try { payload = JSON.parse(text) } catch { throw new Error('coverage.py artifact is not valid JSON.') }
    const report = z.object({ files: z.record(z.string(), coveragePyFileSchema) }).passthrough().parse(payload)
    const units = new Map<string, CoverageUnit[]>()
    for (const [path, file] of Object.entries(report.files)) {
      const resolved = repositoryPath(input.check, path)
      if (!resolved) continue
      const hits = new Map<number, number>()
      for (const line of file.executed_lines) hits.set(line, 1)
      for (const line of file.missing_lines) if (!hits.has(line)) hits.set(line, 0)
      units.set(resolved, [...hits].map(([line, count]) => ({ start: line, end: line, hits: count })))
    }
    return coverageObservations(input.check, units, 'lines')
  }
}

const goCoverageLine = /^(.*):(\d+)\.\d+,(\d+)\.\d+\s+\d+\s+(\d+)$/

export class GoCoverprofileObservationParser implements CheckOutputParser {
  readonly id = 'go-coverprofile.v1' as const

  parse(input: CheckParseInput): ObservationDraft[] {
    const { text } = textArtifact(input, ['text/vnd.golang.coverprofile', 'text/plain'])
    const units = new Map<string, CoverageUnit[]>()
    for (const line of text.split(/\r?\n/).slice(1)) {
      const match = goCoverageLine.exec(line.trim())
      if (!match) continue
      const path = repositoryPath(input.check, match[1]!)
      if (!path) continue
      const values = units.get(path) ?? []
      values.push({ start: Number(match[2]), end: Number(match[3]), hits: Number(match[4]) })
      units.set(path, values)
    }
    return coverageObservations(input.check, units, 'blocks')
  }
}

const mutationPositionSchema = z.object({
  line: z.number().int().positive(), column: z.number().int().positive(),
}).passthrough()
const mutationResultSchema = z.object({
  id: z.string(),
  mutatorName: z.string(),
  location: z.object({ start: mutationPositionSchema, end: mutationPositionSchema }).passthrough(),
  status: z.enum(['Killed', 'Survived', 'NoCoverage', 'CompileError', 'RuntimeError', 'Timeout', 'Ignored', 'Pending']),
}).passthrough()
const mutationFileSchema = z.object({ mutants: z.array(mutationResultSchema).max(100_000) }).passthrough()

export class MutationTestingReportObservationParser implements CheckOutputParser {
  readonly id = 'mutation-testing-report.v2' as const

  parse(input: CheckParseInput): ObservationDraft[] {
    const { text } = textArtifact(input, ['application/vnd.mutation-testing-report+json', 'application/json'])
    let payload: unknown
    try { payload = JSON.parse(text) } catch { throw new Error('Mutation testing report artifact is not valid JSON.') }
    const report = z.object({
      schemaVersion: z.string().regex(/^2(?:\.\d+){0,2}$/),
      files: z.record(z.string(), mutationFileSchema),
    }).passthrough().parse(payload)
    const byPath = new Map<string, z.infer<typeof mutationResultSchema>[]>()
    for (const [reportedPath, file] of Object.entries(report.files)) {
      const path = repositoryPath(input.check, reportedPath)
      if (path) byPath.set(path, file.mutants)
    }
    const observations: ObservationDraft[] = []
    for (const region of input.check.request.target.regions) {
      const mutants = (byPath.get(region.path) ?? []).filter((mutant) =>
        mutant.location.end.line >= region.start_line && mutant.location.start.line <= region.end_line)
      const killed = mutants.filter((mutant) => mutant.status === 'Killed').length
      const survived = mutants.filter((mutant) => mutant.status === 'Survived').length
      const noCoverage = mutants.filter((mutant) => mutant.status === 'NoCoverage').length
      const invalid = mutants.filter((mutant) => ['CompileError', 'RuntimeError', 'Timeout'].includes(mutant.status)).length
      const assessed = killed + survived + noCoverage
      if (assessed === 0) continue
      const weak = survived + noCoverage
      observations.push(observationDraftSchema.parse({
        kind: 'mutation', severity: weak > 0 ? 'warning' : 'info', path: region.path,
        start_line: region.start_line, end_line: region.end_line,
        message: weak > 0
          ? `${weak} of ${assessed} assessed mutants in the changed region survived or had no test coverage.`
          : `All ${assessed} assessed mutants in the changed region were killed.`,
        metadata: { assessed, killed, survived, no_coverage: noCoverage, invalid },
      }))
    }
    return observations
  }
}

export function defaultCheckOutputParsers(): CheckOutputParser[] {
  return [
    new ExitCodeObservationParser(),
    new CanonicalJsonObservationParser(),
    new RipgrepJsonObservationParser(),
    new AstGrepJsonObservationParser(),
    new BufBreakingJsonObservationParser(),
    new ContractStateObservationParser(),
    new DependencyCruiserJsonObservationParser(),
    new GraphQlInspectorJsonObservationParser(),
    new SarifObservationParser(),
    new GitleaksJsonObservationParser(),
    new ShellcheckJsonObservationParser(),
    new PlaywrightJsonObservationParser(),
    new BrowserProbeJsonObservationParser(),
    new HyperfineJsonObservationParser(),
    new LcovObservationParser(),
    new AttestedLcovObservationParser(),
    new CoveragePyJsonObservationParser(),
    new GoCoverprofileObservationParser(),
    new MutationTestingReportObservationParser(),
  ]
}
