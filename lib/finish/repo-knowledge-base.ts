import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import type { RepositoryIntelligenceSnapshot } from '@critique/protocol'
import { redactCapsuleText } from '../change-capsule/index.ts'
import type { GitHistoryIntelligence } from './git-history-intelligence.ts'

export type RepoKnowledgeArea = {
  id: string
  directory: string
  files: string[]
  exported_symbols: string[]
  entrypoint_paths: string[]
  test_files: string[]
  risk_tags: string[]
}

export type RevertIncident = {
  id: string
  commit_sha: string | null
  affected_paths: string[]
  affected_symbols: string[]
  summary: string
  recorded_at: string
  retired: boolean
}

export type ContractInvariant = {
  id: string
  summary: string
  applicable_paths: string[]
  applicable_symbols: string[]
  verification_status: 'historical_requires_verification'
  provenance: string
  created_at: string
  expires_at: string
  retired: boolean
  retired_at: string | null
}

export type DismissalPattern = {
  id: string
  summary: string
  guard_condition: string
  applicable_paths: string[]
  applicable_symbols: string[]
  created_at: string
  expires_at: string | null
  retired: boolean
}

export type RepoKnowledgeBase = {
  schema_version: 'critique.repo-knowledge-base.v1'
  repository_key: string
  updated_at: string
  areas: RepoKnowledgeArea[]
  reverts_and_incidents: RevertIncident[]
  contract_invariants: ContractInvariant[]
  dismissal_patterns: DismissalPattern[]
}

export type RelevantKnowledge = {
  areas: RepoKnowledgeArea[]
  reverts_and_incidents: RevertIncident[]
  contract_invariants: ContractInvariant[]
  dismissal_patterns: DismissalPattern[]
}

const ENTRYPOINT_PATTERN = /(^|\/)(index|main|app|cli|server|entry)\.[^.]+$/
const RISK_TAG_RULES: Array<{ pattern: RegExp; tag: string }> = [
  { pattern: /(^|\/)(auth|session|identity|login|oauth|token)/i, tag: 'authentication' },
  { pattern: /(^|\/)(payment|billing|checkout|invoice|stripe)/i, tag: 'financial' },
  { pattern: /(^|\/)(crypto|secret|credential|signing|encryption)/i, tag: 'security-sensitive' },
  { pattern: /(^|\/)(db|database|migration|schema|sql|prisma)/i, tag: 'data-model' },
  { pattern: /(^|\/)(api|server|route|handler|controller)/i, tag: 'service-boundary' },
  { pattern: /(^|\/)(queue|worker|job|schedule)/i, tag: 'async-processing' },
]

function redact(text: string, maxLength = 2_000): string {
  return redactCapsuleText(text).text.replace(/\s+/g, ' ').trim().slice(0, maxLength)
}

function repositoryPath(root: string, repositoryKey: string): string {
  const digest = createHash('sha256').update(repositoryKey).digest('hex')
  return join(root, `${digest}.json`)
}

function stableId(prefix: string, seed: unknown): string {
  return `${prefix}_${createHash('sha256').update(JSON.stringify(seed)).digest('hex').slice(0, 24)}`
}

function emptyKnowledgeBase(repositoryKey: string, now: Date): RepoKnowledgeBase {
  return {
    schema_version: 'critique.repo-knowledge-base.v1',
    repository_key: repositoryKey,
    updated_at: now.toISOString(),
    areas: [],
    reverts_and_incidents: [],
    contract_invariants: [],
    dismissal_patterns: [],
  }
}

