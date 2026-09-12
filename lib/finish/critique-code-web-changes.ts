import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve } from 'node:path'

export type WebFileKind = 'added' | 'modified' | 'deleted' | 'untracked' | 'renamed'

export type WebChangeFile = {
  path: string
  added: number
  deleted: number
  kind: WebFileKind
  untracked?: boolean
}

export type WorkspaceTreeEntry = {
  path: string
  dir: boolean
  kind?: WebFileKind
}

export type WorkspaceTreeNode = {
  name: string
  path: string
  dir: boolean
  kind?: WebFileKind
  children: WorkspaceTreeNode[]
}

const SKIP_TREE_SEGMENTS = new Set(['.git', 'node_modules', '.critique'])

function git(root: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    timeout: 4_000,
    maxBuffer: 2 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function gitErrorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'stderr' in error) {
    const stderr = String((error as { stderr?: unknown }).stderr ?? '').trim()
    if (stderr) return stderr
  }
  return error instanceof Error ? error.message : String(error)
}

export function safeRepoPath(root: string, rel: string): string {
  if (
    !rel
    || rel.includes('\0')
    || rel.includes('..')
    || rel.startsWith('/')
    || rel.startsWith('\\')
    || isAbsolute(rel)
  ) {
    throw new Error('Invalid path.')
  }
  const resolvedRoot = resolve(root)
  const resolved = resolve(resolvedRoot, rel)
  const relToRoot = relative(resolvedRoot, resolved)
  if (!relToRoot || relToRoot.startsWith('..') || isAbsolute(relToRoot)) {
    throw new Error('Invalid path.')
  }
  return resolved
}

function normalizeRepoRel(path: string): string {
  return path.replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '')
}

function shouldSkipWorkspacePath(path: string): boolean {
  return normalizeRepoRel(path).split('/').some((segment) => SKIP_TREE_SEGMENTS.has(segment))
}

function parentDirs(path: string): string[] {
  const parts = normalizeRepoRel(path).split('/').filter(Boolean)
  const dirs: string[] = []
  for (let i = 1; i < parts.length; i += 1) {
    dirs.push(parts.slice(0, i).join('/'))
  }
  return dirs
}

function parseNumstat(text: string): Array<{ path: string; added: number; deleted: number }> {
  const files: Array<{ path: string; added: number; deleted: number }> = []
  for (const line of text.split('\n')) {
    const match = line.match(/^(\d+|-)\t(\d+|-)\t(.+)$/)
    if (!match) continue
    const added = match[1] === '-' ? 0 : Number(match[1])
    const deleted = match[2] === '-' ? 0 : Number(match[2])
    const path = match[3] ?? ''
    if (!path || path.includes(' => ')) continue
    files.push({ path, added, deleted })
  }
  return files
}

function kindFromPorcelain(xy: string): WebFileKind {
  if (xy === '??') return 'untracked'
  if (xy.includes('D')) return 'deleted'
  if (xy.includes('A')) return 'added'
  if (xy.includes('R') || xy.includes('C')) return 'renamed'
  return 'modified'
}

export function porcelainFileKinds(root: string): Map<string, WebFileKind> {
  const kinds = new Map<string, WebFileKind>()
  try {
    for (const line of git(root, ['status', '--porcelain=v1', '-uall']).split('\n')) {
      if (line.length < 4) continue
      const xy = line.slice(0, 2)
      let rest = line.slice(3).trim()
      if (rest.includes(' -> ')) rest = rest.slice(rest.lastIndexOf(' -> ') + 4).trim()
      const path = normalizeRepoRel(rest)
      if (!path || shouldSkipWorkspacePath(path)) continue
      kinds.set(path, kindFromPorcelain(xy))
    }
  } catch {
    // Status coloring is optional when git is unavailable.
  }
  return kinds
}

