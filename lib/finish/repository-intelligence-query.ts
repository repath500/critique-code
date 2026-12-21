import { posix as path } from 'node:path'

import type {
  RepositoryCall,
  RepositoryImport,
  RepositoryIntelligenceFile,
  RepositoryIntelligenceSnapshot,
  RepositorySymbol,
} from '@critique/protocol'

export type SymbolLocation = RepositorySymbol & { path: string }
export type ReferenceLocation = { path: string; line: number; kind: 'import' | 'reexport' | 'call'; owner?: SymbolLocation }
export type DependencyNeighborhood = {
  center: string
  dependencies: string[]
  dependents: string[]
  unresolved_specifiers: string[]
}

const sourceExtensions = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']
const pythonExtensions = ['.py']
const goExtensions = ['.go']
const rustExtensions = ['.rs']

function extensionOf(filePath: string): string {
  const index = filePath.lastIndexOf('.')
  return index === -1 ? '' : filePath.slice(index).toLowerCase()
}

function containedPath(candidate: string): string | undefined {
  const normalized = path.normalize(candidate)
  if (normalized === '..' || normalized.startsWith('../') || path.isAbsolute(normalized)) return undefined
  return normalized === '.' ? undefined : normalized
}

function containingSymbol(file: RepositoryIntelligenceFile, line: number): SymbolLocation | undefined {
  const match = file.symbols
    .filter((symbol) => symbol.start_line <= line && symbol.end_line >= line)
    .sort((left, right) => (left.end_line - left.start_line) - (right.end_line - right.start_line))[0]
  return match ? { ...match, path: file.path } : undefined
}

function uniqueSorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort()
}

function sameGoPackage(left: string, right: string): boolean {
  return extensionOf(left) === '.go' && extensionOf(right) === '.go' && path.dirname(left) === path.dirname(right)
}

function rustCrateSrc(importer: string): string | undefined {
  const parts = importer.split('/')
  const index = parts.lastIndexOf('src')
  if (index === -1) return undefined
  return parts.slice(0, index + 1).join('/')
}

function specifierNames(specifier: string): string[] {
  return specifier.split(/::|\./).filter((part) => part !== 'crate' && part !== 'super' && part !== 'self')
}

/** Named-query Module; callers never receive a graph query language. */
export class RepositoryIntelligenceQueries {
  readonly #snapshot: RepositoryIntelligenceSnapshot
  readonly #files: ReadonlyMap<string, RepositoryIntelligenceFile>
  #importers?: Map<string, Set<RepositoryIntelligenceFile>>

  constructor(snapshot: RepositoryIntelligenceSnapshot) {
    this.#snapshot = structuredClone(snapshot)
    this.#files = new Map(this.#snapshot.files.map((file) => [file.path, file]))
  }