function parseKnowledgeBase(value: unknown): RepoKnowledgeBase {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid repo knowledge base.')
  const item = value as RepoKnowledgeBase
  if (item.schema_version !== 'critique.repo-knowledge-base.v1' || !item.repository_key) {
    throw new Error('Unsupported repo knowledge base file.')
  }
  return {
    schema_version: item.schema_version,
    repository_key: item.repository_key,
    updated_at: typeof item.updated_at === 'string' ? item.updated_at : new Date(0).toISOString(),
    areas: Array.isArray(item.areas) ? item.areas : [],
    reverts_and_incidents: Array.isArray(item.reverts_and_incidents) ? item.reverts_and_incidents : [],
    contract_invariants: Array.isArray(item.contract_invariants) ? item.contract_invariants : [],
    dismissal_patterns: Array.isArray(item.dismissal_patterns) ? item.dismissal_patterns : [],
  }
}

function redactKnowledgeBase(kb: RepoKnowledgeBase): RepoKnowledgeBase {
  return {
    ...kb,
    areas: kb.areas.map((area) => ({
      ...area,
      files: [...area.files].slice(0, 500),
      exported_symbols: area.exported_symbols.map((s) => redact(s, 512)).slice(0, 500),
      entrypoint_paths: [...area.entrypoint_paths].slice(0, 100),
      test_files: [...area.test_files].slice(0, 500),
      risk_tags: [...new Set(area.risk_tags.map((t) => redact(t, 128)))].sort(),
    })),
    reverts_and_incidents: kb.reverts_and_incidents.map((incident) => ({
      ...incident,
      summary: redact(incident.summary),
      affected_paths: [...new Set(incident.affected_paths)].slice(0, 100),
      affected_symbols: incident.affected_symbols.map((s) => redact(s, 512)).slice(0, 100),
    })),
    contract_invariants: kb.contract_invariants.map((invariant) => ({
      ...invariant,
      summary: redact(invariant.summary),
      provenance: redact(invariant.provenance),
      applicable_paths: [...new Set(invariant.applicable_paths)].slice(0, 100),
      applicable_symbols: invariant.applicable_symbols.map((s) => redact(s, 512)).slice(0, 100),
      verification_status: 'historical_requires_verification' as const,
    })),
    dismissal_patterns: kb.dismissal_patterns.map((pattern) => ({
      ...pattern,
      summary: redact(pattern.summary),
      guard_condition: redact(pattern.guard_condition),
      applicable_paths: [...new Set(pattern.applicable_paths)].slice(0, 100),
      applicable_symbols: pattern.applicable_symbols.map((s) => redact(s, 512)).slice(0, 100),
    })),
  }
}

function compileAreas(snapshot: RepositoryIntelligenceSnapshot): RepoKnowledgeArea[] {
  const byDirectory = new Map<string, RepoKnowledgeArea>()
  for (const file of snapshot.files) {
    const slash = file.path.lastIndexOf('/')
    const directory = slash >= 0 ? file.path.slice(0, slash) : '.'
    let area = byDirectory.get(directory)
    if (!area) {
      area = {
        id: stableId('area', file.path.slice(0, slash + 1) || directory),
        directory,
        files: [],
        exported_symbols: [],
        entrypoint_paths: [],
        test_files: [],
        risk_tags: [],
      }
      byDirectory.set(directory, area)
    }
    area.files.push(file.path)
    for (const symbol of file.symbols) {
      if (symbol.exported) area.exported_symbols.push(symbol.name)
    }
    if (ENTRYPOINT_PATTERN.test(file.path)) area.entrypoint_paths.push(file.path)
    if (file.is_test) area.test_files.push(file.path)
    for (const rule of RISK_TAG_RULES) {
      if (rule.pattern.test(file.path) && !area.risk_tags.includes(rule.tag)) area.risk_tags.push(rule.tag)
    }
  }
  return [...byDirectory.values()]
    .map((area) => ({
      ...area,
      files: [...new Set(area.files)].sort(),
      exported_symbols: [...new Set(area.exported_symbols)].sort(),
      entrypoint_paths: [...new Set(area.entrypoint_paths)].sort(),
      test_files: [...new Set(area.test_files)].sort(),
      risk_tags: [...new Set(area.risk_tags)].sort(),
    }))
    .sort((a, b) => a.directory.localeCompare(b.directory))
}

