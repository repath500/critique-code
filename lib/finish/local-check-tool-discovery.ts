import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { access, readFile, realpath } from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

import type { ToolProvenance } from '@critique/protocol'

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

function digest(value: Buffer): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`
}

function versionFrom(stdout: string, stderr: string): string | undefined {
  const match = `${stdout}\n${stderr}`.match(/v?(\d+\.\d+\.\d+)/)
  return match?.[1]
}

async function existingExecutable(candidate: string): Promise<string | undefined> {
  try {
    await access(candidate, fsConstants.X_OK)
    const resolved = await realpath(candidate)
    const contents = await readFile(resolved)
    if (contents.length === 0) return undefined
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
  const binary = await readFile(input.executable)
  let stdout = ''
  let stderr = ''
  try {
    const result = await execFileAsync(input.executable, [...input.version_args], {
      timeout: 5_000,
      env: { NODE_ENV: input.env.NODE_ENV ?? 'development', PATH: input.env.PATH ?? '/usr/bin:/bin' },
      windowsHide: true,
    })
    stdout = result.stdout
    stderr = result.stderr
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string }
    stdout = failure.stdout ?? ''
    stderr = failure.stderr ?? ''
  }
  const version = versionFrom(stdout, stderr)
  if (!version) throw new Error(input.missing_version)
  const provenance: ToolProvenance = {
    tool_id: input.tool_id,
    version,
    binary_digest: digest(binary),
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
    const binary = await readFile(executable)
    const result = await execFileAsync(executable, [...args], {
      timeout: 5_000,
      env: { NODE_ENV: env.NODE_ENV ?? 'development', PATH: env.PATH ?? '/usr/bin:/bin' },
      windowsHide: true,
    }).catch((error: { stdout?: string; stderr?: string }) => error)
    const version = versionFrom(result.stdout ?? '', result.stderr ?? '')
    if (!version || binary.length === 0) return undefined
    return {
      executable,
      provenance: {
        tool_id: name,
        version,
        binary_digest: digest(binary),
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
