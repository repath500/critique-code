// `critique-code cache status|clear`: what the opt-in local caches hold and
// how to remove it. Clearing skips entries a running process is using and
// reports how many it skipped.

import { critiqueCodeHome } from './critique-code-runtime-config.ts'
import { localCacheNamespaceRoot, localCacheSwitches } from './critique-code-local-cache.ts'
import { PersistentGitObjectCache } from './git-object-cache.ts'
import { IntelligenceDiskCache } from './repository-intelligence-disk-cache.ts'

export type LocalCacheTarget = 'index' | 'git' | 'all'

export type LocalCacheStatus = {
  index: { enabled: boolean; root: string; entries: number; total_bytes: number }
  git: { enabled: boolean; root: string; sources: number; generations: number; pinned_generations: number; total_bytes: number }
}

function caches(env: NodeJS.ProcessEnv) {
  const base = critiqueCodeHome(env)
  return {
    index: new IntelligenceDiskCache({ root: localCacheNamespaceRoot('author', env), base }),
    git: new PersistentGitObjectCache({ root: localCacheNamespaceRoot('git', env), base, maintain_interval_ms: 0 }),
  }
}

export async function localCacheStatus(env: NodeJS.ProcessEnv = process.env): Promise<LocalCacheStatus> {
  const switches = localCacheSwitches(env)
  const { index, git } = caches(env)
  return {
    index: { enabled: switches.index, root: index.root, ...await index.status() },
    git: { enabled: switches.git, root: git.root, ...await git.status() },
  }
}

export async function clearLocalCache(target: LocalCacheTarget, env: NodeJS.ProcessEnv = process.env): Promise<{
  index?: { removed: number; skipped_active: number }
  git?: { removed: number; skipped_active: number }
}> {
  const { index, git } = caches(env)
  return {
    ...(target !== 'git' ? { index: await index.clear() } : {}),
    ...(target !== 'index' ? { git: await git.clear() } : {}),
  }
}

function bytes(value: number): string {
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MiB`
  return `${(value / 1024 / 1024 / 1024).toFixed(2)} GiB`
}

export function formatLocalCacheStatus(status: LocalCacheStatus): string {
  const onOff = (enabled: boolean) => (enabled ? 'on' : 'off')
  return [
    `Index cache (CRITIQUE_CODE_INDEX_CACHE=${onOff(status.index.enabled)})`,
    `  ${status.index.entries} checkout(s), ${bytes(status.index.total_bytes)} — ${status.index.root}`,
    `  Holds parsed symbol and import records, including private identifiers and import paths. No file contents.`,
    `Git cache (CRITIQUE_CODE_GIT_CACHE=${onOff(status.git.enabled)})`,
    `  ${status.git.sources} repositor${status.git.sources === 1 ? 'y' : 'ies'}, ${status.git.generations} generation(s), ${status.git.pinned_generations} in use, ${bytes(status.git.total_bytes)} — ${status.git.root}`,
    `  Holds committed history, which can outlive a deleted branch or checkout until cleared or expired.`,
    `Clear with: critique-code cache clear [index|git]`,
    '',
  ].join('\n')
}

export function formatLocalCacheClear(result: Awaited<ReturnType<typeof clearLocalCache>>): string {
  const lines: string[] = []
  if (result.index) lines.push(`Index cache: removed ${result.index.removed} checkout(s)${result.index.skipped_active ? `, skipped ${result.index.skipped_active} in use` : ''}.`)
  if (result.git) lines.push(`Git cache: removed ${result.git.removed} generation(s)${result.git.skipped_active ? `, skipped ${result.git.skipped_active} in use` : ''}.`)
  return `${lines.join('\n')}\n`
}