function pathApplies(applicable: string, changed: string): boolean {
  if (!applicable || !changed) return false
  if (applicable === changed) return true
  const normalizedApplicable = applicable.endsWith('/') ? applicable.slice(0, -1) : applicable
  if (changed.startsWith(`${normalizedApplicable}/`)) return true
  if (normalizedApplicable.startsWith(`${changed}/`)) return false
  // Directory-level applicability: same directory as the changed file.
  const applicableSlash = normalizedApplicable.lastIndexOf('/')
  const changedSlash = changed.lastIndexOf('/')
  const applicableDir = applicableSlash >= 0 ? normalizedApplicable.slice(0, applicableSlash) : '.'
  const changedDir = changedSlash >= 0 ? changed.slice(0, changedSlash) : '.'
  return applicableDir !== '.' && applicableDir === changedDir && !applicable.includes('.')
}

function matchesAnyPath(applicablePaths: readonly string[], changedPaths: readonly string[]): boolean {
  return applicablePaths.some((applicable) => changedPaths.some((changed) => pathApplies(applicable, changed)))
}

function matchesAnySymbol(applicableSymbols: readonly string[], changedSymbols: readonly string[]): boolean {
  if (applicableSymbols.length === 0 || changedSymbols.length === 0) return false
  const changed = new Set(changedSymbols)
  return applicableSymbols.some((symbol) => changed.has(symbol))
}

function isLive(expiresAt: string | null, now: Date): boolean {
  return !expiresAt || Date.parse(expiresAt) > now.getTime()
}

/**
 * Living, inspectable per-repository knowledge base. Unlike state-bound
 * review memory, path/symbol-scoped invariants survive file-digest changes:
 * they are retrieved whenever a matching path or symbol changes and are
 * always flagged `historical_requires_verification` — context, never
 * Evidence. Everything stored is secret-redacted and written atomically
 * with owner-only permissions, so the artifact stays human-editable.
 */
export class FileRepoKnowledgeBase {
  private readonly root: string

  constructor(options: { root: string }) {
    this.root = resolve(options.root)
  }

  async load(repositoryKey: string): Promise<RepoKnowledgeBase | null> {
    try {
      const parsed = JSON.parse(await readFile(repositoryPath(this.root, repositoryKey), 'utf8')) as unknown
      const kb = parseKnowledgeBase(parsed)
      return kb.repository_key === repositoryKey ? kb : null
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
      if (code === 'ENOENT') return null
      throw error
    }
  }

  async save(kb: RepoKnowledgeBase): Promise<RepoKnowledgeBase> {
    const redacted = redactKnowledgeBase(structuredClone(kb))
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    const path = repositoryPath(this.root, redacted.repository_key)
    const temporary = `${path}.${randomBytes(6).toString('hex')}.tmp`
    await writeFile(temporary, `${JSON.stringify(redacted, null, 2)}\n`, { mode: 0o600 })
    await rename(temporary, path)
    return structuredClone(redacted)
  }

  /**
   * Recompile areas from a repository snapshot and incidents from git
   * history, preserving manually recorded invariants, dismissals, and
   * incidents that are not part of the automatic refresh.
   */
  async refreshFromSnapshotAndHistory(input: {
    repositoryKey: string
    snapshot?: RepositoryIntelligenceSnapshot | null
    history?: GitHistoryIntelligence | null
    now?: Date
  }): Promise<RepoKnowledgeBase> {
    const now = input.now ?? new Date()
    const existing = (await this.load(input.repositoryKey)) ?? emptyKnowledgeBase(input.repositoryKey, now)
    const kb: RepoKnowledgeBase = { ...existing, updated_at: now.toISOString() }

    if (input.snapshot) kb.areas = compileAreas(input.snapshot)

    if (input.history) {
      const byKey = new Map<string, RevertIncident>()
      for (const incident of kb.reverts_and_incidents) {
        byKey.set(incident.commit_sha ?? incident.id, incident)
      }
      for (const event of input.history.revert_events) {
        if (byKey.has(event.hash)) continue
        byKey.set(event.hash, {
          id: stableId('incident', event.hash),
          commit_sha: event.hash,
          affected_paths: [...event.paths].sort(),
          affected_symbols: [],
          summary: redact(event.subject),
          recorded_at: event.author_date || now.toISOString(),
          retired: false,
        })
      }
      kb.reverts_and_incidents = [...byKey.values()]
        .sort((a, b) => a.recorded_at.localeCompare(b.recorded_at) || a.id.localeCompare(b.id))
        .slice(-200)
    }

    return this.save(kb)
  }

