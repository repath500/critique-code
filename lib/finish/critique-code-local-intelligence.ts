import type { ChangeCapsule } from '../change-capsule/index.ts'
import type { RepositoryIntelligenceSnapshot, ThreatModel } from '@critique/protocol'
import type { RepositoryFileInventory } from './repository-capability-scanner.ts'
import { RepositoryIntelligenceBuilder, repositoryKey } from './repository-intelligence-builder.ts'
import { LocalRepositorySourceAdapter } from './repository-intelligence-source.ts'
import { MemoryRepositoryIntelligenceStore } from './repository-intelligence-store.ts'
import { compileStructuralThreatModel } from './threat-model-controller.ts'

const MAX_INDEXED_PATHS = 80

class ExplicitPathInventory implements RepositoryFileInventory {
  readonly #paths: readonly string[]
  constructor(paths: readonly string[]) {
    this.#paths = [...new Set(paths)].filter(Boolean).sort().slice(0, MAX_INDEXED_PATHS)
  }
  async list(): Promise<string[]> {
    return [...this.#paths]
  }
}

export type LocalReviewContext = {
  intelligence?: RepositoryIntelligenceSnapshot
  threat_models: ThreatModel[]
}

/**
 * Bounded changed-path intelligence for local CritiqueCode reviews. Full-tree
 * indexing stays out of the CLI hot path; this snapshot is source-free and may
 * seed a structural Threat Model so security lanes are not blocked pre-spend.
 */
export async function buildLocalReviewContext(input: {
  repositoryRoot: string
  capsule: ChangeCapsule
  now?: () => Date
}): Promise<LocalReviewContext> {
  const paths = [...input.capsule.changed_paths, ...input.capsule.untracked_files.map((file) => file.path)]
  if (paths.length === 0) return { threat_models: [] }
  try {
    const intelligence = await new RepositoryIntelligenceBuilder({
      source: new LocalRepositorySourceAdapter({ inventory: new ExplicitPathInventory(paths) }),
      store: new MemoryRepositoryIntelligenceStore(),
      now: input.now,
    }).build({
      repository_root: input.repositoryRoot,
      repository_key: repositoryKey(input.repositoryRoot),
      state_digest: input.capsule.digest,
    })
    const threatModel = compileStructuralThreatModel({
      repository_state_digest: input.capsule.digest,
      changed_paths: paths,
      intelligence,
      now: input.now,
    })
    return {
      intelligence,
      threat_models: threatModel ? [threatModel] : [],
    }
  } catch {
    return { threat_models: [] }
  }
}
