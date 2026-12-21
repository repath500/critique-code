import { execFile } from 'node:child_process'
import { access, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

import type { ToolProvenance } from '@critique/protocol'

import { sharedCheckFileDigestCache } from './check-execution.ts'
import type { RepositoryNativeToolset } from './repository-native-capabilities.ts'
import type { InstalledCheckTool, StaticCheckToolset } from './static-check-capabilities.ts'

const execFileAsync = promisify(execFile)

const nativeToolSpecs = [
  { name: 'node', args: ['--version'] },
  { name: 'pnpm', args: ['--version'] },
  { name: 'npm', args: ['--version'] },
  { name: 'yarn', args: ['--version'] },
  { name: 'bun', args: ['--version'] },
  { name: 'go', args: ['version'] },
  { name: 'cargo', args: ['--version'] },
] as const

export type LocalCheckToolDiscovery = {
  static_tools: StaticCheckToolset
  native_tools: RepositoryNativeToolset
  unavailable: Array<{ capability: 'scan.secrets' | 'lint.shell'; reason: string }>
}

type ToolProbe = { version?: string; binary_digest: `sha256:${string}` }

// One probe per binary build per process: a chat session re-discovers tools on
// every /review, and each probe forks the tool. Keyed by the file signature so
// an upgraded binary is probed again.
const probeCache = new Map<string, Promise<ToolProbe>>()

// Digesting node/bun/go means reading 50-100 MB, and `--version` forks the
// tool. Both are stable for an unchanged binary, so a stat signature is enough
// to reuse a previous probe across processes.
type DiskProbeEntry = { path: string; size: number; mtime_ms: number; probe: ToolProbe }
type DiskCacheState = { entries: Map<string, DiskProbeEntry>; loaded: Promise<void>; writes: Promise<void> }
const diskCaches = new Map<string, DiskCacheState>()

function toolCachePath(env: NodeJS.ProcessEnv): string {
  const home = env.CRITIQUE_CODE_HOME?.trim()
  if (home && isAbsolute(home)) return join(home, 'tool-cache.json')
  return join(tmpdir(), 'critique-code-tool-cache.json')
}

function diskEntryKey(executable: string, size: number, mtimeMs: number): string {
  return `${executable}\u0001${size}\u0001${mtimeMs}`
}

function parseDiskEntry(value: unknown): DiskProbeEntry | undefined {
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  if (typeof record.path !== 'string' || typeof record.size !== 'number' || typeof record.mtime_ms !== 'number') return undefined
  if (typeof record.binary_digest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(record.binary_digest)) return undefined
  if (record.version !== undefined && typeof record.version !== 'string') return undefined
  return {
    path: record.path,
    size: record.size,
    mtime_ms: record.mtime_ms,
    probe: {
      ...(typeof record.version === 'string' ? { version: record.version } : {}),
      binary_digest: record.binary_digest as `sha256:${string}`,
    },
  }
}

function diskCache(cachePath: string): DiskCacheState {
  const existing = diskCaches.get(cachePath)
  if (existing) return existing
  const entries = new Map<string, DiskProbeEntry>()
  const state: DiskCacheState = { entries, writes: Promise.resolve(), loaded: Promise.resolve() }
  state.loaded = (async () => {
    try {
      const parsed = JSON.parse(await readFile(cachePath, 'utf8')) as { schema_version?: unknown; entries?: unknown }
      if (parsed?.schema_version !== 1 || !parsed.entries || typeof parsed.entries !== 'object') return
      for (const value of Object.values(parsed.entries as Record<string, unknown>)) {
        const entry = parseDiskEntry(value)
        if (entry) entries.set(diskEntryKey(entry.path, entry.size, entry.mtime_ms), entry)
      }
    } catch {}
  })()
  diskCaches.set(cachePath, state)
  return state
}

/** Best-effort atomic persist: discovery must never fail because the cache cannot be written. */
function persistDiskCache(cachePath: string, state: DiskCacheState): void {
  state.writes = state.writes.then(async () => {
    const temporary = `${cachePath}.${process.pid}.${Date.now().toString(36)}.tmp`
    try {
      const entries: Record<string, unknown> = {}
      for (const [key, entry] of state.entries) {
        entries[key] = {
          path: entry.path,
          size: entry.size,
          mtime_ms: entry.mtime_ms,
          binary_digest: entry.probe.binary_digest,
          ...(entry.probe.version ? { version: entry.probe.version } : {}),
        }
      }
      await mkdir(dirname(cachePath), { recursive: true, mode: 0o700 })
      await writeFile(temporary, `${JSON.stringify({ schema_version: 1, entries })}\n`, { mode: 0o600 })
      await rename(temporary, cachePath)
    } catch {
      await rm(temporary, { force: true }).catch(() => undefined)
    }
  })
}

async function probeTool(executable: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<ToolProbe> {
  const metadata = await stat(executable)
  const key = [executable, args.join('\0'), metadata.size, metadata.mtimeMs, metadata.ctimeMs, metadata.ino].join('\u0001')
  const cached = probeCache.get(key)
  if (cached) return cached
  const cachePath = toolCachePath(env)
  const disk = diskCache(cachePath)
  await disk.loaded
  const statKey = diskEntryKey(executable, metadata.size, metadata.mtimeMs)
  const known = disk.entries.get(statKey)
  if (known && known.path === executable && known.size === metadata.size && known.mtime_ms === metadata.mtimeMs) {
    const probe = Promise.resolve(known.probe)
    probeCache.set(key, probe)
    return probe
  }
  const probe = (async () => {
    // Hash and version run concurrently; the hash is shared with the check
    // runtime, which re-verifies the same binary before every execution.
    const [binary_digest, output] = await Promise.all([
      sharedCheckFileDigestCache.digest(executable),
      execFileAsync(executable, [...args], {
        timeout: 5_000,
        env: { NODE_ENV: env.NODE_ENV ?? 'development', PATH: env.PATH ?? '/usr/bin:/bin' },
        windowsHide: true,
      }).catch((error: { stdout?: string; stderr?: string }) => ({ stdout: error.stdout ?? '', stderr: error.stderr ?? '' })),
    ])
    const version = versionFrom(String(output.stdout ?? ''), String(output.stderr ?? ''))
    const value: ToolProbe = { ...(version ? { version } : {}), binary_digest }
    disk.entries.set(statKey, { path: executable, size: metadata.size, mtime_ms: metadata.mtimeMs, probe: value })
    while (disk.entries.size > 128) disk.entries.delete(disk.entries.keys().next().value!)
    persistDiskCache(cachePath, disk)
    return value
  })()
  probeCache.set(key, probe)
  probe.catch(() => probeCache.delete(key))
  while (probeCache.size > 64) probeCache.delete(probeCache.keys().next().value!)
  return probe
}

function versionFrom(stdout: string, stderr: string): string | undefined {
  const match = `${stdout}\n${stderr}`.match(/v?(\d+\.\d+\.\d+)/)
  return match?.[1]
}

async function existingExecutable(candidate: string): Promise<string | undefined> {
  try {
    await access(candidate, fsConstants.X_OK)
    const resolved = await realpath(candidate)
    // stat, not readFile: node/go/gitleaks binaries are 50-100 MB.
    const metadata = await stat(resolved)
    if (!metadata.isFile() || metadata.size === 0) return undefined
    return resolved
  } catch {
    return undefined
  }
}

async function findOnPath(name: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  for (const directory of (env.PATH ?? '').split(delimiter)) {
    if (!directory) continue
    const found = await existingExecutable(join(directory, name))
    if (found) return found
  }
  return undefined
}

async function configuredOrPathExecutable(
  env: NodeJS.ProcessEnv,
  envVar: string,
  names: readonly string[],
): Promise<string | undefined> {
  const configured = env[envVar]?.trim()
  if (configured) {
    if (!isAbsolute(configured)) {
      throw new Error(`${envVar} must be an absolute executable path.`)
    }
    const executable = await existingExecutable(configured)
    if (!executable) throw new Error(`${envVar} does not point at an executable file.`)
    return executable
  }
  for (const name of names) {
    const fromPath = await findOnPath(name, env)
    if (fromPath) return fromPath
  }
  return undefined
}

async function attestUserInstalled(input: {
  tool_id: string
  executable: string
  version_args: readonly string[]
  env: NodeJS.ProcessEnv
  missing_version: string
}): Promise<InstalledCheckTool> {
  const probe = await probeTool(input.executable, input.version_args, input.env)
  const version = probe.version
  if (!version) throw new Error(input.missing_version)
  const provenance: ToolProvenance = {
    tool_id: input.tool_id,
    version,
    binary_digest: probe.binary_digest,
    source: 'user_installed',
    license_class: 'permissive',
  }
  return { executable: input.executable, provenance }
}

async function optionalPathTool(input: {
  env: NodeJS.ProcessEnv
  env_var: string
  names: readonly string[]
  tool_id: string
  version_args: readonly string[]
}): Promise<InstalledCheckTool | undefined> {
  try {
    const executable = await configuredOrPathExecutable(input.env, input.env_var, input.names)
    if (!executable) return undefined
    return await attestUserInstalled({
      tool_id: input.tool_id,
      executable,
      version_args: input.version_args,
      env: input.env,
      missing_version: `${input.tool_id} did not report a parseable version.`,
    })
  } catch {
    return undefined
  }
}

async function attestPathTool(
  name: (typeof nativeToolSpecs)[number]['name'],
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<InstalledCheckTool | undefined> {
  const executable = await findOnPath(name, env)
  if (!executable) return undefined
  try {
    const probe = await probeTool(executable, args, env)
    const version = probe.version
    if (!version) return undefined
    return {
      executable,
      provenance: {
        tool_id: name,
        version,
        binary_digest: probe.binary_digest,
        source: 'user_installed',
        license_class: 'permissive',
      },
    }
  } catch {
    return undefined
  }
}

async function discoverNativeTools(env: NodeJS.ProcessEnv): Promise<RepositoryNativeToolset> {
  const entries = await Promise.all(nativeToolSpecs.map(async (spec) => {
    const tool = await attestPathTool(spec.name, spec.args, env)
    return tool ? ([spec.name, tool] as const) : undefined
  }))
  return Object.fromEntries(entries.filter((entry): entry is readonly [typeof nativeToolSpecs[number]['name'], InstalledCheckTool] => Boolean(entry)))
}

async function discoverRequiredStaticTool(input: {
  env: NodeJS.ProcessEnv
  env_var: string
  names: readonly string[]
  tool_id: string
  version_args: readonly string[]
  capability: 'scan.secrets' | 'lint.shell'
  missing: string
  missing_version: string
}): Promise<{ tool?: InstalledCheckTool; unavailable?: LocalCheckToolDiscovery['unavailable'][number] }> {
  try {
    const executable = await configuredOrPathExecutable(input.env, input.env_var, input.names)
    if (!executable) return { unavailable: { capability: input.capability, reason: input.missing } }
    const tool = await attestUserInstalled({
      tool_id: input.tool_id,
      executable,
      version_args: input.version_args,
      env: input.env,
      missing_version: input.missing_version,
    })
    return { tool }
  } catch (error) {
    return {
      unavailable: {
        capability: input.capability,
        reason: error instanceof Error ? error.message : String(error),
      },
    }
  }
}

/**
 * Discovers host tools the CritiqueCode CLI may attest. Gitleaks is the blocking
 * secret scanner. ShellCheck, ripgrep, and ast-grep may be attested from PATH as
 * user-installed. Node/Go/Rust package tools may be attested from PATH as
 * user-installed; Python, Ruff, and Pyright are never resolved from PATH.
 */
export async function discoverLocalCheckTools(input: {
  env?: NodeJS.ProcessEnv
} = {}): Promise<LocalCheckToolDiscovery> {
  const env = input.env ?? process.env
  const [native_tools, gitleaksResult, shellcheckResult, ripgrep, astGrep] = await Promise.all([
    discoverNativeTools(env),
    discoverRequiredStaticTool({
      env,
      env_var: 'CRITIQUE_CODE_GITLEAKS',
      names: ['gitleaks'],
      tool_id: 'gitleaks',
      version_args: ['version'],
      capability: 'scan.secrets',
      missing: 'No digest-attested Gitleaks executable is available for scan.secrets.',
      missing_version: 'Gitleaks did not report a parseable version.',
    }),
    discoverRequiredStaticTool({
      env,
      env_var: 'CRITIQUE_CODE_SHELLCHECK',
      names: ['shellcheck'],
      tool_id: 'shellcheck',
      version_args: ['--version'],
      capability: 'lint.shell',
      missing: 'No digest-attested ShellCheck executable is available for lint.shell.',
      missing_version: 'ShellCheck did not report a parseable version.',
    }),
    optionalPathTool({
      env,
      env_var: 'CRITIQUE_CODE_RIPGREP',
      names: ['rg'],
      tool_id: 'ripgrep',
      version_args: ['--version'],
    }),
    optionalPathTool({
      env,
      env_var: 'CRITIQUE_CODE_AST_GREP',
      names: ['ast-grep', 'ast_grep'],
      tool_id: 'ast-grep',
      version_args: ['--version'],
    }),
  ])
  const static_tools: StaticCheckToolset = {
    ...(gitleaksResult.tool ? { gitleaks: gitleaksResult.tool } : {}),
    ...(shellcheckResult.tool ? { shellcheck: shellcheckResult.tool } : {}),
    ...(ripgrep ? { ripgrep } : {}),
    ...(astGrep ? { ast_grep: astGrep } : {}),
  }
  return {
    static_tools,
    native_tools,
    unavailable: [
      ...(gitleaksResult.unavailable ? [gitleaksResult.unavailable] : []),
      ...(shellcheckResult.unavailable ? [shellcheckResult.unavailable] : []),
    ],
  }
}