export function nestWorkspaceEntries(
  entries: ReadonlyArray<WorkspaceTreeEntry>,
): WorkspaceTreeNode[] {
  type Mutable = {
    name: string
    path: string
    dir: boolean
    kind?: WebFileKind
    kids: Map<string, Mutable>
  }
  const root = new Map<string, Mutable>()

  for (const entry of entries) {
    const parts = normalizeRepoRel(entry.path).split('/').filter(Boolean)
    let map = root
    let acc = ''
    for (let i = 0; i < parts.length; i += 1) {
      const name = parts[i] ?? ''
      acc = acc ? `${acc}/${name}` : name
      const isLast = i === parts.length - 1
      let node = map.get(name)
      if (!node) {
        node = { name, path: acc, dir: !isLast || entry.dir, kids: new Map() }
        map.set(name, node)
      }
      if (isLast) {
        node.dir = entry.dir
        if (entry.kind) node.kind = entry.kind
      } else {
        node.dir = true
      }
      map = node.kids
    }
  }

  const freeze = (map: Map<string, Mutable>): WorkspaceTreeNode[] =>
    [...map.values()]
      .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name))
      .map((node) => ({
        name: node.name,
        path: node.path,
        dir: node.dir,
        ...(node.kind ? { kind: node.kind } : {}),
        children: freeze(node.kids),
      }))

  return freeze(root)
}

export function suggestedBranchName(files: ReadonlyArray<{ path: string }>): string {
  const stem = files[0]?.path
    .split('/')
    .filter(Boolean)
    .pop()
    ?.replace(/\.[^.]+$/, '')
    ?.replace(/[^A-Za-z0-9-]+/g, '-')
    .toLowerCase()
  return stem ? `critique/${stem}` : 'critique/changes'
}

export function workingTreeChanges(root: string): {
  branch: string
  files: WebChangeFile[]
  added: number
  deleted: number
} {
  let branch = 'unknown'
  try {
    branch = git(root, ['rev-parse', '--abbrev-ref', 'HEAD']).trim() || 'unknown'
  } catch {
    branch = 'unknown'
  }
  const kinds = porcelainFileKinds(root)
  let files: WebChangeFile[] = []
  try {
    files = parseNumstat(git(root, ['diff', 'HEAD', '--numstat'])).map((file) => {
      const kind = kinds.get(file.path) ?? (file.added > 0 && file.deleted === 0 ? 'added' : 'modified')
      return {
        ...file,
        kind,
        ...(kind === 'untracked' ? { untracked: true } : {}),
      }
    })
  } catch {
    files = []
  }
  for (const [path, kind] of kinds) {
    if (files.some((file) => file.path === path)) continue
    files.push({
      path,
      added: 0,
      deleted: kind === 'deleted' ? 1 : 0,
      kind,
      ...(kind === 'untracked' ? { untracked: true } : {}),
    })
  }
  const added = files.reduce((sum, file) => sum + file.added, 0)
  const deleted = files.reduce((sum, file) => sum + file.deleted, 0)
  return { branch, files, added, deleted }
}

export async function workingTreeFilePatch(root: string, path: string): Promise<{
  path: string
  patch: string
  untracked: boolean
}> {
  if (!path || path.includes('..') || path.startsWith('/') || path.includes('\0')) {
    throw new Error('Invalid path.')
  }
  try {
    const patch = git(root, ['diff', 'HEAD', '--', path])
    if (patch.trim()) return { path, patch, untracked: false }
  } catch {
    // Fall through to untracked file contents.
  }
  try {
    const contents = await readFile(`${root}/${path}`, 'utf8')
    const lines = contents.split('\n')
    const body = lines.map((line) => `+${line}`).join('\n')
    return {
      path,
      untracked: true,
      patch: `--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${Math.max(1, lines.length)} @@\n${body}`,
    }
  } catch {
    return { path, patch: '', untracked: false }
  }
}

