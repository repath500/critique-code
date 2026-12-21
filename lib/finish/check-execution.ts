import { createHash } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import { lstat, readFile, realpath, rmdir, stat, unlink } from 'node:fs/promises'
import { killProcessTree as killPlatformProcessTree } from './platform-primitives.ts'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'

import {
  checkExecutionResultSchema,
  checkRunnerAttestationSchema,
  resolvedCheckSchema,
  type CheckExecutionResult,
  type CheckExecutionStatus,
  type CheckRunnerAttestation,
  type ResolvedCheck,
} from '@critique/protocol'
import { redactCapsuleText } from '../change-capsule/index.ts'
import { mapBounded } from './check-dag-runner.ts'
import type { CheckRawOutput } from './check-output-parser.ts'
import { createResourceGovernor, type ResourceGovernor } from './resource-governor.ts'

/** One relevant file whose on-disk state differs from the resolved Check state. */
export type RelevantFileDrift = {
  path: string
  expected: string
  /** `escapes_workspace` when the path resolves outside the workspace root. */
  observed: `sha256:${string}` | 'escapes_workspace'
}

/**
 * Re-verification of `state.relevant_file_digests` around one execution.
 * `not_applicable` means the Check bound no relevant files.
 */
export type CheckStateVerification =
  | { status: 'not_applicable' }
  | { status: 'verified'; files: number }
  | { status: 'drifted_before_run' | 'drifted_during_run'; drift: RelevantFileDrift[] }

export type CheckExecution = {
  result: CheckExecutionResult
  output: CheckRawOutput
  state_verification?: CheckStateVerification
}

export type CheckExecutionContext = {
  workspace_root: string
  environment?: Readonly<Record<string, string>>
}

export type CheckAdapterOutput = {
  status: CheckExecutionStatus
  exit_code?: number
  signal?: string
  duration_ms: number
  stdout: string
  stderr: string
  attestation: CheckRunnerAttestation
  artifacts?: CheckAdapterArtifact[]
}

export type CheckAdapterArtifact = {
  path: string
  media_type?: string
  content: string | Uint8Array
}

/** A real Seam: portable local processes and isolated workspace runners vary here. */
export interface CheckExecutionAdapter {
  readonly kind: 'portable_process' | 'attested_workspace'
  execute(check: ResolvedCheck, context: CheckExecutionContext): Promise<CheckAdapterOutput>
}

