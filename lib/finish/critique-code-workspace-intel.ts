import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { lstat, readFile, readdir, stat } from 'node:fs/promises'
import { createServer } from 'node:net'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

const SKIP_DIR_NAMES = new Set([
  '.git', 'node_modules', '.critique', 'dist', '.next', 'build', 'coverage',
  'target', '.turbo', '.venv', 'vendor', '.cache', 'out', '.nuxt',
])
const WALK_CONCURRENCY = 8
const SUBPROCESS_TIMEOUT_MS = 4_000
const FETCH_TIMEOUT_MS = 8_000
const FETCH_MAX_BYTES = 200_000
const HTML_TEXT_CAP = 20_000
const BINARY_PROBE_BYTES = 8_192
const BLOCKED_HOSTS = new Set(['169.254.169.254', 'metadata.google.internal'])

function posixRel(path: string): string {
  return path.replaceAll('\\', '/').replace(/^\.\//, '')
}

function escapeRegex(char: string): string {
  return /[\\^$*+?.()|[\]{}]/.test(char) ? `\\${char}` : char
}

/** Convert a glob (* ** ? and ** slash) into a full-string RegExp. ** matches across slashes. */
function globToRegExp(pattern: string): RegExp {
  const source = posixRel(pattern)
  let out = '^'
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i] ?? ''
    if (ch === '*') {
      if (source[i + 1] === '*') {
        i += 1
        if (source[i + 1] === '/') {
          i += 1
          out += '(?:.*/)?'
        } else {
          out += '.*'
        }
      } else {
        out += '[^/]*'
      }
      continue
    }
    if (ch === '?') {
      out += '[^/]'
      continue
    }
    out += escapeRegex(ch)
  }
  out += '$'
  return new RegExp(out)
}

export function matchGlob(path: string, pattern: string): boolean {
  return globToRegExp(pattern).test(posixRel(path))
}

const execFileAsync = promisify(execFile)
const commandAvailability = new Map<string, Promise<boolean>>()

function commandExists(bin: string): Promise<boolean> {
  const key = `${process.env.PATH ?? ''}:${bin}`
  let pending = commandAvailability.get(key)
  if (!pending) {
    pending = execFileAsync(bin, ['--version'], { timeout: 2_000, maxBuffer: 64_000 })
      .then(() => true, () => false)
    commandAvailability.set(key, pending)
  }
  return pending
}

async function runCaptured(bin: string, args: string[], cwd: string): Promise<{ ok: boolean; stdout: string }> {
  try {
    const { stdout } = await execFileAsync(bin, args, {
      cwd, encoding: 'utf8', timeout: SUBPROCESS_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024,
    })
    return { ok: true, stdout }
  } catch (error) {
    const err = error as { code?: number; stdout?: string }
    if (err.code === 1) return { ok: true, stdout: String(err.stdout ?? '') }
    return { ok: false, stdout: '' }
  }
}

function safeSubpath(root: string, path: string | undefined): string {
  if (!path) return ''
  const normalized = posixRel(path.trim())
  if (!normalized || normalized === '.') return ''
  if (normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized) || normalized.split('/').includes('..')) {
    throw new Error(`Unsafe workspace path: ${path}`)
  }
  const target = resolve(root, normalized)
  const rel = relative(root, target)
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`Unsafe workspace path: ${path}`)
  }
  return posixRel(rel)
}

async function checkedSearchBase(root: string, path: string | undefined) {
  const base = safeSubpath(root, path)
  let current = root
  for (const part of base.split('/').filter(Boolean)) {
    current = join(current, part)
    if ((await lstat(current).catch(() => undefined))?.isSymbolicLink()) {
      throw new Error(`Unsafe workspace path: ${path}`)
    }
  }
  return base
}

async function walkWorkspaceFiles(root: string, pattern: string, maxHits: number, relBase = ''): Promise<string[]> {
  const hits: string[] = []
  const startAbs = relBase ? join(root, relBase) : root
  const queue: Array<{ abs: string; rel: string }> = [{ abs: startAbs, rel: '' }]
  let active = 0
  await new Promise<void>((resolveWalk) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      resolveWalk()
    }
    const pump = () => {
      if (hits.length >= maxHits || (queue.length === 0 && active === 0)) {
        finish()
        return
      }
      while (active < WALK_CONCURRENCY && queue.length > 0 && hits.length < maxHits) {
        const job = queue.shift()!
        active += 1
        readdir(job.abs, { withFileTypes: true }).then((entries) => {
          for (const entry of entries) {
            if (hits.length >= maxHits) break
            if (SKIP_DIR_NAMES.has(entry.name)) continue
            const rel = job.rel ? `${job.rel}/${entry.name}` : entry.name
            const abs = join(job.abs, entry.name)
            if (entry.isDirectory()) queue.push({ abs, rel })
            else if (entry.isFile() && matchGlob(rel, pattern)) hits.push(rel)
          }
        }).catch(() => undefined).finally(() => {
          active -= 1
          pump()
        })
      }
    }
    pump()
  })
  return relBase ? hits.map((rel) => `${relBase}/${rel}`) : hits
}