export function listWorkspaceTree(root: string, maxEntries = 2_000, prefix = ''): WorkspaceTreeEntry[] {
  const files = new Set<string>()
  const kinds = porcelainFileKinds(root)
  try {
    for (const line of git(root, ['ls-files', '-z']).split('\0')) {
      const path = normalizeRepoRel(line)
      if (!path || shouldSkipWorkspacePath(path)) continue
      files.add(path)
    }
  } catch {
    // Tree is best-effort when git is unavailable.
  }
  for (const path of kinds.keys()) {
    if (!shouldSkipWorkspacePath(path)) files.add(path)
  }
  const dirs = new Set<string>()
  for (const path of files) {
    for (const dir of parentDirs(path)) {
      if (!shouldSkipWorkspacePath(dir)) dirs.add(dir)
    }
  }
  const entries: WorkspaceTreeEntry[] = [
    ...[...dirs].map((path) => ({ path, dir: true as const })),
    ...[...files].map((path) => {
      const kind = kinds.get(path)
      return kind ? { path, dir: false as const, kind } : { path, dir: false as const }
    }),
  ].sort((a, b) => a.path.localeCompare(b.path) || Number(b.dir) - Number(a.dir))
  const scoped = prefix
    ? entries.filter((entry) => entry.path === prefix || entry.path.startsWith(`${prefix.replace(/\/+$/, '')}/`))
    : entries
  return scoped.slice(0, Math.max(0, maxEntries))
}

export function grepWorkspace(root: string, query: string, maxHits = 80): {
  path: string
  line: number
  text: string
}[] {
  if (!query) return []
  let output = ''
  try {
    output = git(root, ['grep', '-n', '-I', '-e', query])
  } catch {
    return []
  }
  const hits: { path: string; line: number; text: string }[] = []
  for (const raw of output.split('\n')) {
    if (!raw || hits.length >= maxHits) break
    const match = raw.match(/^([^:]+):(\d+):(.*)$/)
    if (!match) continue
    const path = normalizeRepoRel(match[1] ?? '')
    if (!path || shouldSkipWorkspacePath(path)) continue
    hits.push({ path, line: Number(match[2]), text: match[3] ?? '' })
  }
  return hits
}

export function readWorkspaceFile(root: string, rel: string, maxBytes = 200_000): {
  path: string
  text: string
  truncated: boolean
} {
  const abs = safeRepoPath(root, rel)
  const buffer = readFileSync(abs)
  const truncated = buffer.length > maxBytes
  return {
    path: normalizeRepoRel(rel),
    text: buffer.subarray(0, maxBytes).toString('utf8'),
    truncated,
  }
}

export function writeWorkspaceFile(root: string, rel: string, contents: string): { path: string } {
  const abs = safeRepoPath(root, rel)
  mkdirSync(dirname(abs), { recursive: true, mode: 0o755 })
  writeFileSync(abs, contents, { encoding: 'utf8', mode: 0o644 })
  return { path: normalizeRepoRel(rel) }
}

export function revertWorkspacePath(root: string, rel: string): void {
  const abs = safeRepoPath(root, rel)
  const tracked = git(root, ['ls-files', '--', rel]).trim()
  if (tracked) {
    git(root, ['checkout', 'HEAD', '--', rel])
    return
  }
  rmSync(abs, { recursive: true, force: true })
}

export function commitWorkspace(root: string, message: string): {
  ok: boolean
  sha?: string
  error?: string
} {
  try {
    git(root, ['add', '-A'])
    git(root, ['commit', '-m', message])
    return { ok: true, sha: git(root, ['rev-parse', 'HEAD']).trim() }
  } catch (error) {
    return { ok: false, error: gitErrorMessage(error) }
  }
}

export function commitOnBranch(root: string, input: {
  message: string
  branch?: string
  create?: boolean
}): { ok: boolean; sha?: string; branch?: string; error?: string } {
  const message = input.message.trim()
  if (!message) return { ok: false, error: 'message required' }
  const wanted = input.branch?.trim()
  if (wanted) {
    const switched = checkoutGitBranch(root, wanted, input.create !== false)
    if (!switched.ok) return switched
  }
  const committed = commitWorkspace(root, message)
  const branch = listGitBranches(root).current
  return committed.ok
    ? { ok: true, sha: committed.sha, branch }
    : { ok: false, error: committed.error, branch }
}

export function undoLastCommit(root: string): { ok: boolean; error?: string } {
  try {
    git(root, ['rev-parse', '--verify', 'HEAD~1'])
    git(root, ['reset', '--soft', 'HEAD~1'])
    return { ok: true }
  } catch (error) {
    return { ok: false, error: gitErrorMessage(error) }
  }
}