function digest(value: string | Buffer): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`
}

function outputSummary(stdout: string, stderr: string, note?: string): string {
  return redactCapsuleText([note, stdout, stderr].filter(Boolean).join('\n')).text.slice(0, 8_000).trim()
}

const RELEVANT_FILE_HASH_CONCURRENCY = 16

/**
 * Digest one repository-relative path with the same convention as Capsule
 * state capture: file bytes, or a tagged marker for symlinks, non-files, and
 * absent paths. Returns `escapes_workspace` for a path (or existing parent)
 * resolving outside the workspace root.
 */
async function relevantFileStateDigest(
  root: string,
  path: string,
  cache: CheckFileDigestCache,
): Promise<`sha256:${string}` | 'escapes_workspace'> {
  const absolute = resolve(root, path)
  if (isAbsolute(path) || !nestedPath(root, absolute) || absolute === root) return 'escapes_workspace'
  try {
    const parent = await realpath(dirname(absolute))
    if (!nestedPath(root, parent)) return 'escapes_workspace'
    const metadata = await lstat(absolute)
    if (metadata.isSymbolicLink()) return digest(`critique:symlink:${path}`)
    if (!metadata.isFile()) return digest(`critique:not-file:${path}`)
    return await cache.digest(absolute)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return digest(`critique:absent:${path}`)
    throw error
  }
}

/**
 * Re-hash exactly the paths bound in `expected` under `workspaceRoot` and
 * return every path whose digest or presence differs. Paths are contained
 * to the workspace root; an escaping path is always drift.
 */
export async function verifyRelevantFileDigests(
  workspaceRoot: string,
  expected: Readonly<Record<string, string>>,
  options: { digest_cache?: CheckFileDigestCache } = {},
): Promise<RelevantFileDrift[]> {
  const entries = Object.entries(expected).sort(([left], [right]) => left.localeCompare(right))
  if (entries.length === 0) return []
  const root = await realpath(workspaceRoot)
  const cache = options.digest_cache ?? sharedCheckFileDigestCache
  const observed = await mapBounded(entries, RELEVANT_FILE_HASH_CONCURRENCY,
    async ([path]) => relevantFileStateDigest(root, path, cache))
  return entries.flatMap(([path, expectedDigest], index) => observed[index] === expectedDigest
    ? [] : [{ path, expected: expectedDigest, observed: observed[index]! }])
}

/**
 * Digest of the workspace state actually observed after drift. It never equals
 * the expected tree digest, so a drifted result is `state_mismatch` at the
 * protocol level.
 */
function observedStateDigest(check: ResolvedCheck, drift: readonly RelevantFileDrift[]): `sha256:${string}` {
  return digest(JSON.stringify({
    expected_tree_digest: check.state.tree_digest,
    drift: drift.map((item) => [item.path, item.observed]),
  }))
}

function driftNote(phase: 'before' | 'during', drift: readonly RelevantFileDrift[]): string {
  const listed = drift.slice(0, 20).map((item) => item.observed === 'escapes_workspace'
    ? `${item.path} (escapes the workspace)` : item.path)
  const more = drift.length > listed.length ? ` and ${drift.length - listed.length} more` : ''
  return phase === 'before'
    ? `State re-verification failed before execution: ${listed.join(', ')}${more} no longer match the resolved Check state. The command was not run.`
    : `State re-verification failed: ${listed.join(', ')}${more} changed while the Check ran. The result is not bound to the resolved Check state.`
}

function captureArtifacts(check: ResolvedCheck, rawArtifacts: readonly CheckAdapterArtifact[], requireCompleteSet: boolean): {
  manifest: CheckExecutionResult['artifacts']
  output: NonNullable<CheckRawOutput['artifacts']>
} {
  if (rawArtifacts.length > 100) throw new Error('Check Adapter returned too many artifacts.')
  const expected = new Map(check.artifact_capture.files.map((file) => [file.path, file]))
  const seen = new Set<string>()
  let totalBytes = 0
  const manifest: CheckExecutionResult['artifacts'] = []
  const output: NonNullable<CheckRawOutput['artifacts']> = []
  for (const artifact of rawArtifacts) {
    if (seen.has(artifact.path)) throw new Error(`Check Adapter returned duplicate artifact ${artifact.path}.`)
    seen.add(artifact.path)
    const policy = expected.get(artifact.path)
    if (!policy) throw new Error(`Check Adapter returned undeclared artifact ${artifact.path}.`)
    if (artifact.media_type !== undefined && artifact.media_type !== policy.media_type) {
      throw new Error(`Check Adapter returned the wrong media type for artifact ${artifact.path}.`)
    }
    const content = Buffer.from(artifact.content)
    if (content.byteLength > policy.max_bytes) throw new Error(`Check artifact ${artifact.path} exceeds its byte limit.`)
    totalBytes += content.byteLength
    if (totalBytes > check.resources.artifact_bytes) throw new Error('Check artifacts exceed the resource envelope.')
    const artifactDigest = digest(content)
    const metadata = { path: artifact.path, digest: artifactDigest, bytes: content.byteLength, media_type: policy.media_type }
    manifest.push(metadata)
    output.push({ ...metadata, content: new Uint8Array(content) })
  }
  const missing = requireCompleteSet
    ? check.artifact_capture.files.filter((file) => file.required && !seen.has(file.path)).map((file) => file.path)
    : []
  if (missing.length > 0) throw new Error(`Check Adapter omitted required artifacts: ${missing.join(', ')}.`)
  manifest.sort((left, right) => left.path.localeCompare(right.path))
  output.sort((left, right) => left.path.localeCompare(right.path))
  return { manifest, output }
}

/**
 * Deep execution Module. It validates both sides of the execution Seam and is
 * the only Implementation that assembles protocol-level Check Results.
 */
export type CheckExecutorOptions = {
  /** Digest cache used for relevant-file re-verification. Defaults to the process-wide cache. */
  digest_cache?: CheckFileDigestCache
}

export class CheckExecutor {
  readonly adapter: CheckExecutionAdapter
  readonly #digestCache: CheckFileDigestCache

  constructor(adapter: CheckExecutionAdapter, options: CheckExecutorOptions = {}) {
    this.adapter = adapter
    this.#digestCache = options.digest_cache ?? sharedCheckFileDigestCache
  }

  async execute(rawCheck: ResolvedCheck, context: CheckExecutionContext): Promise<CheckExecution> {
    const check = resolvedCheckSchema.parse(rawCheck)
    // State re-verify invariant: the relevant files bound in the resolved state
    // must match disk immediately before and after the command. A drifted
    // workspace never yields a `completed` result.
    const bound = Object.keys(check.state.relevant_file_digests).length
    const verify = () => verifyRelevantFileDigests(context.workspace_root, check.state.relevant_file_digests, {
      digest_cache: this.#digestCache,
    })
    const before = bound > 0 ? await verify() : []
    if (before.length > 0) return this.#driftedBeforeRun(check, before)
    const adapterOutput = await this.adapter.execute(structuredClone(check), context)
    const after = bound > 0 ? await verify() : []
    const runnerAttestation = checkRunnerAttestationSchema.parse(adapterOutput.attestation)
    // The runner attested the starting state; after mid-run drift the result
    // is bound to the observed workspace instead.
    const attestation = after.length > 0
      ? { ...runnerAttestation, workspace_state_digest: observedStateDigest(check, after) }
      : runnerAttestation
    const stateVerification: CheckStateVerification = bound === 0 ? { status: 'not_applicable' }
      : after.length > 0 ? { status: 'drifted_during_run', drift: after } : { status: 'verified', files: bound }
    const status = attestation.workspace_state_digest === check.state.tree_digest && after.length === 0
      ? adapterOutput.status
      : 'state_mismatch'
    const note = after.length > 0 ? driftNote('during', after) : undefined
    const artifacts = captureArtifacts(check, adapterOutput.artifacts ?? [], adapterOutput.status === 'completed')
    const result = checkExecutionResultSchema.parse({
      schema_version: 'critique.check-result.v1',
      check_id: check.check_id,
      status,
      ...(adapterOutput.exit_code === undefined ? {} : { exit_code: adapterOutput.exit_code }),
      ...(adapterOutput.signal ? { signal: adapterOutput.signal } : {}),
      duration_ms: adapterOutput.duration_ms,
      stdout_digest: digest(adapterOutput.stdout),
      stderr_digest: digest(adapterOutput.stderr),
      output_summary: outputSummary(adapterOutput.stdout, adapterOutput.stderr, note),
      state: check.state,
      attestation,
      artifacts: artifacts.manifest,
    })
    return {
      result,
      output: { stdout: adapterOutput.stdout, stderr: adapterOutput.stderr, artifacts: artifacts.output },
      state_verification: stateVerification,
    }
  }

  /**
   * The workspace already drifted, so the command is not run. The synthesized
   * attestation claims no enforcement and binds the observed (not expected)
   * workspace state, which forces `state_mismatch` at the schema level.
   */
  #driftedBeforeRun(check: ResolvedCheck, drift: RelevantFileDrift[]): CheckExecution {
    const note = driftNote('before', drift)
    const result = checkExecutionResultSchema.parse({
      schema_version: 'critique.check-result.v1',
      check_id: check.check_id,
      status: 'state_mismatch',
      duration_ms: 0,
      stdout_digest: digest(''),
      stderr_digest: digest(note),
      output_summary: outputSummary('', '', note),
      state: check.state,
      attestation: {
        isolation: 'process',
        workspace_state_digest: observedStateDigest(check, drift),
        tool_binary_digest: check.tool.binary_digest,
        dependency_digests: {},
        network: 'unsupported',
        writes: 'unsupported',
        resources: {
          wall_timeout: 'unsupported', cpu_time: 'unsupported', memory: 'unsupported', process_count: 'unsupported',
          open_files: 'unsupported', output_bytes: 'unsupported', artifact_bytes: 'unsupported',
        },
      },
      artifacts: [],
    })
    return {
      result,
      output: { stdout: '', stderr: note, artifacts: [] },
      state_verification: { status: 'drifted_before_run', drift },
    }
  }
}

function nestedPath(root: string, candidate: string): boolean {
  const nested = relative(root, candidate)
  return nested === '' || (nested !== '..' && !nested.startsWith(`..${sep}`) && !isAbsolute(nested))
}

async function resolveWorkspaceCwd(workspaceRoot: string, requested: string): Promise<{ root: string; cwd: string }> {
  const root = await realpath(workspaceRoot)
  const candidate = await realpath(resolve(root, requested))
  if (!nestedPath(root, candidate)) throw new Error('Resolved check cwd escapes the allocated workspace.')
  return { root, cwd: candidate }
}

type FileSignature = { size: number; mtimeMs: number; ctimeMs: number; ino: number; dev: number }

export type CheckFileDigestCacheStats = { hits: number; misses: number; reads: number }

/**
 * In-memory `(path, size, mtime, ctime, inode)` → sha256 cache for tool
 * binaries and execution dependencies, so repeated Check runs do not rehash
 * unchanged files. Any content write changes ctime, and entries hashed within
 * the racy window of their last modification are never trusted.
 */
export class CheckFileDigestCache {
  readonly #entries = new Map<string, FileSignature & { digest: `sha256:${string}`; observed_at: number }>()
  readonly #maxEntries: number
  readonly #racyWindowMs: number
  readonly #stats: CheckFileDigestCacheStats = { hits: 0, misses: 0, reads: 0 }

  constructor(options: { max_entries?: number; racy_window_ms?: number } = {}) {
    this.#maxEntries = Math.max(1, options.max_entries ?? 4_096)
    // A negative window disables the racy guard (deterministic tests only).
    this.#racyWindowMs = options.racy_window_ms ?? 2_000
  }

  get stats(): CheckFileDigestCacheStats { return { ...this.#stats } }

  clear(): void { this.#entries.clear() }

  async digest(path: string): Promise<`sha256:${string}`> {
    const metadata = await stat(path)
    const signature: FileSignature = {
      size: metadata.size, mtimeMs: metadata.mtimeMs, ctimeMs: metadata.ctimeMs, ino: metadata.ino, dev: metadata.dev,
    }
    const cached = this.#entries.get(path)
    if (cached && cached.size === signature.size && cached.mtimeMs === signature.mtimeMs && cached.ctimeMs === signature.ctimeMs
      && cached.ino === signature.ino && cached.dev === signature.dev
      && (this.#racyWindowMs < 0 || cached.observed_at - Math.max(cached.mtimeMs, cached.ctimeMs) > this.#racyWindowMs)) {
      this.#stats.hits += 1
      return cached.digest
    }
    this.#stats.misses += 1
    const observedAt = Date.now()
    const content = await readFile(path)
    this.#stats.reads += 1
    const value = digest(content)
    if (content.byteLength === signature.size) {
      this.#entries.delete(path)
      this.#entries.set(path, { ...signature, digest: value, observed_at: observedAt })
      while (this.#entries.size > this.#maxEntries) this.#entries.delete(this.#entries.keys().next().value!)
    }
    return value
  }
}

/** Process-wide default cache used by the portable adapter. */
export const sharedCheckFileDigestCache = new CheckFileDigestCache()

async function resolveExecutable(check: ResolvedCheck, cache: CheckFileDigestCache = sharedCheckFileDigestCache): Promise<string> {
  if (!isAbsolute(check.executable)) throw new Error('Portable check execution requires an absolute executable path.')
  const executable = await realpath(check.executable)
  const actualDigest = await cache.digest(executable)
  if (actualDigest !== check.tool.binary_digest) {
    throw new Error(`Tool binary digest mismatch for ${check.tool.tool_id}.`)
  }
  return executable
}

async function resolveExecutionDependencies(
  check: ResolvedCheck,
  cache: CheckFileDigestCache = sharedCheckFileDigestCache,
): Promise<Record<string, `sha256:${string}`>> {
  const attested: Record<string, `sha256:${string}`> = {}
  for (const dependency of check.dependencies) {
    if (!isAbsolute(dependency.path)) throw new Error(`Execution dependency ${dependency.dependency_id} must use an absolute path.`)
    const metadata = await lstat(dependency.path)
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      throw new Error(`Execution dependency ${dependency.dependency_id} is not a regular non-symlink file.`)
    }
    const actualDigest = await cache.digest(dependency.path)
    if (actualDigest !== dependency.digest) {
      throw new Error(`Execution dependency digest mismatch for ${dependency.dependency_id}.`)
    }
    attested[dependency.dependency_id] = actualDigest
  }
  return attested
}

type PortableArtifactTarget = {
  policy: ResolvedCheck['artifact_capture']['files'][number]
  absolutePath: string
  root: string
  cwd: string
  existingAncestor: string
}

async function nearestExistingAncestor(path: string): Promise<string> {
  let candidate = path
  while (true) {
    try { return await realpath(candidate) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const parent = dirname(candidate)
    if (parent === candidate) throw new Error(`No existing ancestor contains declared artifact ${path}.`)
    candidate = parent
  }
}

async function preparePortableArtifactTargets(root: string, cwd: string, check: ResolvedCheck): Promise<PortableArtifactTarget[]> {
  const targets: PortableArtifactTarget[] = []
  for (const policy of check.artifact_capture.files) {
    const absolutePath = resolve(cwd, policy.path)
    if (!nestedPath(cwd, absolutePath) || !nestedPath(root, absolutePath)) {
      throw new Error(`Declared artifact ${policy.path} escapes the check working directory.`)
    }
    const ancestor = await nearestExistingAncestor(dirname(absolutePath))
    if (!nestedPath(cwd, ancestor) || !nestedPath(root, ancestor)) {
      throw new Error(`Declared artifact ${policy.path} has an ancestor outside the check working directory.`)
    }
    try {
      await lstat(absolutePath)
      throw new Error(`Declared artifact ${policy.path} already exists; local execution will not overwrite it.`)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    targets.push({ policy, absolutePath, root, cwd, existingAncestor: ancestor })
  }
  return targets
}

async function collectPortableArtifacts(targets: readonly PortableArtifactTarget[]): Promise<CheckAdapterArtifact[]> {
  const artifacts: CheckAdapterArtifact[] = []
  for (const target of targets) {
    let exists = true
    let removalPath = target.absolutePath
    try {
      const metadata = await lstat(target.absolutePath)
      if (!metadata.isFile() || metadata.isSymbolicLink()) {
        throw new Error(`Generated artifact ${target.policy.path} is not a regular non-symlink file.`)
      }
      const actualPath = await realpath(target.absolutePath)
      if (!nestedPath(target.cwd, actualPath) || !nestedPath(target.root, actualPath)) {
        exists = false
        throw new Error(`Generated artifact ${target.policy.path} resolves outside the check working directory.`)
      }
      removalPath = actualPath
      if (metadata.size > target.policy.max_bytes) throw new Error(`Generated artifact ${target.policy.path} exceeds its byte limit.`)
      artifacts.push({
        path: target.policy.path,
        media_type: target.policy.media_type,
        content: await readFile(actualPath),
      })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') exists = false
      else throw error
    } finally {
      if (exists) await unlink(removalPath).catch(() => undefined)
      let directory = dirname(target.absolutePath)
      while (directory !== target.existingAncestor && nestedPath(target.existingAncestor, directory)) {
        try { await rmdir(directory) } catch { break }
        directory = dirname(directory)
      }
    }
  }
  return artifacts
}

function safeEnvironment(input?: Readonly<Record<string, string>>): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = Object.create(null) as NodeJS.ProcessEnv
  for (const [key, value] of Object.entries(input ?? {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error(`Invalid check environment key: ${key}.`)
    if (value.includes('\0')) throw new Error(`Check environment value ${key} contains NUL.`)
    environment[key] = value
  }
  return environment
}

function mergeCheckEnvironment(check: ResolvedCheck, context: CheckExecutionContext): Record<string, string> {
  return { ...(context.environment ?? {}), ...check.environment }
}

function killProcessTree(child: ChildProcess, signal: NodeJS.Signals): void {
  if (!child.pid) return
  // POSIX: signal the detached process group; Windows: taskkill /T /F.
  if (killPlatformProcessTree(child.pid, { signal })) return
  try { child.kill(signal) } catch { /* The process already exited. */ }
}

export type PortableProcessAdapterOptions = {
  terminate_grace_ms?: number
  sample_interval_ms?: number
  governor?: ResourceGovernor
  /** Digest cache for tool binaries and dependencies. Defaults to a process-wide cache. */
  digest_cache?: CheckFileDigestCache
}

/**
 * Portable local Adapter. It enforces argv integrity, tool identity, cwd
 * containment, wall time, output bytes, descendant cleanup, and Resource
 * Governor envelopes. Isolation strength is disclosed in attestation.
 */
export class PortableProcessCheckAdapter implements CheckExecutionAdapter {
  readonly kind = 'portable_process' as const
  readonly #terminateGraceMs: number
  readonly #sampleIntervalMs: number
  readonly #governor?: ResourceGovernor
  readonly #digestCache: CheckFileDigestCache

  constructor(options: PortableProcessAdapterOptions = {}) {
    this.#digestCache = options.digest_cache ?? sharedCheckFileDigestCache
    this.#terminateGraceMs = Math.max(0, Math.min(options.terminate_grace_ms ?? 500, 5_000))
    this.#sampleIntervalMs = Math.max(20, Math.min(options.sample_interval_ms ?? 75, 1_000))
    this.#governor = options.governor
  }

  async execute(check: ResolvedCheck, context: CheckExecutionContext): Promise<CheckAdapterOutput> {
    const [{ root, cwd }, executable, dependencyDigests] = await Promise.all([
      resolveWorkspaceCwd(context.workspace_root, check.cwd),
      resolveExecutable(check, this.#digestCache),
      resolveExecutionDependencies(check, this.#digestCache),
    ])
    const artifactTargets = await preparePortableArtifactTargets(root, cwd, check)
    const environment = safeEnvironment(mergeCheckEnvironment(check, context))
    const outputLimit = check.resources.output_bytes
    const started = Date.now()
    const ownedGovernor = !this.#governor
    const governor = this.#governor ?? await createResourceGovernor()
    const resourceAttestation = governor.attestation()

    try {
      return await new Promise<CheckAdapterOutput>((resolveRun) => {
        let settled = false
        let terminationStatus: CheckExecutionStatus | null = null
        let outputBytes = 0
        let inspecting = false
        const stdout: Buffer[] = []
        const stderr: Buffer[] = []
        let forceTimer: NodeJS.Timeout | undefined
        let sampleTimer: NodeJS.Timeout | undefined
        let wallTimer: NodeJS.Timeout | undefined

        const child = spawn(executable, check.args, {
          cwd,
          env: environment,
          shell: false,
          detached: process.platform !== 'win32',
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        })

        const terminate = (status: CheckExecutionStatus) => {
          if (terminationStatus) return
          terminationStatus = status
          killProcessTree(child, 'SIGTERM')
          forceTimer = setTimeout(() => killProcessTree(child, 'SIGKILL'), this.#terminateGraceMs)
          forceTimer.unref()
        }

        const collect = (target: Buffer[], chunk: Buffer) => {
          if (terminationStatus === 'output_limit') return
          const remaining = outputLimit - outputBytes
          if (remaining <= 0) {
            terminate('output_limit')
            return
          }
          const retained = chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk
          target.push(retained)
          outputBytes += retained.byteLength
          if (chunk.byteLength > remaining || outputBytes >= outputLimit) terminate('output_limit')
        }

        const inspect = () => {
          if (!child.pid || terminationStatus || inspecting) return
          inspecting = true
          void governor.inspect(child.pid, check.resources).then((status) => {
            inspecting = false
            if (status) terminate(status)
          }, () => {
            inspecting = false
          })
        }

        const finish = (status: CheckExecutionStatus, exitCode?: number, signal?: string, artifacts?: CheckAdapterArtifact[]) => {
          if (settled) return
          settled = true
          if (wallTimer) clearTimeout(wallTimer)
          if (sampleTimer) clearInterval(sampleTimer)
          if (forceTimer) clearTimeout(forceTimer)
          resolveRun({
            status,
            ...(exitCode === undefined ? {} : { exit_code: exitCode }),
            ...(signal ? { signal } : {}),
            duration_ms: Math.max(0, Date.now() - started),
            stdout: Buffer.concat(stdout).toString('utf8'),
            stderr: Buffer.concat(stderr).toString('utf8'),
            attestation: {
              isolation: resourceAttestation.isolation,
              workspace_state_digest: check.state.tree_digest,
              tool_binary_digest: check.tool.binary_digest,
              dependency_digests: dependencyDigests,
              network: 'unsupported',
              writes: 'unsupported',
              resources: {
                wall_timeout: 'enforced',
                ...resourceAttestation.resources,
                output_bytes: 'enforced',
                artifact_bytes: 'enforced',
              },
            },
            artifacts,
          })
        }

        child.stdout.on('data', (chunk: Buffer) => collect(stdout, chunk))
        child.stderr.on('data', (chunk: Buffer) => collect(stderr, chunk))
        child.once('error', (error) => {
          stderr.push(Buffer.from(String(error)))
          finish('tool_error')
        })
        child.once('close', async (code, signal) => {
          const status = terminationStatus ?? 'completed'
          try {
            const artifacts = await collectPortableArtifacts(artifactTargets)
            finish(status, status === 'completed' ? (code ?? 1) : undefined, signal ?? undefined, artifacts)
          } catch (error) {
            stderr.push(Buffer.from(`Artifact capture failed: ${error instanceof Error ? error.message : String(error)}`))
            finish('tool_error')
          }
        })

        const startWatching = () => {
          if (settled) return
          wallTimer = setTimeout(() => terminate('wall_timeout'), check.resources.wall_timeout_ms)
          wallTimer.unref()
          sampleTimer = setInterval(inspect, this.#sampleIntervalMs)
          sampleTimer.unref()
          inspect()
        }

        const ready = child.pid && governor.attach
          ? governor.attach(child.pid, check.resources)
          : Promise.resolve()
        void ready.then(startWatching, (error: unknown) => {
          stderr.push(Buffer.from(`Resource Governor attach failed: ${error instanceof Error ? error.message : String(error)}`))
          terminate('tool_error')
          startWatching()
        })
      })
    } finally {
      if (ownedGovernor) await governor.dispose?.()
    }
  }
}

export type AttestedWorkspaceCommandRequest = {
  executable: string
  args: string[]
  cwd: string
  environment: Record<string, string>
  resources: ResolvedCheck['resources']
  artifact_capture: ResolvedCheck['artifact_capture']
  network: ResolvedCheck['network']
  writes: ResolvedCheck['writes']
  expected_state_digest: ResolvedCheck['state']['tree_digest']
  expected_tool_digest: ResolvedCheck['tool']['binary_digest']
  expected_dependency_digests: Record<string, `sha256:${string}`>
}

export interface AttestedWorkspaceCommandRunner {
  run(request: AttestedWorkspaceCommandRequest): Promise<CheckAdapterOutput>
}

/**
 * Adapter for an isolated local or remote workspace substrate. The substrate
 * returns explicit enforcement attestation; CheckExecutor validates it before
 * any result enters evidence processing.
 */
export class AttestedWorkspaceCheckAdapter implements CheckExecutionAdapter {
  readonly kind = 'attested_workspace' as const
  readonly runner: AttestedWorkspaceCommandRunner

  constructor(runner: AttestedWorkspaceCommandRunner) {
    this.runner = runner
  }

  async execute(check: ResolvedCheck, context: CheckExecutionContext): Promise<CheckAdapterOutput> {
    const { cwd } = await resolveWorkspaceCwd(context.workspace_root, check.cwd)
    const output = await this.runner.run({
      executable: check.executable,
      args: [...check.args],
      cwd,
      environment: mergeCheckEnvironment(check, context),
      resources: structuredClone(check.resources),
      artifact_capture: structuredClone(check.artifact_capture),
      network: structuredClone(check.network),
      writes: structuredClone(check.writes),
      expected_state_digest: check.state.tree_digest,
      expected_tool_digest: check.tool.binary_digest,
      expected_dependency_digests: Object.fromEntries(
        check.dependencies.map((item) => [item.dependency_id, item.digest]),
      ) as Record<string, `sha256:${string}`>,
    })
    return {
      ...output,
      attestation: checkRunnerAttestationSchema.parse(output.attestation),
    }
  }
}