  async recordInvariant(input: {
    repositoryKey: string
    id?: string
    summary: string
    applicable_paths?: readonly string[]
    applicable_symbols?: readonly string[]
    provenance?: string
    created_at?: string
    expires_at?: string
    ttlDays?: number
    now?: Date
  }): Promise<ContractInvariant> {
    const now = input.now ?? new Date()
    const kb = (await this.load(input.repositoryKey)) ?? emptyKnowledgeBase(input.repositoryKey, now)
    const invariant: ContractInvariant = {
      id: input.id ?? stableId('inv', { summary: input.summary, paths: input.applicable_paths ?? [], symbols: input.applicable_symbols ?? [] }),
      summary: input.summary,
      applicable_paths: [...(input.applicable_paths ?? [])],
      applicable_symbols: [...(input.applicable_symbols ?? [])],
      verification_status: 'historical_requires_verification',
      provenance: input.provenance ?? 'manual',
      created_at: input.created_at ?? now.toISOString(),
      expires_at: input.expires_at
        ?? new Date(now.getTime() + Math.min(365, Math.max(1, input.ttlDays ?? 180)) * 86_400_000).toISOString(),
      retired: false,
      retired_at: null,
    }
    const prior = kb.contract_invariants.findIndex((entry) => entry.id === invariant.id)
    if (prior >= 0) kb.contract_invariants[prior] = invariant
    else kb.contract_invariants.push(invariant)
    kb.updated_at = now.toISOString()
    const saved = await this.save(kb)
    return structuredClone(saved.contract_invariants.find((entry) => entry.id === invariant.id) ?? invariant)
  }

  async retireInvariant(input: {
    repositoryKey: string
    invariantId: string
    now?: Date
  }): Promise<boolean> {
    const now = input.now ?? new Date()
    const kb = await this.load(input.repositoryKey)
    if (!kb) return false
    const invariant = kb.contract_invariants.find((entry) => entry.id === input.invariantId)
    if (!invariant) return false
    invariant.retired = true
    invariant.retired_at = now.toISOString()
    kb.updated_at = now.toISOString()
    await this.save(kb)
    return true
  }

  async recordIncident(input: {
    repositoryKey: string
    id?: string
    commit_sha?: string | null
    affected_paths?: readonly string[]
    affected_symbols?: readonly string[]
    summary: string
    recorded_at?: string
    retired?: boolean
    now?: Date
  }): Promise<RevertIncident> {
    const now = input.now ?? new Date()
    const kb = (await this.load(input.repositoryKey)) ?? emptyKnowledgeBase(input.repositoryKey, now)
    const incident: RevertIncident = {
      id: input.id ?? stableId('incident', { sha: input.commit_sha ?? null, summary: input.summary }),
      commit_sha: input.commit_sha ?? null,
      affected_paths: [...(input.affected_paths ?? [])],
      affected_symbols: [...(input.affected_symbols ?? [])],
      summary: input.summary,
      recorded_at: input.recorded_at ?? now.toISOString(),
      retired: input.retired ?? false,
    }
    const prior = kb.reverts_and_incidents.findIndex((entry) => entry.id === incident.id)
    if (prior >= 0) kb.reverts_and_incidents[prior] = incident
    else kb.reverts_and_incidents.push(incident)
    kb.updated_at = now.toISOString()
    const saved = await this.save(kb)
    return structuredClone(saved.reverts_and_incidents.find((entry) => entry.id === incident.id) ?? incident)
  }

