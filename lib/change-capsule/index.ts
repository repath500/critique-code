import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'

const execFileAsync = promisify(execFile)

const DEFAULT_MAX_PATCH_BYTES = 2 * 1024 * 1024
const DEFAULT_MAX_UNTRACKED_BYTES = 2 * 1024 * 1024
const DEFAULT_MAX_FILE_BYTES = 256 * 1024
const DEFAULT_MAX_UNTRACKED_FILES = 100
const DEFAULT_MAX_WORKSPACE_ARCHIVE_BYTES = 24 * 1024 * 1024

const SECRET_FILE_NAMES = new Set([
  '.env',
  '.env.local',
  '.env.production',
  '.npmrc',
  '.pypirc',
  'credentials',
  'credentials.json',
  'service-account.json',
])

const SECRET_FILE_PATTERNS = [
  /(^|\/)\.env(?:\.|$)/i,
  /(^|\/)(?:id_rsa|id_ed25519|.*\.pem|.*\.key)$/i,
  /(^|\/)(?:secrets?|credentials?)(?:\.|\/|$)/i,
]

const SECRET_TEXT_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  { label: 'PRIVATE_KEY', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { label: 'GITHUB_TOKEN', pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g },
  { label: 'OPENAI_KEY', pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g },
  { label: 'AWS_ACCESS_KEY', pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g },
  {
    label: 'DATABASE_URL',
    pattern: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^\s'"`]+/gi,
  },
]

export type ChangeCapsuleFile = {
  path: string
  content: string
  byte_size: number
  digest: `sha256:${string}`
}

export type ChangeCapsule = {
  schema_version: 'change-capsule.v1'
  repository: {
    root_name: string
    remote: string | null
    branch: string | null
  }
  base_ref: string
  base_sha: string
  candidate_sha: string
  patch: string
  changed_paths: string[]
  untracked_files: ChangeCapsuleFile[]
  exclusions: Array<{ path: string; reason: 'secret_path' | 'binary' | 'too_large' | 'limit' }>
  redaction_count: number
  /** Full, compressed working-tree snapshot for an explicitly selected cloud sandbox. */
  workspace_archive: { encoding: 'base64-gzip-tar'; content: string; byte_size: number; digest: `sha256:${string}` } | null
  digest: `sha256:${string}`
}

export type BuildWorkingTreeCapsuleOptions = {
  repositoryRoot?: string
  baseRef?: string
  maxPatchBytes?: number
  maxUntrackedBytes?: number
  maxFileBytes?: number
  maxUntrackedFiles?: number
  includeWorkspaceArchive?: boolean
  maxWorkspaceArchiveBytes?: number
  /** Diff only the staged index against baseRef; unstaged edits and untracked files are ignored. */
  stagedOnly?: boolean
  /**
   * Review committed history instead of the working tree: diff baseRef..headRef
   * straight from git objects. Works on a completely clean working tree.
   */
  headRef?: string
  /** Use merge-base semantics (baseRef...headRef). Defaults to true when headRef is set. */
  mergeBase?: boolean
  /** Optional pathspec filter (files or directories relative to the repository root). */
  paths?: string[]
}

export type ReviewTarget =
  | { mode: 'working_tree'; baseRef: string }
  | { mode: 'branch_range'; baseRef: string; headRef: string; defaultBranch: string }
  | { mode: 'clean' }

const digestSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/)
const repositoryPathSchema = z.string().min(1).max(2_000).refine(
  (value) => !isAbsolute(value) && value !== '..' && !value.startsWith('../') && !value.includes('/../'),
  'Path must stay inside the repository.',
)

export const changeCapsuleSchema = z.object({
  schema_version: z.literal('change-capsule.v1'),
  repository: z.object({
    root_name: z.string().min(1).max(300),
    remote: z.string().max(2_000).nullable(),
    branch: z.string().max(512).nullable(),
  }),
  base_ref: z.string().min(1).max(512),
  base_sha: z.string().min(7).max(128),
  candidate_sha: z.string().min(7).max(128),
  patch: z.string().max(DEFAULT_MAX_PATCH_BYTES),
  changed_paths: z.array(repositoryPathSchema).max(2_000),
  untracked_files: z.array(z.object({
    path: repositoryPathSchema,
    content: z.string().max(DEFAULT_MAX_FILE_BYTES),
    byte_size: z.number().int().nonnegative().max(DEFAULT_MAX_FILE_BYTES),
    digest: digestSchema,
  })).max(DEFAULT_MAX_UNTRACKED_FILES),
  exclusions: z.array(z.object({
    path: repositoryPathSchema,
    reason: z.enum(['secret_path', 'binary', 'too_large', 'limit']),
  })).max(2_000),
  redaction_count: z.number().int().nonnegative(),
  workspace_archive: z.object({
    encoding: z.literal('base64-gzip-tar'),
    content: z.string().min(1),
    byte_size: z.number().int().positive().max(DEFAULT_MAX_WORKSPACE_ARCHIVE_BYTES),
    digest: digestSchema,
  }).nullable(),
  digest: digestSchema,
}).strict()