function shouldKeepHit(rel: string): boolean {
  return !posixRel(rel).split('/').some((segment) => SKIP_DIR_NAMES.has(segment))
}

export async function globWorkspace(root: string, pattern: string, maxHits = 200, relBase = ''): Promise<string[]> {
  relBase = await checkedSearchBase(root, relBase)
  if (await commandExists('fd')) {
    const ran = await runCaptured(
      'fd',
      ['--type', 'f', '--glob', '--max-results', String(maxHits), '--', pattern, '.'],
      relBase ? join(root, relBase) : root,
    )
    if (ran.ok) {
      return ran.stdout
        .split('\n')
        .map((line) => posixRel(line.trim()))
        .filter((line) => line && line !== '.' && matchGlob(line, pattern)
          && shouldKeepHit(relBase ? `${relBase}/${line}` : line))
        .slice(0, maxHits)
        .map((line) => (relBase ? `${relBase}/${line}` : line))
    }
  }
  return walkWorkspaceFiles(root, pattern, maxHits, relBase)
}

export type WorkspaceGrepHit = { path: string; line: number; text: string }

function parseGrepLines(
  stdout: string,
  maxHits: number,
  filter?: { glob: string; base: string },
): WorkspaceGrepHit[] {
  const hits: WorkspaceGrepHit[] = []
  for (const raw of stdout.split('\n')) {
    if (hits.length >= maxHits) break
    const line = raw.replace(/\r$/, '')
    if (!line) continue
    const match = line.match(/^(.*):(\d+):(.*)$/)
    if (!match) continue
    const path = posixRel(match[1] ?? '')
    if (!path || !shouldKeepHit(path)) continue
    if (filter?.glob) {
      const scoped = filter.base && path.startsWith(`${filter.base}/`)
        ? path.slice(filter.base.length + 1)
        : path
      if (!matchGlob(scoped, filter.glob)) continue
    }
    hits.push({
      path,
      line: Number(match[2]),
      text: match[3] ?? '',
    })
  }
  return hits
}

function looksBinary(buffer: Buffer): boolean {
  return buffer.subarray(0, BINARY_PROBE_BYTES).includes(0)
}

async function grepWorkspaceJs(
  root: string,
  query: string,
  maxHits: number,
  options: { path: string; glob?: string },
): Promise<WorkspaceGrepHit[]> {
  const hits: WorkspaceGrepHit[] = []
  const files = await globWorkspace(
    root,
    options.glob ?? '**/*',
    Math.max(maxHits * 40, 800),
    options.path,
  )
  for (const rel of files) {
    if (hits.length >= maxHits) break
    let bytes: Buffer
    try {
      const target = join(root, rel)
      if ((await stat(target)).size > 2 * 1024 * 1024) continue
      bytes = await readFile(target)
    } catch {
      continue
    }
    if (looksBinary(bytes)) continue
    const text = bytes.toString('utf8')
    const rows = text.split('\n')
    for (let i = 0; i < rows.length; i += 1) {
      if (hits.length >= maxHits) break
      const row = rows[i] ?? ''
      if (row.includes(query)) {
        hits.push({ path: rel, line: i + 1, text: row.replace(/\r$/, '') })
      }
    }
  }
  return hits
}

export type GrepWorkspaceIntelOptions = { path?: string; glob?: string; literal?: boolean }

export async function grepWorkspaceIntel(
  root: string,
  query: string,
  maxHits = 80,
  options?: GrepWorkspaceIntelOptions,
): Promise<WorkspaceGrepHit[]> {
  const base = await checkedSearchBase(root, options?.path)
  const literal = options?.literal ? ['-F'] : []
  const glob = options?.glob?.trim() || undefined
  const target = base || '.'
  const filter = glob ? { glob, base } : undefined

  if (await commandExists('rg')) {
    const ran = await runCaptured('rg', [
      '-n', '--no-heading', '-I', '-H',
      '--max-count', String(maxHits),
      '--max-filesize', '2M',
      ...(glob ? ['-g', glob] : []),
      ...literal, '-e', query, '--', target,
    ], root)
    if (ran.ok) return parseGrepLines(ran.stdout, maxHits)
  }
  const gitArgs = ['grep', '-n', '-I', '--max-count', String(maxHits), ...literal, '-e', query]
  if (base) gitArgs.push('--', base)
  const git = await runCaptured('git', gitArgs, root)
  if (git.ok) return parseGrepLines(git.stdout, maxHits, filter)
  return grepWorkspaceJs(root, query, maxHits, { path: base, glob })
}

