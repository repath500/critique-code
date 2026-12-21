/** exec_approval is canonical; autonomy is a compatibility/UI projection. */
export type ApprovalPolicy = 'prompt' | 'always'
export function resolveApprovalPolicy(settings?: { exec_approval?: ApprovalPolicy; autonomy?: 'ask' | 'auto' }): ApprovalPolicy {
  // Conflicting legacy settings resolve to the least permissive policy.
  if (settings?.exec_approval === 'prompt' || settings?.autonomy === 'ask') return 'prompt'
  return settings?.exec_approval === 'always' || settings?.autonomy === 'auto' ? 'always' : 'prompt'
}
export function approvalSettings(policy: ApprovalPolicy) {
  return { exec_approval: policy, autonomy: policy === 'always' ? 'auto' as const : 'ask' as const }
}
export function updateApprovalPolicy(current: ApprovalPolicy, patch?: { exec_approval?: ApprovalPolicy; autonomy?: 'ask' | 'auto' }): ApprovalPolicy {
  return patch?.exec_approval !== undefined || patch?.autonomy !== undefined ? resolveApprovalPolicy(patch) : current
}

// ---- Granular command-prefix allowlists -----------------------------------

const SHELL_META = /&&|\|\||;|\||`|\$\(|\$\{|>|<|\n|\r/
const PREFIX_DEPTH_2 = new Set(['git', 'pnpm', 'npm', 'yarn', 'bun', 'cargo', 'go', 'make', 'deno', 'uv', 'poetry'])
const PREFIX_DEPTH_1 = new Set(['pytest', 'tsc', 'vitest', 'jest', 'eslint', 'prettier', 'ruff', 'mypy'])

/** Strips the trailing "(cwd …)" annotation added by previewAuthorExec. */
export function approvalPreviewCommand(preview: string): string {
  return preview.replace(/\s{2}\(cwd [^)]*\)\s*$/, '').trim()
}

export function hasShellMetacharacters(command: string): boolean {
  return SHELL_META.test(command)
}

/**
 * Derives a conservative allowlist prefix from a run preview, e.g.
 * "pnpm test foo.test.ts" -> "pnpm test", "pytest -x" -> "pytest".
 * Returns undefined for commands with shell metacharacters or unknown programs.
 */
export function extractCommandPrefix(preview: string): string | undefined {
  const command = approvalPreviewCommand(preview)
  if (!command || hasShellMetacharacters(command)) return undefined
  const words = command.split(/\s+/)
  const program = words[0]!
  if (PREFIX_DEPTH_1.has(program)) return program
  if (PREFIX_DEPTH_2.has(program)) {
    const sub = words[1]
    if (!sub || sub.startsWith('-')) return undefined
    return `${program} ${sub}`
  }
  return undefined
}

/** True when the preview starts with an allowed prefix on a word boundary and has no shell chaining. */
export function matchesApprovalPrefix(preview: string, allowedPrefixes: readonly string[]): boolean {
  const command = approvalPreviewCommand(preview)
  if (!command || hasShellMetacharacters(command)) return false
  return allowedPrefixes.some((prefix) => {
    const normalized = prefix.trim().replace(/\s+/g, ' ')
    if (!normalized || hasShellMetacharacters(normalized)) return false
    const candidate = command.replace(/\s+/g, ' ')
    return candidate === normalized || candidate.startsWith(`${normalized} `)
  })
}