export function createWorkingTreeSnapshot(root: string): { ok: boolean; sha?: string; error?: string } {
  try {
    git(root, ['add', '-A'])
    const sha = git(root, ['stash', 'create']).trim()
    git(root, ['reset', '-q', 'HEAD'])
    if (!sha) return { ok: false, error: 'Working tree is clean; nothing to snapshot.' }
    return { ok: true, sha }
  } catch (error) {
    try { git(root, ['reset', '-q', 'HEAD']) } catch { /* keep original error */ }
    return { ok: false, error: gitErrorMessage(error) }
  }
}

export function restoreWorkingTreeSnapshot(root: string, sha: string): { ok: boolean; error?: string } {
  if (!/^[0-9a-f]{4,64}$/i.test(sha.trim())) return { ok: false, error: 'Invalid snapshot identity.' }
  try {
    git(root, ['reset', '--hard', 'HEAD'])
    git(root, ['clean', '-fd', '-e', '.critique'])
    git(root, ['stash', 'apply', '--quiet', sha.trim()])
    return { ok: true }
  } catch (error) {
    return { ok: false, error: gitErrorMessage(error) }
  }
}

export function stashWorkingTree(root: string, message?: string): { ok: boolean; error?: string } {
  try {
    const args = ['stash', 'push', '--include-untracked', '--quiet']
    if (message?.trim()) args.push('-m', message.trim())
    git(root, args)
    return { ok: true }
  } catch (error) {
    return { ok: false, error: gitErrorMessage(error) }
  }
}

export function popWorkingTreeStash(root: string): { ok: boolean; error?: string } {
  try {
    git(root, ['stash', 'pop', '--quiet'])
    return { ok: true }
  } catch (error) {
    return { ok: false, error: gitErrorMessage(error) }
  }
}

export function listGitBranches(root: string): { current: string; branches: string[] } {
  let current = 'unknown'
  try {
    current = git(root, ['rev-parse', '--abbrev-ref', 'HEAD']).trim() || 'unknown'
  } catch {
    current = 'unknown'
  }
  let branches: string[] = []
  try {
    branches = git(root, ['branch', '--format=%(refname:short)'])
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
  } catch {
    branches = current === 'unknown' ? [] : [current]
  }
  return { current, branches }
}

export function checkoutGitBranch(root: string, name: string, create: boolean): { ok: boolean; error?: string } {
  const branch = name.trim()
  if (!branch || /[\s\\~^:?*[]/.test(branch) || branch.includes('..') || branch.startsWith('/') || branch.endsWith('/')) {
    return { ok: false, error: 'Invalid branch name.' }
  }
  try {
    git(root, create ? ['checkout', '-b', branch] : ['checkout', '--quiet', branch])
    return { ok: true }
  } catch (error) {
    return { ok: false, error: gitErrorMessage(error) }
  }
}

export function pushAndOpenPullRequest(root: string, body: string): { ok: boolean; url?: string; error?: string } {
  try {
    const branch = git(root, ['rev-parse', '--abbrev-ref', 'HEAD']).trim()
    git(root, ['push', '-u', 'origin', 'HEAD'])
    const created = execFileSync('gh', ['pr', 'create', '--fill', '--body', body.slice(0, 60_000)], {
      cwd: root,
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 2 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
    return { ok: true, url: created || `branch ${branch} pushed` }
  } catch (error) {
    return { ok: false, error: gitErrorMessage(error) }
  }
}

export function commitMessageFromReview(input: {
  conclusion?: string
  findings?: readonly { severity: string; claim: string }[]
  changed_paths?: readonly string[]
}): string {
  const conclusion = input.conclusion?.trim() || 'working-tree review'
  const paths = (input.changed_paths ?? []).slice(0, 8)
  const findings = (input.findings ?? []).slice(0, 6)
  const lines = [`CritiqueCode: ${conclusion}`]
  if (paths.length > 0) lines.push('', paths.map((path) => `- ${path}`).join('\n'))
  if (findings.length > 0) {
    lines.push('', 'Findings:')
    for (const finding of findings) lines.push(`- [${finding.severity}] ${finding.claim}`)
  }
  return `${lines.join('\n').trim()}\n`
}
