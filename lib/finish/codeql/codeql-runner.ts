import { createHash } from 'node:crypto'

import { evidenceSchema, type Evidence, type StateRef } from '@critique/protocol'

export type CodeqlLanguage = 'javascript' | 'python' | 'go' | 'java' | 'cpp' | 'csharp' | 'ruby' | 'swift'

const EXTENSION_LANGUAGES: Record<string, CodeqlLanguage> = {
  '.js': 'javascript', '.jsx': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript',
  '.ts': 'javascript', '.tsx': 'javascript', '.mts': 'javascript', '.cts': 'javascript',
  '.py': 'python',
  '.go': 'go',
  '.java': 'java', '.kt': 'java', '.scala': 'java',
  '.cpp': 'cpp', '.cc': 'cpp', '.cxx': 'cpp', '.c': 'cpp', '.h': 'cpp', '.hpp': 'cpp',
  '.cs': 'csharp',
  '.rb': 'ruby',
  '.swift': 'swift',
}

export function detectCodeqlLanguages(paths: readonly string[], maxLanguages = 3): CodeqlLanguage[] {
  const found: CodeqlLanguage[] = []
  for (const path of paths) {
    const dot = path.lastIndexOf('.')
    if (dot < 0) continue
    const language = EXTENSION_LANGUAGES[path.slice(dot).toLowerCase()]
    if (language && !found.includes(language)) found.push(language)
    if (found.length >= maxLanguages) break
  }
  return found
}

/**
 * Licence gate: CodeQL is free for public repositories and for private
 * repositories covered by GitHub Code Security / GHAS. Private use without
 * a declared licence is not allowed, whatever the entitlement says.
 */
export function checkCodeqlLicence(input: {
  isPublicRepo: boolean
  hasDeclaredGhasLicence: boolean
}): { allowed: boolean; reason: string } {
  if (input.isPublicRepo) return { allowed: true, reason: 'public repository: CodeQL is free to use' }
  if (input.hasDeclaredGhasLicence) return { allowed: true, reason: 'GitHub Code Security / GHAS declared by the organization' }
  return {
    allowed: false,
    reason: 'CodeQL on a private repository requires a declared GitHub Code Security / GHAS licence',
  }
}

export type CodeqlCommandRunner = {
  run(argv: readonly string[], options: { cwd: string; timeoutMs: number }): Promise<{ exitCode: number; stdout: string; stderr: string; durationMs: number }>
}

export type CodeqlFinding = {
  ruleId: string
  message: string
  path: string
  startLine: number
  endLine: number
  /** Source→sink trail rendered from SARIF codeFlows, when present. */
  flowPath?: string
  severity: 'error' | 'warning' | 'note'
}

type SarifLocation = { physicalLocation?: { artifactLocation?: { uri?: string }; region?: { startLine?: number; endLine?: number } } }
type SarifResult = {
  ruleId?: string
  level?: string
  message?: { text?: string }
  locations?: SarifLocation[]
  codeFlows?: Array<{ threadFlows?: Array<{ locations?: SarifLocation[] }> }>
}

function locationText(location: SarifLocation | undefined): string | undefined {
  const uri = location?.physicalLocation?.artifactLocation?.uri
  const line = location?.physicalLocation?.region?.startLine
  if (!uri) return undefined
  return line ? `${uri}:${line}` : uri
}

/** Parse CodeQL SARIF into findings with source→sink flow paths preserved. */
export function parseCodeqlSarif(sarifText: string, bounds: { maxFindings?: number } = {}): CodeqlFinding[] {
  const maxFindings = Math.max(1, Math.min(bounds.maxFindings ?? 200, 5_000))
  const report = JSON.parse(sarifText) as { runs?: Array<{ results?: SarifResult[] }> }
  const findings: CodeqlFinding[] = []
  for (const run of report.runs ?? []) {
    for (const result of run.results ?? []) {
      if (findings.length >= maxFindings) return findings
      const location = result.locations?.[0]
      const path = location?.physicalLocation?.artifactLocation?.uri
      if (!path || path.includes('\0')) continue
      const startLine = location?.physicalLocation?.region?.startLine ?? 1
      const endLine = location?.physicalLocation?.region?.endLine ?? startLine
      const flowLocations = (result.codeFlows?.[0]?.threadFlows?.[0]?.locations ?? [])
        .map(locationText)
        .filter((item): item is string => Boolean(item))
      findings.push({
        ruleId: result.ruleId ?? 'codeql/unknown',
        message: (result.message?.text ?? result.ruleId ?? 'CodeQL finding').trim().slice(0, 1_000),
        path, startLine, endLine: Math.max(startLine, endLine),
        ...(flowLocations.length > 1 ? { flowPath: flowLocations.join(' → ') } : {}),
        severity: result.level === 'error' ? 'error' : result.level === 'warning' ? 'warning' : 'note',
      })
    }
  }
  return findings.sort((a, b) => a.path.localeCompare(b.path) || a.startLine - b.startLine || a.ruleId.localeCompare(b.ruleId))
}

