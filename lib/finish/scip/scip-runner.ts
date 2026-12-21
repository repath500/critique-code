import { execFile } from 'node:child_process'
import { access, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { ScipCodeGraph, type ScipBounds } from './scip-index.ts'

export type ScipToolId = 'scip-typescript' | 'scip-python'

export type ScipCommandResult = { exitCode: number; stdout: string; stderr: string }

export type ScipCommandRunner = {
  run(argv: readonly string[], options: { cwd: string; timeoutMs: number }): Promise<ScipCommandResult>
}

export const DEFAULT_SCIP_TOOLS: Record<ScipToolId, { executable: string; args: string[] }> = {
  'scip-typescript': { executable: 'scip-typescript', args: ['index'] },
  'scip-python': { executable: 'scip-python', args: ['index'] },
}

export const DEFAULT_SCIP_TIMEOUT_MS = 180_000
export const MAX_SCIP_TIMEOUT_MS = 600_000

/** Default local runner: argv exec only, never a shell string. */
export const localScipCommandRunner: ScipCommandRunner = {
  run(argv, options) {
    return new Promise((resolve) => {
      const [executable, ...args] = argv as [string, ...string[]]
      execFile(executable, args, { cwd: options.cwd, timeout: options.timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
        if (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'number') {
          resolve({ exitCode: (error as { code: number }).code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
          return
        }
        resolve({ exitCode: error ? 1 : 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? (error instanceof Error ? error.message : '')) })
      })
    })
  },
}

export async function detectScipTool(
  tool: ScipToolId,
  runner: ScipCommandRunner = localScipCommandRunner,
  cwd = '.',
): Promise<boolean> {
  const spec = DEFAULT_SCIP_TOOLS[tool]
  const result = await runner.run([spec.executable, '--version'], { cwd, timeoutMs: 10_000 }).catch(() => null)
  return result?.exitCode === 0
}

/**
 * Run a SCIP indexer over a local checkout and parse `index.scip`.
 * Returns null (never throws) when the tool is absent or indexing fails, so
 * callers fall back to heuristic candidates.
 */
export async function runScipIndexing(options: {
  repositoryRoot: string
  tool: ScipToolId
  timeoutMs?: number
  bounds?: ScipBounds
  runner?: ScipCommandRunner
  readIndex?: (root: string) => Promise<Uint8Array>
}): Promise<ScipCodeGraph | null> {
  const runner = options.runner ?? localScipCommandRunner
  const spec = DEFAULT_SCIP_TOOLS[options.tool]
  const timeoutMs = Math.max(1_000, Math.min(options.timeoutMs ?? DEFAULT_SCIP_TIMEOUT_MS, MAX_SCIP_TIMEOUT_MS))
  const result = await runner.run([spec.executable, ...spec.args], { cwd: options.repositoryRoot, timeoutMs }).catch(() => null)
  if (!result || result.exitCode !== 0) return null
  try {
    const bytes = options.readIndex
      ? await options.readIndex(options.repositoryRoot)
      : new Uint8Array(await readFile(join(options.repositoryRoot, 'index.scip')))
    return ScipCodeGraph.parse(bytes, options.bounds)
  } catch {
    return null
  }
}

/**
 * Boat snapshot setupScript installing the SCIP indexers inside the
 * sandbox. Pure string builder: tests assert its shape, nothing executes
 * it. Tool versions are whatever the registries currently serve
 * (`@sourcegraph/scip-typescript` via npm, `scip-python` via pip);
 * snapshots bake the result so runs stay reproducible per snapshot.
 */
export function boatScipSetupScript(options: { typescript?: boolean; python?: boolean } = {}): string {
  const lines: string[] = ['set -eu']
  if (options.typescript ?? true) lines.push('npm install -g @sourcegraph/scip-typescript')
  if (options.python ?? true) lines.push('python3 -m pip install --quiet scip-python')
  lines.push('scip-typescript --version >/dev/null 2>&1 || true')
  return lines.join('\n')
}

/** Opt-in integration helper: probe for a real local binary. Skipped in unit tests. */
export async function localScipBinaryPresent(tool: ScipToolId): Promise<boolean> {
  try {
    await access(join(process.env.PATH?.split(':')[0] ?? '', DEFAULT_SCIP_TOOLS[tool].executable))
    return true
  } catch {
    return detectScipTool(tool)
  }
}