function splitLines(text: string): string[] {
  if (text === '') return []
  const parts = text.split('\n')
  if (parts[parts.length - 1] === '') parts.pop()
  return parts
}

type DiffOp = { kind: 'eq' | 'del' | 'ins'; line: string }

function diffOps(before: string[], after: string[]): DiffOp[] {
  let prefix = 0
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++
  let suffix = 0
  while (suffix < before.length - prefix && suffix < after.length - prefix
    && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++
  const left = before.slice(prefix, before.length - suffix)
  const right = after.slice(prefix, after.length - suffix)
  const middle: DiffOp[] = left.length * right.length > 1_000_000
    ? [...left.map((line): DiffOp => ({ kind: 'del', line })), ...right.map((line): DiffOp => ({ kind: 'ins', line }))]
    : smallDiffOps(left, right)
  return [...before.slice(0, prefix).map((line): DiffOp => ({ kind: 'eq', line })),
    ...middle, ...before.slice(before.length - suffix).map((line): DiffOp => ({ kind: 'eq', line }))]
}

function smallDiffOps(before: string[], after: string[]): DiffOp[] {
  const m = before.length
  const n = after.length
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0))
  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      dp[i]![j] = before[i - 1] === after[j - 1]
        ? (dp[i - 1]![j - 1] ?? 0) + 1
        : Math.max(dp[i - 1]![j] ?? 0, dp[i]![j - 1] ?? 0)
    }
  }
  const ops: DiffOp[] = []
  let i = m
  let j = n
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && before[i - 1] === after[j - 1]) {
      ops.push({ kind: 'eq', line: before[i - 1] ?? '' })
      i -= 1
      j -= 1
    } else if (j > 0 && (i === 0 || (dp[i]![j - 1] ?? 0) >= (dp[i - 1]![j] ?? 0))) {
      ops.push({ kind: 'ins', line: after[j - 1] ?? '' })
      j -= 1
    } else {
      ops.push({ kind: 'del', line: before[i - 1] ?? '' })
      i -= 1
    }
  }
  ops.reverse()
  return ops
}

export function unifiedDiff(before: string, after: string, path: string): string {
  if (before === after) return ''
  const a = splitLines(before)
  const b = splitLines(after)
  const header = [
    `--- a/${posixRel(path)}`,
    `+++ b/${posixRel(path)}`,
    `@@ -${a.length === 0 ? 0 : 1},${a.length} +${b.length === 0 ? 0 : 1},${b.length} @@`,
  ]
  const body = diffOps(a, b).map((op) => {
    if (op.kind === 'eq') return ` ${op.line}`
    if (op.kind === 'del') return `-${op.line}`
    return `+${op.line}`
  })
  return `${[...header, ...body].join('\n')}\n`
}

export function stripReadableHtml(html: string): string {
  const stripped = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
  return stripped.slice(0, HTML_TEXT_CAP)
}

export function parseDotenvKeys(text: string): string[] {
  const keys: string[] = []
  const seen = new Set<string>()
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/)
    const key = match?.[1]
    if (!key || seen.has(key)) continue
    seen.add(key)
    keys.push(key)
  }
  return keys
}