export class ChangeCapsuleError extends Error {
  readonly code:
    | 'not_a_repository'
    | 'invalid_path'
    | 'patch_too_large'
    | 'workspace_archive_too_large'
    | 'git_failed'

  constructor(
    message: string,
    code:
      | 'not_a_repository'
      | 'invalid_path'
      | 'patch_too_large'
      | 'workspace_archive_too_large'
      | 'git_failed',
  ) {
    super(message)
    this.name = 'ChangeCapsuleError'
    this.code = code
  }
}

async function createWorkspaceArchive(args: {
  repositoryRoot: string
  baseSha: string
  patch: string
  untrackedFiles: ChangeCapsuleFile[]
  maxBytes: number
}): Promise<ChangeCapsule['workspace_archive']> {
  const temporaryRoot = await mkdtemp(join(tmpdir(), 'critique-cloud-snapshot-'))
  const snapshotRoot = join(temporaryRoot, 'repo')
  const patchPath = join(temporaryRoot, 'candidate.patch')
  const archivePath = join(temporaryRoot, 'workspace.tar.gz')
  try {
    await execFileAsync('git', ['clone', '--quiet', '--no-checkout', '--no-hardlinks', args.repositoryRoot, snapshotRoot], { maxBuffer: 4 * 1024 * 1024 })
    await git(snapshotRoot, ['checkout', '--quiet', '--detach', args.baseSha])
    // A tracked secret is still a secret. The diff filter below protects changed
    // files, but the base checkout needs the same protection before it is packed.
    const trackedPaths = parseNullSeparated(await git(snapshotRoot, ['ls-files', '-z']))
    for (const path of trackedPaths) {
      if (!isSecretPath(path)) continue
      const destination = resolve(snapshotRoot, path)
      const relativeDestination = relative(snapshotRoot, destination)
      if (relativeDestination.startsWith(`..${sep}`) || relativeDestination === '..' || isAbsolute(relativeDestination)) {
        throw new ChangeCapsuleError(`Unsafe workspace archive path: ${path}`, 'invalid_path')
      }
      await rm(destination, { recursive: true, force: true })
    }
    if (args.patch.trim()) {
      await writeFile(patchPath, args.patch, { mode: 0o600 })
      await git(snapshotRoot, ['apply', '--binary', '--whitespace=nowarn', patchPath])
    }
    for (const file of args.untrackedFiles) {
      const destination = resolve(snapshotRoot, file.path)
      const relativeDestination = relative(snapshotRoot, destination)
      if (relativeDestination.startsWith(`..${sep}`) || relativeDestination === '..' || isAbsolute(relativeDestination)) {
        throw new ChangeCapsuleError(`Unsafe workspace archive path: ${file.path}`, 'invalid_path')
      }
      const { mkdir } = await import('node:fs/promises')
      await mkdir(dirname(destination), { recursive: true })
      await writeFile(destination, file.content, { mode: 0o600, flag: 'wx' })
    }
    await execFileAsync('tar', ['-czf', archivePath, '--exclude=.git', '-C', snapshotRoot, '.'], {
      maxBuffer: 4 * 1024 * 1024,
      // Avoid macOS AppleDouble metadata files being copied into the upload.
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    })
    const archiveSize = (await stat(archivePath)).size
    if (archiveSize > args.maxBytes) {
      throw new ChangeCapsuleError(`Cloud workspace archive exceeds ${args.maxBytes} bytes. Use local execution or reduce the repository snapshot.`, 'workspace_archive_too_large')
    }
    // Hash the archive as a stream before loading the encoded payload. This avoids
    // retaining a full archive Buffer alongside the base64 string in the capsule.
    const digest = await sha256File(archivePath)
    const content = (await readFile(archivePath)).toString('base64')
    return { encoding: 'base64-gzip-tar', content, byte_size: archiveSize, digest }
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true })
  }
}

