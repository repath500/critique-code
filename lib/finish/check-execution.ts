import { createHash } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import { lstat, readFile, realpath, rmdir, unlink } from 'node:fs/promises'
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
import type { CheckRawOutput } from './check-output-parser.ts'
import { createResourceGovernor, type ResourceGovernor } from './resource-governor.ts'

export type CheckExecution = {
  result: CheckExecutionResult
  output: CheckRawOutput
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

function outputSummary(stdout: string, stderr: string): string {
  return redactCapsuleText([stdout, stderr].filter(Boolean).join('\n')).text.slice(0, 8_000).trim()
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
export class CheckExecutor {
  readonly adapter: CheckExecutionAdapter

  constructor(adapter: CheckExecutionAdapter) {
    this.adapter = adapter
  }

  async execute(rawCheck: ResolvedCheck, context: CheckExecutionContext): Promise<CheckExecution> {
    const check = resolvedCheckSchema.parse(rawCheck)
    const adapterOutput = await this.adapter.execute(structuredClone(check), context)
    const attestation = checkRunnerAttestationSchema.parse(adapterOutput.attestation)
    const status = attestation.workspace_state_digest === check.state.tree_digest
      ? adapterOutput.status
      : 'state_mismatch'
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
      output_summary: outputSummary(adapterOutput.stdout, adapterOutput.stderr),
      state: check.state,
      attestation,
      artifacts: artifacts.manifest,
    })
    return {
      result,
      output: { stdout: adapterOutput.stdout, stderr: adapterOutput.stderr, artifacts: artifacts.output },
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

async function resolveExecutable(check: ResolvedCheck): Promise<string> {
  if (!isAbsolute(check.executable)) throw new Error('Portable check execution requires an absolute executable path.')
  const executable = await realpath(check.executable)
  const actualDigest = digest(await readFile(executable))
  if (actualDigest !== check.tool.binary_digest) {
    throw new Error(`Tool binary digest mismatch for ${check.tool.tool_id}.`)
  }
  return executable
}

async function resolveExecutionDependencies(check: ResolvedCheck): Promise<Record<string, `sha256:${string}`>> {
  const attested: Record<string, `sha256:${string}`> = {}
  for (const dependency of check.dependencies) {
    if (!isAbsolute(dependency.path)) throw new Error(`Execution dependency ${dependency.dependency_id} must use an absolute path.`)
    const metadata = await lstat(dependency.path)
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      throw new Error(`Execution dependency ${dependency.dependency_id} is not a regular non-symlink file.`)
    }
    const actualDigest = digest(await readFile(dependency.path))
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
  try {
    if (process.platform !== 'win32') process.kill(-child.pid, signal)
    else child.kill(signal)
  } catch {
    try { child.kill(signal) } catch { /* The process already exited. */ }
  }
}

export type PortableProcessAdapterOptions = {
  terminate_grace_ms?: number
  sample_interval_ms?: number
  governor?: ResourceGovernor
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

  constructor(options: PortableProcessAdapterOptions = {}) {
    this.#terminateGraceMs = Math.max(0, Math.min(options.terminate_grace_ms ?? 500, 5_000))
    this.#sampleIntervalMs = Math.max(20, Math.min(options.sample_interval_ms ?? 75, 1_000))
    this.#governor = options.governor
  }

  async execute(check: ResolvedCheck, context: CheckExecutionContext): Promise<CheckAdapterOutput> {
    const [{ root, cwd }, executable, dependencyDigests] = await Promise.all([
      resolveWorkspaceCwd(context.workspace_root, check.cwd),
      resolveExecutable(check),
      resolveExecutionDependencies(check),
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