  async recordDismissalPattern(input: {
    repositoryKey: string
    id?: string
    summary: string
    guard_condition: string
    applicable_paths?: readonly string[]
    applicable_symbols?: readonly string[]
    created_at?: string
    expires_at?: string | null
    now?: Date
  }): Promise<DismissalPattern> {
    const now = input.now ?? new Date()
    const kb = (await this.load(input.repositoryKey)) ?? emptyKnowledgeBase(input.repositoryKey, now)
    const pattern: DismissalPattern = {
      id: input.id ?? stableId('dismissal', { summary: input.summary, guard: input.guard_condition }),
      summary: input.summary,
      guard_condition: input.guard_condition,
      applicable_paths: [...(input.applicable_paths ?? [])],
      applicable_symbols: [...(input.applicable_symbols ?? [])],
      created_at: input.created_at ?? now.toISOString(),
      expires_at: input.expires_at ?? null,
      retired: false,
    }
    const prior = kb.dismissal_patterns.findIndex((entry) => entry.id === pattern.id)
    if (prior >= 0) kb.dismissal_patterns[prior] = pattern
    else kb.dismissal_patterns.push(pattern)
    kb.updated_at = now.toISOString()
    const saved = await this.save(kb)
    return structuredClone(saved.dismissal_patterns.find((entry) => entry.id === pattern.id) ?? pattern)
  }

  /**
   * Retrieve knowledge relevant to a change by matching path OR symbol.
   * Retired and expired entries are excluded. Invariants are historical
   * context requiring re-verification, never Evidence.
   */
  async queryRelevant(input: {
    repositoryKey: string
    changedPaths: readonly string[]
    changedSymbols?: readonly string[]
    maxItems?: number
    now?: Date
  }): Promise<RelevantKnowledge> {
    const empty: RelevantKnowledge = {
      areas: [],
      reverts_and_incidents: [],
      contract_invariants: [],
      dismissal_patterns: [],
    }
    const kb = await this.load(input.repositoryKey)
    if (!kb) return empty
    const now = input.now ?? new Date()
    const maxItems = Math.max(0, input.maxItems ?? 20)
    const changedPaths = [...input.changedPaths]
    const changedSymbols = input.changedSymbols ?? []

    let remaining = maxItems
    const take = <T,>(items: T[]): T[] => {
      if (remaining <= 0) return []
      const sliced = items.slice(0, remaining)
      remaining -= sliced.length
      return sliced.map((item) => structuredClone(item))
    }

    const areas = take(
      kb.areas.filter((area) =>
        matchesAnyPath(area.files, changedPaths)
        || matchesAnySymbol(area.exported_symbols, changedSymbols)
        || changedPaths.some((path) => pathApplies(area.directory, path)),
      ),
    )
    const contractInvariants = take(
      kb.contract_invariants.filter((invariant) =>
        !invariant.retired
        && isLive(invariant.expires_at, now)
        && (matchesAnyPath(invariant.applicable_paths, changedPaths)
          || matchesAnySymbol(invariant.applicable_symbols, changedSymbols)),
      ),
    )
    const revertsAndIncidents = take(
      kb.reverts_and_incidents.filter((incident) =>
        !incident.retired
        && (matchesAnyPath(incident.affected_paths, changedPaths)
          || matchesAnySymbol(incident.affected_symbols, changedSymbols)),
      ),
    )
    const dismissalPatterns = take(
      kb.dismissal_patterns.filter((pattern) =>
        !pattern.retired
        && isLive(pattern.expires_at, now)
        && (matchesAnyPath(pattern.applicable_paths, changedPaths)
          || matchesAnySymbol(pattern.applicable_symbols, changedSymbols)),
      ),
    )

    return {
      areas,
      reverts_and_incidents: revertsAndIncidents,
      contract_invariants: contractInvariants,
      dismissal_patterns: dismissalPatterns,
    }
  }
}