function parseYamlScalar(raw: string): unknown {
  const value = raw.trim()
  if (
    (value.startsWith('"') && value.endsWith('"') && value.length >= 2)
    || (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
  ) {
    return value.slice(1, -1)
  }
  if (value === 'true') return true
  if (value === 'false') return false
  if (value === 'null' || value === '~') return null
  if (/^-?\d+$/.test(value)) return Number(value)
  if (/^-?\d+\.\d+$/.test(value)) return Number(value)
  return value
}

function parseYamlSubset(text: string): { ok: boolean; value?: unknown; error?: string } {
  const root: Record<string, unknown> = {}
  const stack: Array<{ indent: number; obj: Record<string, unknown> }> = [{ indent: -1, obj: root }]
  for (const rawLine of text.split('\n')) {
    if (!rawLine.trim() || rawLine.trimStart().startsWith('#')) continue
    const indent = rawLine.length - rawLine.trimStart().length
    const line = rawLine.trim()
    const match = line.match(/^([^:#\s][^:]*?)\s*:\s*(.*)$/)
    if (!match) return { ok: false, error: `Invalid yaml line: ${line}` }
    const key = (match[1] ?? '').trim()
    const rest = match[2] ?? ''
    if (!key) return { ok: false, error: 'Invalid yaml key' }
    while (stack.length > 1 && indent <= (stack[stack.length - 1]?.indent ?? -1)) {
      stack.pop()
    }
    const parent = stack[stack.length - 1]?.obj
    if (!parent) return { ok: false, error: 'Invalid yaml indent' }
    if (rest === '') {
      const child: Record<string, unknown> = {}
      parent[key] = child
      stack.push({ indent, obj: child })
    } else {
      parent[key] = parseYamlScalar(rest)
    }
  }
  return { ok: true, value: root }
}

function parseTomlSubset(text: string): { ok: boolean; value?: unknown; error?: string } {
  const value: Record<string, unknown> = {}
  let saw = false
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || line.startsWith('[')) continue
    const match = line.match(/^([A-Za-z0-9_-]+)\s*=\s*(.+)$/)
    if (!match) return { ok: false, error: `Invalid toml line: ${line}` }
    const key = match[1] ?? ''
    const rawValue = (match[2] ?? '').trim()
    saw = true
    if (rawValue === 'true') value[key] = true
    else if (rawValue === 'false') value[key] = false
    else if (/^-?\d+$/.test(rawValue)) value[key] = Number(rawValue)
    else if (/^-?\d+\.\d+$/.test(rawValue)) value[key] = Number(rawValue)
    else if (
      (rawValue.startsWith('"') && rawValue.endsWith('"') && rawValue.length >= 2)
      || (rawValue.startsWith("'") && rawValue.endsWith("'") && rawValue.length >= 2)
    ) {
      value[key] = rawValue.slice(1, -1)
    } else {
      return { ok: false, error: `Unsupported toml value for ${key}` }
    }
  }
  if (!saw) return { ok: false, error: 'No toml keys' }
  return { ok: true, value }
}

export function parseStructuredConfig(
  text: string,
  kind: 'json' | 'yaml' | 'toml' | 'auto',
): { ok: boolean; value?: unknown; error?: string } {
  const parseJson = () => {
    try {
      return { ok: true as const, value: JSON.parse(text) as unknown }
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : String(error) }
    }
  }
  if (kind === 'json') return parseJson()
  if (kind === 'yaml') return parseYamlSubset(text)
  if (kind === 'toml') return parseTomlSubset(text)
  const json = parseJson()
  if (json.ok) return json
  const yaml = parseYamlSubset(text)
  if (yaml.ok) return yaml
  const toml = parseTomlSubset(text)
  if (toml.ok) return toml
  return { ok: false, error: json.error ?? yaml.error ?? toml.error ?? 'Unable to parse' }
}

function tryListen(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer()
    const finish = (ok: boolean) => {
      server.removeAllListeners()
      resolve(ok)
    }
    server.once('error', () => finish(false))
    server.listen(port, host, () => {
      server.close((closeError) => finish(!closeError))
    })
  })
}

export async function findFreePort(host = '127.0.0.1', start = 3100): Promise<number> {
  const end = start + 80
  for (let port = start; port <= end; port += 1) {
    if (await tryListen(host, port)) return port
  }
  throw new Error(`No free port on ${host} in ${start}..${end}`)
}

function assertSafeUrl(raw: string): URL {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error('Invalid URL')
  }
  const protocol = parsed.protocol.toLowerCase()
  if (protocol === 'javascript:' || protocol === 'file:') {
    throw new Error('Blocked URL scheme')
  }
  if (protocol !== 'http:' && protocol !== 'https:') {
    throw new Error('Only http/https URLs are allowed')
  }
  const host = parsed.hostname.replace(/\.$/, '').toLowerCase()
  if (BLOCKED_HOSTS.has(host)) {
    throw new Error('Blocked host')
  }
  return parsed
}

export async function fetchReadablePage(url: string): Promise<{ url: string; text: string; status: number }> {
  const parsed = assertSafeUrl(url)
  const response = await fetch(parsed, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), redirect: 'follow' })
  if (response.url) assertSafeUrl(response.url)
  const buffer = Buffer.from(await response.arrayBuffer()).subarray(0, FETCH_MAX_BYTES)
  return {
    url: response.url || parsed.toString(),
    text: stripReadableHtml(buffer.toString('utf8')),
    status: response.status,
  }
}
