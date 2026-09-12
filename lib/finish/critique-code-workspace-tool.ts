import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { z } from 'zod'

import { safeRepoPath } from './critique-code-web-changes.ts'
import { renameTsIdentifier } from './critique-code-ts-edit.ts'
import {
  fetchReadablePage,
  findFreePort,
  globWorkspace,
  grepWorkspaceIntel,
  parseDotenvKeys,
  parseStructuredConfig,
  unifiedDiff,
} from './critique-code-workspace-intel.ts'
import { CritiqueCodeWorkspaceMemory, ToolOutputLru } from './critique-code-workspace-memory.ts'
import type { PiProjectedTool } from './pi-check-tool.ts'

const WORKSPACE_ACTIONS = [
  'glob',
  'grep',
  'diff',
  'parse_config',
  'env_keys',
  'fetch',
  'port',
  'memory_remember',
  'memory_recall',
  'rename_ts',
] as const

export type WorkspaceToolAction = (typeof WORKSPACE_ACTIONS)[number]

const EXPLORE_ACTIONS = new Set<WorkspaceToolAction>([
  'glob',
  'grep',
  'parse_config',
  'env_keys',
  'memory_recall',
])

export const workspaceToolInputSchema = z.object({
  action: z.enum(WORKSPACE_ACTIONS),
  pattern: z.string().trim().min(1).max(512).optional(),
  query: z.string().trim().min(1).max(2_000).optional(),
  path: z.string().trim().min(1).max(1_024).optional(),
  before: z.string().max(200_000).optional(),
  after: z.string().max(200_000).optional(),
  kind: z.enum(['json', 'yaml', 'toml', 'auto']).optional(),
  url: z.string().trim().min(1).max(2_048).optional(),
  key: z.string().trim().min(1).max(200).optional(),
  value: z.string().max(8_192).optional(),
  from: z.string().trim().min(1).max(200).optional(),
  to: z.string().trim().min(1).max(200).optional(),
  memory_kind: z.enum(['fact', 'decision', 'experiment', 'milestone']).optional(),
  status: z.enum(['planned', 'active', 'done', 'blocked']).optional(),
  source_paths: z.array(z.string().min(1).max(1024)).max(12).optional(),
}).strict()

export const workspaceToolInputJsonSchema = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: [...WORKSPACE_ACTIONS] },
    pattern: { type: 'string' },
    query: { type: 'string' },
    path: { type: 'string' },
    before: { type: 'string' },
    after: { type: 'string' },
    kind: { type: 'string', enum: ['json', 'yaml', 'toml', 'auto'] },
    url: { type: 'string' },
    key: { type: 'string' },
    value: { type: 'string' },
    from: { type: 'string' },
    to: { type: 'string' },
    memory_kind: { type: 'string', enum: ['fact', 'decision', 'experiment', 'milestone'] },
    status: { type: 'string', enum: ['planned', 'active', 'done', 'blocked'] },
    source_paths: { type: 'array', items: { type: 'string' }, maxItems: 12 },
  },
  required: ['action'],
  additionalProperties: false,
} as const

export type WorkspaceToolOptions = {
  workspace_root: string
  memory: CritiqueCodeWorkspaceMemory
  explore?: boolean
}

export class PiWorkspaceToolProjection {
  readonly #root: string
  readonly #memory: CritiqueCodeWorkspaceMemory
  readonly #explore: boolean
  readonly #lru = new ToolOutputLru(48, 180_000)

  constructor(options: WorkspaceToolOptions) {
    this.#root = options.workspace_root
    this.#memory = options.memory
    this.#explore = options.explore === true
  }

  async execute(rawInput: unknown): Promise<unknown> {
    const input = workspaceToolInputSchema.parse(rawInput)
    if (this.#explore && !EXPLORE_ACTIONS.has(input.action)) {
      throw new Error(`Explore workers cannot run critique_workspace ${input.action}.`)
    }
    const result = await this.#run(input)
    const encoded = JSON.stringify(result)
    this.#lru.set(input.action, encoded)
    return result
  }

  async #run(input: z.infer<typeof workspaceToolInputSchema>): Promise<unknown> {
    switch (input.action) {
      case 'glob':
        if (!input.pattern) throw new Error('glob requires pattern.')
        return { paths: await globWorkspace(this.#root, input.pattern) }
      case 'grep':
        if (!input.query) throw new Error('grep requires query.')
        return { hits: await grepWorkspaceIntel(this.#root, input.query) }
      case 'diff': {
        if (!input.path) throw new Error('diff requires path.')
        const current = await readFile(safeRepoPath(this.#root, input.path), 'utf8')
        const previous = input.before ?? ''
        return { path: input.path, patch: unifiedDiff(previous, input.after ?? current, input.path) }
      }
      case 'parse_config': {
        if (!input.path) throw new Error('parse_config requires path.')
        const text = await readFile(safeRepoPath(this.#root, input.path), 'utf8')
        return parseStructuredConfig(text, input.kind ?? 'auto')
      }
      case 'env_keys': {
        const rel = input.path ?? '.env'
        try {
          const text = await readFile(safeRepoPath(this.#root, rel), 'utf8')
          return { path: rel, keys: parseDotenvKeys(text), limitation: 'Values are never returned.' }
        } catch {
          return { path: rel, keys: [], limitation: 'File missing. Values are never returned.' }
        }
      }
      case 'fetch':
        if (!input.url) throw new Error('fetch requires url.')
        return fetchReadablePage(input.url)
      case 'port':
        return { port: await findFreePort() }
      case 'memory_remember': {
        if (!input.key || input.value === undefined) throw new Error('memory_remember requires key and value.')
        const sources: Record<string, string> = {}
        for (const path of input.source_paths ?? []) {
          sources[path] = createHash('sha256').update(await readFile(safeRepoPath(this.#root, path))).digest('hex')
        }
        await this.#memory.remember(input.key, input.value, {
          kind: input.memory_kind, status: input.status, sources,
        })
        return { ok: true, key: input.key }
      }
      case 'memory_recall':
        return { records: this.#memory.recall(input.query ?? input.key ?? '') }
      case 'rename_ts': {
        if (!input.path || !input.from || !input.to) throw new Error('rename_ts requires path, from, and to.')
        const source = await readFile(safeRepoPath(this.#root, input.path), 'utf8')
        const renamed = renameTsIdentifier({ source, fileName: input.path, from: input.from, to: input.to })
        return {
          ...renamed,
          path: input.path,
          limitation: 'This does not write the file. Apply the returned source with critique_write_file.',
        }
      }
    }
  }
}

export function createPiWorkspaceProjectedTool(projection: PiWorkspaceToolProjection): PiProjectedTool {
  return {
    name: 'critique_workspace',
    label: 'Workspace intel',
    description: [
      'Search, parse, remember, and fetch inside this repository without a shell.',
      'Actions: glob, grep, diff, parse_config, env_keys, fetch, port, memory_remember, memory_recall, rename_ts.',
      'rename_ts returns edited source only. env_keys returns names, never values.',
      'Use memory_remember for discoveries, decisions, failed experiments and milestone progress. Set memory_kind, status and source_paths to retain useful context across restarts. Milestone done is an author note, never proof of task completion.',
      'fetch is a single public http(s) page. Other processes stay on critique_run.',
    ].join(' '),
    effect: 'read',
    input_schema: workspaceToolInputJsonSchema,
    execute: async (input) => projection.execute(input),
  }
}