function sha256(value: string | Buffer): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`
}

async function sha256File(path: string): Promise<`sha256:${string}`> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return `sha256:${hash.digest('hex')}`
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => `${JSON.stringify(key)}:${canonicalJson(nested)}`)
    return `{${entries.join(',')}}`
  }
  return JSON.stringify(value)
}

export function redactCapsuleText(input: string): { text: string; redactionCount: number } {
  let text = input
  let redactionCount = 0

  for (const { label, pattern } of SECRET_TEXT_PATTERNS) {
    text = text.replace(pattern, () => {
      redactionCount += 1
      return `[REDACTED:${label}]`
    })
  }

  return { text, redactionCount }
}

function isSecretPath(path: string): boolean {
  return SECRET_FILE_NAMES.has(basename(path).toLowerCase()) || SECRET_FILE_PATTERNS.some((pattern) => pattern.test(path))
}

function normalizeRepositoryPath(repositoryRoot: string, path: string): string {
  if (!path || isAbsolute(path)) throw new ChangeCapsuleError(`Unsafe repository path: ${path}`, 'invalid_path')
  const resolved = resolve(repositoryRoot, path)
  const withinRoot = relative(repositoryRoot, resolved)
  if (!withinRoot || withinRoot.startsWith(`..${sep}`) || withinRoot === '..' || isAbsolute(withinRoot)) {
    throw new ChangeCapsuleError(`Unsafe repository path: ${path}`, 'invalid_path')
  }
  return withinRoot.split(sep).join('/')
}

async function git(repositoryRoot: string, args: string[], allowFailure = false, preserveOutput = false): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd: repositoryRoot,
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
      // Capsule git is local and read-mostly: never prompt, never hang.
      timeout: 5 * 60_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    })
    return preserveOutput ? stdout : stdout.trimEnd()
  } catch (error) {
    if (allowFailure) return ''
    const message = error instanceof Error ? error.message : String(error)
    throw new ChangeCapsuleError(`Git command failed: git ${args.join(' ')}: ${message}`, 'git_failed')
  }
}

export async function findRepositoryRoot(input?: string): Promise<string> {
  const cwd = resolve(input ?? process.cwd())
  const root = await git(cwd, ['rev-parse', '--show-toplevel'], true)
  if (!root) throw new ChangeCapsuleError('Critique must run inside a Git repository.', 'not_a_repository')
  return resolve(root)
}

function parseNullSeparated(input: string): string[] {
  return input.split('\0').filter(Boolean)
}

function normalizePathspec(repositoryRoot: string, paths: string[] | undefined): string[] {
  if (!paths?.length) return []
  return [...new Set(paths.map((path) => path.trim()).filter(Boolean).map((path) => {
    const resolved = resolve(repositoryRoot, path)
    const withinRoot = relative(repositoryRoot, resolved)
    if (withinRoot === '') return '.'
    if (withinRoot.startsWith(`..${sep}`) || withinRoot === '..' || isAbsolute(withinRoot)) {
      throw new ChangeCapsuleError(`Unsafe repository path: ${path}`, 'invalid_path')
    }
    return withinRoot.split(sep).join('/')
  }))]
}

async function resolveDefaultBranch(repositoryRoot: string): Promise<string | null> {
  const originHead = await git(repositoryRoot, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], true)
  if (originHead) return originHead
  for (const candidate of ['origin/main', 'origin/master', 'main', 'master']) {
    if (await git(repositoryRoot, ['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`], true)) return candidate
  }
  return null
}

/**
 * Pick the most useful review target when the user names none: the working
 * tree when it has changes, otherwise the commits this branch adds on top of
 * the default branch.
 */
export async function inferDefaultReviewTarget(repositoryRoot: string): Promise<ReviewTarget> {
  const root = await findRepositoryRoot(repositoryRoot)
  const status = await git(root, ['status', '--porcelain', '--untracked-files=normal'], true)
  if (status.trim()) return { mode: 'working_tree', baseRef: 'HEAD' }
  const defaultBranch = await resolveDefaultBranch(root)
  if (!defaultBranch) return { mode: 'clean' }
  const ahead = Number(await git(root, ['rev-list', '--count', `${defaultBranch}..HEAD`], true))
  if (!Number.isFinite(ahead) || ahead <= 0) return { mode: 'clean' }
  const mergeBase = await git(root, ['merge-base', defaultBranch, 'HEAD'], true)
  if (!mergeBase) return { mode: 'clean' }
  return { mode: 'branch_range', baseRef: mergeBase, headRef: 'HEAD', defaultBranch }
}

const GENERIC_BRANCHES = new Set(['main', 'master', 'develop', 'dev', 'trunk', 'HEAD'])