  #importersOf(target: string): Iterable<RepositoryIntelligenceFile> {
    if (!this.#importers) {
      this.#importers = new Map()
      for (const file of this.#snapshot.files) {
        for (const item of file.imports) {
          const resolved = this.#resolveImport(file.path, item)
          if (!resolved) continue
          let importers = this.#importers.get(resolved)
          if (!importers) {
            importers = new Set()
            this.#importers.set(resolved, importers)
          }
          importers.add(file)
        }
      }
    }
    return this.#importers.get(target) ?? []
  }

  #referenceCandidates(target: string): Set<RepositoryIntelligenceFile> {
    const candidates = new Set(this.#importersOf(target))
    const ownFile = this.#files.get(target)
    if (ownFile) candidates.add(ownFile)
    if (extensionOf(target) === '.go') {
      for (const file of this.#snapshot.files) {
        if (sameGoPackage(file.path, target)) candidates.add(file)
      }
    }
    return candidates
  }

  definitions(name: string): SymbolLocation[] {
    return this.#snapshot.files.flatMap((file) => file.symbols
      .filter((symbol) => symbol.name === name || symbol.qualified_name === name)
      .map((symbol) => ({ ...symbol, path: file.path })))
      .sort((left, right) => left.path.localeCompare(right.path) || left.start_line - right.start_line)
  }

  symbol(symbolId: string): SymbolLocation | undefined {
    for (const file of this.#snapshot.files) {
      const symbol = file.symbols.find((candidate) => candidate.symbol_id === symbolId)
      if (symbol) return { ...symbol, path: file.path }
    }
    return undefined
  }

  references(symbol: SymbolLocation): ReferenceLocation[] {
    const references: ReferenceLocation[] = []
    for (const file of this.#referenceCandidates(symbol.path)) {
      for (const item of file.imports) {
        if (this.#resolveImport(file.path, item) !== symbol.path) continue
        if (item.bindings.length > 0 && !item.bindings.some((binding) => binding.imported === symbol.name || binding.imported === '*')) continue
        references.push({ path: file.path, line: item.line, kind: item.kind === 'reexport' ? 'reexport' : 'import' })
      }
      for (const call of file.calls) {
        if (!this.#callTargetsSymbol(file, call, symbol)) continue
        references.push({ path: file.path, line: call.line, kind: 'call', owner: containingSymbol(file, call.line) })
      }
    }
    return references.sort((left, right) => left.path.localeCompare(right.path) || left.line - right.line || left.kind.localeCompare(right.kind))
  }

  callers(symbol: SymbolLocation): SymbolLocation[] {
    const callers = this.references(symbol).filter((reference) => reference.kind === 'call').flatMap((reference) =>
      reference.owner ? [reference.owner] : [])
    return this.#dedupeSymbols(callers)
  }

  callees(symbol: SymbolLocation): SymbolLocation[] {
    const file = this.#files.get(symbol.path)
    if (!file) return []
    const targets: SymbolLocation[] = []
    for (const call of file.calls.filter((item) => item.line >= symbol.start_line && item.line <= symbol.end_line)) {
      targets.push(...file.symbols.filter((candidate) => candidate.name === call.callee)
        .map((candidate) => ({ ...candidate, path: file.path })))
      for (const item of file.imports) {
        const binding = item.bindings.find((candidate) => candidate.local === call.callee)
        if (!binding) continue
        const targetPath = this.#resolveImport(file.path, item)
        const targetFile = targetPath ? this.#files.get(targetPath) : undefined
        if (!targetFile) continue
        targets.push(...targetFile.symbols.filter((candidate) =>
          binding.imported === '*' || candidate.name === binding.imported)
          .map((candidate) => ({ ...candidate, path: targetFile.path })))
      }
    }
    return this.#dedupeSymbols(targets)
  }

  testsForSymbol(symbol: SymbolLocation): string[] {
    const tests = new Set<string>()
    for (const file of this.#referenceCandidates(symbol.path)) {
      if (!file.is_test) continue
      if (file.imports.some((item) => {
        if (this.#resolveImport(file.path, item) !== symbol.path) return false
        return item.bindings.length === 0 || item.bindings.some((binding) => binding.imported === symbol.name || binding.imported === '*')
      })) tests.add(file.path)
      if (file.calls.some((call) => this.#callTargetsSymbol(file, call, symbol))) tests.add(file.path)
    }
    return [...tests].sort()
  }

  dependencyNeighborhood(center: string, depth = 1): DependencyNeighborhood {
    if (!this.#files.has(center)) throw new Error(`Repository Intelligence has no indexed file ${center}.`)
    const boundedDepth = Math.max(1, Math.min(depth, 5))
    const dependencies = new Set<string>()
    const dependents = new Set<string>()
    const unresolved = new Set<string>()
    let frontier = new Set([center])
    for (let level = 0; level < boundedDepth; level += 1) {
      const next = new Set<string>()
      for (const filePath of frontier) {
        const file = this.#files.get(filePath)!
        for (const item of file.imports) {
          const resolved = this.#resolveImport(file.path, item)
          if (resolved) {
            if (resolved !== center) dependencies.add(resolved)
            if (!dependencies.has(resolved) || level + 1 < boundedDepth) next.add(resolved)
          } else if (item.specifier.startsWith('.')) unresolved.add(`${file.path}:${item.specifier}`)
        }
        for (const candidate of this.#importersOf(filePath)) {
          if (candidate.path !== center) dependents.add(candidate.path)
          next.add(candidate.path)
        }
      }
      frontier = next
    }
    return {
      center,
      dependencies: uniqueSorted(dependencies),
      dependents: uniqueSorted(dependents),
      unresolved_specifiers: uniqueSorted(unresolved),
    }
  }

  changedPublicSymbols(paths: readonly string[]): SymbolLocation[] {
    const changed = new Set(paths)
    return this.#snapshot.files.filter((file) => changed.has(file.path)).flatMap((file) =>
      file.symbols.filter((symbol) => symbol.exported).map((symbol) => ({ ...symbol, path: file.path })))
      .sort((left, right) => left.path.localeCompare(right.path) || left.start_line - right.start_line)
  }

  #resolveImport(importer: string, item: RepositoryImport): string | undefined {
    const extension = extensionOf(importer)
    if (pythonExtensions.includes(extension)) return this.#resolvePythonImport(importer, item.specifier)
    if (goExtensions.includes(extension)) return this.#resolveGoImport(importer, item.specifier)
    if (rustExtensions.includes(extension)) return this.#resolveRustImport(importer, item.specifier)
    return this.#resolveRelativeModule(importer, item.specifier, sourceExtensions, true)
  }

  #resolveRelativeModule(
    importer: string,
    specifier: string,
    extensions: readonly string[],
    indexFiles: boolean,
  ): string | undefined {
    if (!specifier.startsWith('.')) return undefined
    const base = containedPath(path.join(path.dirname(importer), specifier))
    if (!base) return undefined
    const candidates = [base]
    if (!extensions.some((extension) => base.endsWith(extension))) {
      for (const extension of extensions) candidates.push(`${base}${extension}`)
      if (indexFiles) {
        for (const extension of extensions) candidates.push(`${base}/index${extension}`)
      }
      if (extensions.includes('.py')) candidates.push(`${base}/__init__.py`)
      if (extensions.includes('.rs')) candidates.push(`${base}/mod.rs`)
    }
    return candidates.find((candidate) => this.#files.has(candidate))
  }

  #resolvePythonImport(importer: string, specifier: string): string | undefined {
    const match = /^(?<dots>\.*)(?<rest>[A-Za-z_][\w.]*)?$/.exec(specifier)
    if (!match) return undefined
    const dots = match.groups?.dots?.length ?? 0
    const rest = match.groups?.rest ?? ''
    let directory = dots === 0 ? '' : path.dirname(importer)
    for (let index = 1; index < dots; index += 1) {
      if (!directory || directory === '.') return undefined
      directory = path.dirname(directory)
      if (directory === '.') directory = ''
    }
    const modulePath = rest.replace(/\./g, '/')
    const base = containedPath(directory && modulePath ? `${directory}/${modulePath}` : directory || modulePath)
    if (!base) return undefined
    return [`${base}.py`, `${base}/__init__.py`].find((candidate) => this.#files.has(candidate))
  }

  #resolveGoImport(importer: string, specifier: string): string | undefined {
    return this.#resolveRelativeModule(importer, specifier, goExtensions, false)
  }

  #resolveRustImport(importer: string, specifier: string): string | undefined {
    const parts = specifier.split('::').filter(Boolean)
    if (parts.length === 0) return undefined
    const crateSrc = rustCrateSrc(importer)
    let directory: string | undefined
    let segments: string[]
    if (parts[0] === 'crate') {
      if (!crateSrc) return undefined
      directory = crateSrc
      segments = parts.slice(1)
    } else if (parts[0] === 'super') {
      directory = path.dirname(path.dirname(importer))
      if (directory === '.') directory = ''
      segments = parts.slice(1)
    } else if (parts[0] === 'self') {
      directory = path.dirname(importer)
      if (directory === '.') directory = ''
      segments = parts.slice(1)
    } else {
      return undefined
    }
    for (let length = segments.length; length >= 1; length -= 1) {
      const relative = segments.slice(0, length).join('/')
      const base = containedPath(directory ? `${directory}/${relative}` : relative)
      if (!base) continue
      const match = [`${base}.rs`, `${base}/mod.rs`].find((candidate) => this.#files.has(candidate))
      if (match) return match
    }
    return undefined
  }

  #callTargetsSymbol(file: RepositoryIntelligenceFile, call: RepositoryCall, symbol: SymbolLocation): boolean {
    if (file.path === symbol.path && call.callee === symbol.name) return true
    if (sameGoPackage(file.path, symbol.path) && call.callee === symbol.name) return true
    return file.imports.some((item) => {
      if (this.#resolveImport(file.path, item) !== symbol.path) return false
      if (item.bindings.length === 0) {
        return call.callee === symbol.name && specifierNames(item.specifier).includes(symbol.name)
      }
      return item.bindings.some((binding) => binding.local === call.callee
        && (binding.imported === symbol.name || binding.imported === '*'))
    })
  }

  #dedupeSymbols(symbols: SymbolLocation[]): SymbolLocation[] {
    const byId = new Map(symbols.map((symbol) => [symbol.symbol_id, symbol]))
    return [...byId.values()].sort((left, right) => left.path.localeCompare(right.path) || left.start_line - right.start_line)
  }
}