/** Human-editable markdown rendering of the living knowledge base. */
export function formatKnowledgeBaseMarkdown(kb: RepoKnowledgeBase): string {
  const lines: string[] = [
    `# Repository knowledge base`,
    '',
    `Repository key: \`${kb.repository_key}\` · updated ${kb.updated_at}`,
    '',
    '> Historical context only, not Evidence. Entries flagged ' +
      '`historical_requires_verification` must be re-verified against the current change ' +
      'before any claim relies on them.',
    '',
    '## Areas',
  ]
  if (kb.areas.length === 0) lines.push('', '_No areas recorded._')
  for (const area of kb.areas) {
    lines.push(`\n### ${area.directory}`)
    if (area.files.length > 0) lines.push(`- Files: ${area.files.join(', ')}`)
    if (area.entrypoint_paths.length > 0) lines.push(`- Entrypoints: ${area.entrypoint_paths.join(', ')}`)
    if (area.exported_symbols.length > 0) lines.push(`- Exported symbols: ${area.exported_symbols.join(', ')}`)
    if (area.test_files.length > 0) lines.push(`- Tests: ${area.test_files.join(', ')}`)
    if (area.risk_tags.length > 0) lines.push(`- Risk tags: ${area.risk_tags.join(', ')}`)
  }

  lines.push('', '## Reverts and incidents')
  if (kb.reverts_and_incidents.length === 0) lines.push('', '_None recorded._')
  for (const incident of kb.reverts_and_incidents) {
    const state = incident.retired ? ' (retired)' : ''
    lines.push(
      `- \`${incident.id}\`${incident.commit_sha ? ` commit ${incident.commit_sha.slice(0, 12)}` : ''}` +
      `${state}: ${incident.summary}`,
    )
    if (incident.affected_paths.length > 0) lines.push(`  - Affected paths: ${incident.affected_paths.join(', ')}`)
    if (incident.affected_symbols.length > 0) lines.push(`  - Affected symbols: ${incident.affected_symbols.join(', ')}`)
    lines.push(`  - Recorded: ${incident.recorded_at}`)
  }

  lines.push('', '## Contract invariants (historical — requires verification)')
  if (kb.contract_invariants.length === 0) lines.push('', '_None recorded._')
  for (const invariant of kb.contract_invariants) {
    const state = invariant.retired ? ' (retired)' : ''
    lines.push(
      `- \`${invariant.id}\` [${invariant.verification_status}]${state}: ${invariant.summary}`,
    )
    if (invariant.applicable_paths.length > 0) lines.push(`  - Applies to paths: ${invariant.applicable_paths.join(', ')}`)
    if (invariant.applicable_symbols.length > 0) lines.push(`  - Applies to symbols: ${invariant.applicable_symbols.join(', ')}`)
    lines.push(`  - Provenance: ${invariant.provenance}`)
    lines.push(`  - Created: ${invariant.created_at}; expires: ${invariant.expires_at}`)
    if (invariant.retired_at) lines.push(`  - Retired: ${invariant.retired_at}`)
  }

  lines.push('', '## Dismissal patterns')
  if (kb.dismissal_patterns.length === 0) lines.push('', '_None recorded._')
  for (const pattern of kb.dismissal_patterns) {
    const state = pattern.retired ? ' (retired)' : ''
    lines.push(`- \`${pattern.id}\`${state}: ${pattern.summary}`)
    lines.push(`  - Guard condition: ${pattern.guard_condition}`)
    if (pattern.applicable_paths.length > 0) lines.push(`  - Applies to paths: ${pattern.applicable_paths.join(', ')}`)
    if (pattern.applicable_symbols.length > 0) lines.push(`  - Applies to symbols: ${pattern.applicable_symbols.join(', ')}`)
  }

  return `${lines.join('\n')}\n`
}