function humanizeBranch(branch: string): string {
  return branch
    .replace(/^(?:feature|feat|fix|bugfix|hotfix|chore|refactor|users?\/[^/]+)\//i, '')
    .replace(/^[A-Z]+-\d+[-_]?/, '')
    .replace(/[-_/]+/g, ' ')
    .trim()
}

/**
 * Derive a short fallback intent from commit subjects, the branch name and the
 * changed paths. Used when `critique review` runs without intent text.
 */
export async function inferReviewIntent(repositoryRoot: string, capsule: Pick<ChangeCapsule, 'base_sha' | 'candidate_sha' | 'changed_paths' | 'repository'>): Promise<string> {
  const root = await findRepositoryRoot(repositoryRoot)
  const subjects = capsule.base_sha && capsule.candidate_sha && capsule.base_sha !== capsule.candidate_sha
    ? (await git(root, ['log', '--format=%s', '--no-merges', '-n', '5', `${capsule.base_sha}..${capsule.candidate_sha}`], true))
        .split('\n').map((line) => line.trim()).filter(Boolean)
    : []
  const branch = capsule.repository.branch && !GENERIC_BRANCHES.has(capsule.repository.branch)
    ? humanizeBranch(capsule.repository.branch)
    : ''
  const paths = capsule.changed_paths
  const allAreas = [...new Set(paths.map((path) => {
    const parts = path.split('/')
    return parts.length > 2 ? parts.slice(0, 2).join('/') : parts.length === 2 ? parts[0]! : path
  }))]
  const areas = allAreas.slice(0, 3)
  const scope = paths.length === 0
    ? 'the current change'
    : paths.length === 1
      ? paths[0]!
      : `${paths.length} files in ${areas.join(', ')}${allAreas.length > areas.length ? ' and more' : ''}`
  const goal = subjects.length
    ? subjects.slice(0, 3).join('; ')
    : branch
      ? branch
      : ''
  const intent = goal
    ? `Independently review the change "${goal}" (${scope}) for correctness regressions, broken callers, and missing tests.`
    : `Independently review the change to ${scope} for correctness regressions, broken callers, and missing tests.`
  return intent.length > 1_000 ? `${intent.slice(0, 997)}...` : intent
}

export async function buildWorkingTreeCapsule(
  options: BuildWorkingTreeCapsuleOptions = {},
): Promise<ChangeCapsule> {
  const repositoryRoot = await findRepositoryRoot(options.repositoryRoot)
  const baseRef = options.baseRef?.trim() || 'HEAD'
  const maxPatchBytes = options.maxPatchBytes ?? DEFAULT_MAX_PATCH_BYTES
  const maxUntrackedBytes = options.maxUntrackedBytes ?? DEFAULT_MAX_UNTRACKED_BYTES
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES
  const maxUntrackedFiles = options.maxUntrackedFiles ?? DEFAULT_MAX_UNTRACKED_FILES

  const headRef = options.headRef?.trim() || undefined
  const pathspec = normalizePathspec(repositoryRoot, options.paths)
  // A committed range is materialized as "checkout base, apply patch", so the
  // effective base must be the merge base when merge-base semantics are used.
  const effectiveBaseRef = headRef && (options.mergeBase ?? true)
    ? (await git(repositoryRoot, ['merge-base', baseRef, headRef], true)) || baseRef
    : baseRef
  const diffTarget = headRef
    ? [effectiveBaseRef, headRef]
    : options.stagedOnly
      ? ['--cached', baseRef]
      : [baseRef]
  const includeUntracked = !headRef && !options.stagedOnly

  const [baseSha, candidateSha, remote, branch, rawPatch, trackedPathsRaw, untrackedPathsRaw] = await Promise.all([
    git(repositoryRoot, ['rev-parse', `${effectiveBaseRef}^{commit}`]),
    git(repositoryRoot, ['rev-parse', `${headRef ?? 'HEAD'}^{commit}`]),
    git(repositoryRoot, ['remote', 'get-url', 'origin'], true),
    git(repositoryRoot, ['branch', '--show-current'], true),
    git(repositoryRoot, ['diff', '--binary', '--no-ext-diff', ...diffTarget, '--', ...pathspec], false, true),
    git(repositoryRoot, ['diff', '--name-only', '-z', '--no-ext-diff', ...diffTarget, '--', ...pathspec]),
    includeUntracked
      ? git(repositoryRoot, ['ls-files', '--others', '--exclude-standard', '-z', '--', ...pathspec])
      : Promise.resolve(''),
  ])

  if (Buffer.byteLength(rawPatch) > maxPatchBytes) {
    throw new ChangeCapsuleError(`Tracked patch exceeds ${maxPatchBytes} bytes.`, 'patch_too_large')
  }

  const patchRedaction = redactCapsuleText(rawPatch)
  let redactionCount = patchRedaction.redactionCount
  let includedUntrackedBytes = 0
  const exclusions: ChangeCapsule['exclusions'] = []
  const untrackedFiles: ChangeCapsuleFile[] = []

  const untrackedPaths = parseNullSeparated(untrackedPathsRaw)
    .map((path) => normalizeRepositoryPath(repositoryRoot, path))
    .sort()

  for (const path of untrackedPaths) {
    if (isSecretPath(path)) {
      exclusions.push({ path, reason: 'secret_path' })
      continue
    }
    if (untrackedFiles.length >= maxUntrackedFiles) {
      exclusions.push({ path, reason: 'limit' })
      continue
    }

    const absolutePath = resolve(repositoryRoot, path)
    const fileStat = await stat(absolutePath)
    if (!fileStat.isFile()) continue
    if (fileStat.size > maxFileBytes || includedUntrackedBytes + fileStat.size > maxUntrackedBytes) {
      exclusions.push({ path, reason: 'too_large' })
      continue
    }

    const buffer = await readFile(absolutePath)
    if (buffer.includes(0)) {
      exclusions.push({ path, reason: 'binary' })
      continue
    }

    const redacted = redactCapsuleText(buffer.toString('utf8'))
    redactionCount += redacted.redactionCount
    includedUntrackedBytes += Buffer.byteLength(redacted.text)
    untrackedFiles.push({
      path,
      content: redacted.text,
      byte_size: Buffer.byteLength(redacted.text),
      digest: sha256(redacted.text),
    })
  }

  const trackedPaths = parseNullSeparated(trackedPathsRaw)
    .map((path) => normalizeRepositoryPath(repositoryRoot, path))
    .filter((path) => !isSecretPath(path))

  const changedPaths = [...new Set([...trackedPaths, ...untrackedFiles.map((file) => file.path)])].sort()
  const workspaceArchive = options.includeWorkspaceArchive
    ? await createWorkspaceArchive({
        repositoryRoot,
        baseSha,
        patch: patchRedaction.text,
        untrackedFiles,
        maxBytes: options.maxWorkspaceArchiveBytes ?? DEFAULT_MAX_WORKSPACE_ARCHIVE_BYTES,
      })
    : null
  const unsigned = {
    schema_version: 'change-capsule.v1' as const,
    repository: {
      root_name: basename(repositoryRoot),
      remote: remote || null,
      branch: branch || null,
    },
    base_ref: headRef ? effectiveBaseRef : baseRef,
    base_sha: baseSha,
    candidate_sha: candidateSha,
    patch: patchRedaction.text,
    changed_paths: changedPaths,
    untracked_files: untrackedFiles,
    exclusions,
    redaction_count: redactionCount,
    workspace_archive: workspaceArchive,
  }

  return {
    ...unsigned,
    digest: sha256(canonicalJson(unsigned)),
  }
}

export function parseChangeCapsule(value: unknown): ChangeCapsule {
  const capsule = changeCapsuleSchema.parse(value) as ChangeCapsule
  const totalUntrackedBytes = capsule.untracked_files.reduce((total, file) => total + file.byte_size, 0)
  if (totalUntrackedBytes > DEFAULT_MAX_UNTRACKED_BYTES) throw new ChangeCapsuleError('Untracked capsule content exceeds its byte limit.', 'patch_too_large')
  for (const file of capsule.untracked_files) {
    if (Buffer.byteLength(file.content) !== file.byte_size || sha256(file.content) !== file.digest) {
      throw new ChangeCapsuleError(`Untracked file digest mismatch: ${file.path}`, 'git_failed')
    }
  }
  if (capsule.workspace_archive) {
    const archive = Buffer.from(capsule.workspace_archive.content, 'base64')
    if (archive.byteLength !== capsule.workspace_archive.byte_size || sha256(archive) !== capsule.workspace_archive.digest) {
      throw new ChangeCapsuleError('Cloud workspace archive digest mismatch.', 'workspace_archive_too_large')
    }
  }
  const { digest: suppliedDigest, ...unsigned } = capsule
  if (sha256(canonicalJson(unsigned)) !== suppliedDigest) {
    throw new ChangeCapsuleError('Change capsule digest mismatch.', 'git_failed')
  }
  return capsule
}