function digest(text: string): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(text).digest('hex')}`
}

export type CodeqlRunRecord = {
  language: CodeqlLanguage
  status: 'evidence' | 'skipped' | 'inconclusive'
  findings: CodeqlFinding[]
  evidence: Evidence[]
  command: string
  duration_ms: number
  note?: string
}

export const CODEQL_RUNNER_VERSION = 'critique/codeql-v1'
export const DEFAULT_CODEQL_TIMEOUT_MS = 900_000
export const MAX_CODEQL_TIMEOUT_MS = 1_800_000

/**
 * Two-step CodeQL run (database create, then analyze with the default
 * security query suite) through an injected runner — a local exec in tests
 * faked, a Boat sandbox handle in production. Gated by the explicit
 * `codeql` option, the deep profile, and the licence check.
 */
export async function runCodeql(options: {
  runId: string
  state: StateRef
  depth: string
  /** Explicit opt-in ({ codeql?: boolean }); defaults false. */
  codeql?: boolean
  isPublicRepo: boolean
  hasDeclaredGhasLicence: boolean
  repositoryRoot: string
  cwd?: string
  languages?: readonly CodeqlLanguage[]
  targetPaths?: readonly string[]
  timeoutMs?: number
  runner: CodeqlCommandRunner
}): Promise<CodeqlRunRecord[]> {
  const languages = options.languages?.length ? [...options.languages] : detectCodeqlLanguages(options.targetPaths ?? [])
  const timeoutMs = Math.max(10_000, Math.min(options.timeoutMs ?? DEFAULT_CODEQL_TIMEOUT_MS, MAX_CODEQL_TIMEOUT_MS))
  const skipAll = (note: string): CodeqlRunRecord[] => languages.map((language) => ({
    language, status: 'skipped', findings: [], evidence: [], command: '', duration_ms: 0, note,
  }))
  if (options.codeql !== true) return skipAll('codeql not enabled (codeql option is false)')
  if (options.depth !== 'paranoid' && options.depth !== 'deep') return skipAll(`codeql runs only on the deep profile (got ${options.depth})`)
  const licence = checkCodeqlLicence({ isPublicRepo: options.isPublicRepo, hasDeclaredGhasLicence: options.hasDeclaredGhasLicence })
  if (!licence.allowed) return skipAll(licence.reason)
  if (languages.length === 0) return []

  const records: CodeqlRunRecord[] = []
  for (const language of languages) {
    const dbPath = `/tmp/critique-codeql-${language}`
    const createArgv = ['codeql', 'database', 'create', dbPath, `--language=${language}`, '--source-root=.', '--overwrite']
    // No --output: SARIF streams to stdout for the runner to parse.
    const analyzeArgv = ['codeql', 'database', 'analyze', dbPath, '--format=sarifv2.1.0', '--rerun']
    const record: CodeqlRunRecord = {
      language, status: 'inconclusive', findings: [], evidence: [],
      command: createArgv.join(' '), duration_ms: 0,
    }
    records.push(record)
    const cwd = options.cwd ?? '.'
    const created = await options.runner.run(createArgv, { cwd, timeoutMs }).catch((error: unknown) => ({
      exitCode: 127, stdout: '', stderr: error instanceof Error ? error.message : String(error), durationMs: 0,
    }))
    record.duration_ms += created.durationMs
    if (created.exitCode !== 0) {
      record.note = `codeql database create failed for ${language}: ${(created.stderr || created.stdout).slice(0, 300)}`
      continue
    }
    record.command = analyzeArgv.join(' ')
    const analyzed = await options.runner.run(analyzeArgv, { cwd, timeoutMs }).catch((error: unknown) => ({
      exitCode: 127, stdout: '', stderr: error instanceof Error ? error.message : String(error), durationMs: 0,
    }))
    record.duration_ms += analyzed.durationMs
    if (analyzed.exitCode !== 0) {
      record.note = `codeql database analyze failed for ${language}: ${(analyzed.stderr || analyzed.stdout).slice(0, 300)}`
      continue
    }
    let findings: CodeqlFinding[] = []
    try {
      findings = parseCodeqlSarif(analyzed.stdout)
    } catch {
      record.note = `codeql analyze for ${language} did not emit parseable SARIF on stdout`
      continue
    }
    record.findings = findings
    record.status = findings.length > 0 ? 'evidence' : 'inconclusive'
    if (findings.length === 0) record.note = `no CodeQL findings for ${language}`
    for (const finding of findings) {
      const output = finding.flowPath ? `${finding.message}\nflow: ${finding.flowPath}` : finding.message
      record.evidence.push(evidenceSchema.parse({
        id: `ev_${createHash('sha256').update(JSON.stringify({
          runId: options.runId, language, ruleId: finding.ruleId, path: finding.path,
          startLine: finding.startLine, tree_digest: options.state.tree_digest,
        })).digest('hex').slice(0, 24)}`,
        type: 'deterministic_command',
        trust_domain: 'critique_executed',
        claim: `CodeQL ${finding.ruleId} at ${finding.path}:${finding.startLine}: ${finding.message}`.slice(0, 500),
        command: record.command,
        exit_code: 0,
        cwd: '.',
        duration_ms: Math.max(0, Math.round(record.duration_ms)),
        output_digest: digest(output),
        output_summary: output.slice(0, 4_000),
        state: options.state,
        relevant_paths: [finding.path],
        dependency_paths: [],
        tool_version: CODEQL_RUNNER_VERSION,
        reproduced_by: [],
        created_by: 'critique',
        created_at: new Date().toISOString(),
      }))
    }
  }
  return records
}
