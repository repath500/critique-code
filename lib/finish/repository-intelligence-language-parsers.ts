import {
  repositoryIntelligenceFileSchema,
  type RepositoryCall,
  type RepositoryImport,
  type RepositoryIntelligenceFile,
  type RepositorySymbol,
} from '@critique/protocol'

import {
  dedupe,
  isTestPath,
  symbolId,
  TypeScriptRepositoryParser,
  type RepositoryLanguageParser,
} from './repository-intelligence-parser.ts'

const PYTHON_CALL_SKIP = new Set([
  'def', 'class', 'if', 'elif', 'else', 'for', 'while', 'with', 'return', 'yield',
  'await', 'async', 'lambda', 'and', 'or', 'not', 'in', 'is', 'assert', 'raise',
  'try', 'except', 'finally', 'from', 'import', 'as', 'pass', 'break', 'continue',
  'global', 'nonlocal', 'del', 'match', 'case', 'True', 'False', 'None',
])

const GO_CALL_SKIP = new Set([
  'func', 'if', 'for', 'switch', 'select', 'case', 'go', 'defer', 'return', 'range',
  'type', 'struct', 'interface', 'map', 'chan', 'import', 'package', 'var', 'const',
])

const RUST_CALL_SKIP = new Set([
  'fn', 'if', 'for', 'while', 'loop', 'match', 'return', 'impl', 'struct', 'enum',
  'trait', 'use', 'let', 'pub', 'async', 'unsafe', 'where', 'mod', 'crate', 'self',
  'super', 'type', 'const', 'static', 'move', 'box', 'ref', 'mut',
])

function graphFile(input: {
  path: string
  content_digest: `sha256:${string}`
  bytes: number
  language: string
  parser_id: string
  symbols: RepositorySymbol[]
  imports: RepositoryImport[]
  calls: RepositoryCall[]
}): RepositoryIntelligenceFile {
  return repositoryIntelligenceFileSchema.parse({
    path: input.path,
    content_digest: input.content_digest,
    bytes: input.bytes,
    language: input.language,
    parser_id: input.parser_id,
    symbols: dedupe(input.symbols, (symbol) => symbol.symbol_id),
    imports: dedupe(input.imports, (item) => `${item.kind}\0${item.specifier}\0${item.line}`),
    calls: dedupe(input.calls, (call) => `${call.callee}\0${call.line}`),
    is_test: isTestPath(input.path),
  })
}

function addSymbol(
  symbols: RepositorySymbol[],
  path: string,
  name: string,
  kind: RepositorySymbol['kind'],
  startLine: number,
  endLine: number,
  exported: boolean,
  parentName?: string,
): void {
  const qualifiedName = parentName ? `${parentName}.${name}` : name
  symbols.push({
    symbol_id: symbolId(path, qualifiedName, startLine),
    name,
    qualified_name: qualifiedName,
    kind,
    exported,
    start_line: startLine,
    end_line: Math.max(endLine, startLine),
  })
}

function maskQuotedAndComments(source: string, options: {
  lineComment?: string
  blockComment?: { start: string; end: string }
  quotes?: readonly string[]
  keepStringContents?: boolean
}): string {
  const quotes = options.quotes ?? ['"', "'"]
  const out: string[] = []
  let i = 0
  while (i < source.length) {
    if (options.lineComment && source.startsWith(options.lineComment, i)) {
      while (i < source.length && source[i] !== '\n') {
        out.push(' ')
        i += 1
      }
      continue
    }
    if (options.blockComment && source.startsWith(options.blockComment.start, i)) {
      out.push(' '.repeat(options.blockComment.start.length))
      i += options.blockComment.start.length
      while (i < source.length && !source.startsWith(options.blockComment.end, i)) {
        out.push(source[i] === '\n' ? '\n' : ' ')
        i += 1
      }
      if (source.startsWith(options.blockComment.end, i)) {
        out.push(' '.repeat(options.blockComment.end.length))
        i += options.blockComment.end.length
      }
      continue
    }
    const quote = quotes.find((item) => source.startsWith(item, i))
    if (quote) {
      out.push(quote)
      i += quote.length
      while (i < source.length) {
        if (source[i] === '\\') {
          out.push(options.keepStringContents ? source[i]! : ' ')
          if (i + 1 < source.length) {
            const next = source[i + 1]!
            out.push(options.keepStringContents ? next : next === '\n' ? '\n' : ' ')
            i += 2
          } else {
            i += 1
          }
          continue
        }
        if (source.startsWith(quote, i)) {
          out.push(quote)
          i += quote.length
          break
        }
        const character = source[i]!
        out.push(options.keepStringContents ? character : character === '\n' ? '\n' : ' ')
        i += 1
      }
      continue
    }
    out.push(source[i]!)
    i += 1
  }
  return out.join('')
}

function maskPython(source: string): string {
  const out: string[] = []
  let i = 0
  while (i < source.length) {
    const character = source[i]!
    if (character === '#') {
      while (i < source.length && source[i] !== '\n') {
        out.push(' ')
        i += 1
      }
      continue
    }
    if (character === "'" || character === '"') {
      const triple = source.slice(i, i + 3) === character.repeat(3)
      const quote = triple ? character.repeat(3) : character
      out.push(quote)
      i += quote.length
      while (i < source.length) {
        if (source[i] === '\\') {
          out.push(' ')
          if (i + 1 < source.length) {
            out.push(source[i + 1] === '\n' ? '\n' : ' ')
            i += 2
          } else {
            i += 1
          }
          continue
        }
        if (source.startsWith(quote, i)) {
          out.push(quote)
          i += quote.length
          break
        }
        out.push(source[i] === '\n' ? '\n' : ' ')
        i += 1
      }
      continue
    }
    out.push(character)
    i += 1
  }
  return out.join('')
}

function closeBraceLine(lines: readonly string[], startLine: number): number {
  let depth = 0
  let seen = false
  for (let index = startLine - 1; index < lines.length; index += 1) {
    for (const character of lines[index]!) {
      if (character === '{') {
        depth += 1
        seen = true
      } else if (character === '}') {
        depth -= 1
      }
    }
    if (seen && depth <= 0) return index + 1
  }
  return startLine
}

function collectCalls(masked: string, skip: ReadonlySet<string>): RepositoryCall[] {
  const calls: RepositoryCall[] = []
  const pattern = /\b([A-Za-z_][\w]*)\s*\(/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(masked))) {
    const callee = match[1]!
    if (skip.has(callee)) continue
    const lineStart = masked.lastIndexOf('\n', match.index) + 1
    const prefix = masked.slice(lineStart, match.index)
    if (/(?:^|[\s{(])(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:const\s+)?(?:def|func|fn|class)\s+$/.test(prefix)) continue
    if (/(?:^|[\s{(])func\s+\([^)]*\)\s+$/.test(prefix)) continue
    const line = masked.slice(0, match.index).split('\n').length
    calls.push({ callee, line })
  }
  return calls
}

function indentWidth(line: string): number {
  let width = 0
  for (const character of line) {
    if (character === ' ') width += 1
    else if (character === '\t') width += 4
    else break
  }
  return width
}

function parsePythonBindings(clause: string): Array<{ imported: string; local: string }> {
  return clause.split(',').map((item) => item.trim()).filter(Boolean).flatMap((item) => {
    if (item === '*') return [{ imported: '*', local: '*' }]
    const renamed = /^([A-Za-z_][\w]*)\s+as\s+([A-Za-z_][\w]*)$/.exec(item)
    if (renamed) return [{ imported: renamed[1]!, local: renamed[2]! }]
    const name = /^[A-Za-z_][\w]*$/.exec(item)
    return name ? [{ imported: item, local: item }] : []
  })
}

/** Heuristic Python source-graph Adapter; no source text or literal values leave the parse. */
export class PythonRepositoryParser implements RepositoryLanguageParser {
  readonly parser_id = 'python-source-graph:v1'

  supports(path: string): boolean {
    return /\.py$/i.test(path)
  }

  parse(input: { path: string; content: string; content_digest: `sha256:${string}`; bytes: number }): RepositoryIntelligenceFile {
    const masked = maskPython(input.content)
    const symbols: RepositorySymbol[] = []
    const symbolIndents: number[] = []
    const imports: RepositoryImport[] = []
    const lines = masked.split('\n')
    let className: string | undefined
    let classIndent = -1
    let pendingImport: { kind: RepositoryImport['kind']; specifier: string; line: number; body: string } | undefined

    const flushImport = () => {
      if (!pendingImport) return
      const body = pendingImport.body.replace(/\s+/g, ' ').trim().replace(/^\(|\)$/g, '')
      imports.push({
        kind: pendingImport.kind,
        specifier: pendingImport.specifier,
        line: pendingImport.line,
        bindings: parsePythonBindings(body),
      })
      pendingImport = undefined
    }

    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]!
      const trimmed = line.trim()
      if (!trimmed) continue
      const indent = indentWidth(line)
      if (className !== undefined && indent <= classIndent && !trimmed.startsWith('def ') && !trimmed.startsWith('async def ')) {
        className = undefined
        classIndent = -1
      }

      if (pendingImport) {
        pendingImport.body += ` ${trimmed}`
        if (!pendingImport.body.includes('(') || pendingImport.body.split('(').length <= pendingImport.body.split(')').length) {
          flushImport()
        }
        continue
      }

      const fromImport = /^from\s+(\S+)\s+import\s+(.+)$/.exec(trimmed)
      if (fromImport) {
        const body = fromImport[2]!
        pendingImport = { kind: 'import', specifier: fromImport[1]!, line: index + 1, body }
        if (!body.includes('(') || body.includes(')')) flushImport()
        continue
      }
      const plainImport = /^import\s+(.+)$/.exec(trimmed)
      if (plainImport) {
        for (const item of plainImport[1]!.split(',').map((part) => part.trim()).filter(Boolean)) {
          const renamed = /^(\S+)\s+as\s+([A-Za-z_][\w]*)$/.exec(item)
          const specifier = renamed ? renamed[1]! : item
          const local = renamed ? renamed[2]! : specifier.split('.').pop()!
          imports.push({
            kind: 'import',
            specifier,
            line: index + 1,
            bindings: [{ imported: '*', local }],
          })
        }
        continue
      }

      const classMatch = /^class\s+([A-Za-z_][\w]*)/.exec(trimmed)
      if (classMatch) {
        className = classMatch[1]
        classIndent = indent
        addSymbol(symbols, input.path, className!, 'class', index + 1, index + 1, indent === 0)
        symbolIndents.push(indent)
        continue
      }
      const functionMatch = /^(?:async\s+)?def\s+([A-Za-z_][\w]*)\s*\(/.exec(trimmed)
      if (functionMatch) {
        const name = functionMatch[1]!
        if (className && indent > classIndent) {
          addSymbol(symbols, input.path, name, 'method', index + 1, index + 1, classIndent === 0, className)
        } else {
          className = undefined
          classIndent = -1
          addSymbol(symbols, input.path, name, 'function', index + 1, index + 1, indent === 0)
        }
        symbolIndents.push(indent)
      }
    }
    flushImport()
    for (const [index, symbol] of symbols.entries()) {
      const indent = symbolIndents[index]!
      let endLine = lines.length
      for (let lineIndex = symbol.start_line; lineIndex < lines.length; lineIndex += 1) {
        const text = lines[lineIndex]!
        if (!text.trim()) continue
        if (indentWidth(text) <= indent) {
          endLine = lineIndex
          break
        }
      }
      symbol.end_line = Math.max(endLine, symbol.start_line)
    }

    return graphFile({
      path: input.path,
      content_digest: input.content_digest,
      bytes: input.bytes,
      language: 'python',
      parser_id: this.parser_id,
      symbols,
      imports,
      calls: collectCalls(masked, PYTHON_CALL_SKIP),
    })
  }
}

function parseGoImportSpec(spec: string, line: number): RepositoryImport | undefined {
  const trimmed = spec.trim()
  if (!trimmed) return undefined
  const dotted = /^(\.|_)\s+"([^"]+)"$/.exec(trimmed)
  if (dotted) {
    return { kind: 'import', specifier: dotted[2]!, line, bindings: [{ imported: '*', local: dotted[1]! }] }
  }
  const aliased = /^([A-Za-z_][\w]*)\s+"([^"]+)"$/.exec(trimmed)
  if (aliased) {
    return { kind: 'import', specifier: aliased[2]!, line, bindings: [{ imported: '*', local: aliased[1]! }] }
  }
  const plain = /^"([^"]+)"$/.exec(trimmed)
  if (!plain) return undefined
  return { kind: 'import', specifier: plain[1]!, line, bindings: [] }
}

/** Heuristic Go source-graph Adapter; no source text or literal values leave the parse. */
export class GoRepositoryParser implements RepositoryLanguageParser {
  readonly parser_id = 'go-source-graph:v1'

  supports(path: string): boolean {
    return /\.go$/i.test(path)
  }

  parse(input: { path: string; content: string; content_digest: `sha256:${string}`; bytes: number }): RepositoryIntelligenceFile {
    const commentFree = maskQuotedAndComments(input.content, {
      lineComment: '//',
      blockComment: { start: '/*', end: '*/' },
      quotes: ['"', '`', "'"],
      keepStringContents: true,
    })
    const masked = maskQuotedAndComments(input.content, {
      lineComment: '//',
      blockComment: { start: '/*', end: '*/' },
      quotes: ['"', '`', "'"],
    })
    const symbols: RepositorySymbol[] = []
    const imports: RepositoryImport[] = []
    const lines = commentFree.split('\n')
    const maskedLines = masked.split('\n')
    let inImportBlock = false
    let importBlockLine = 1

    for (let index = 0; index < lines.length; index += 1) {
      const trimmed = lines[index]!.trim()
      if (!trimmed) continue
      if (inImportBlock) {
        if (trimmed === ')') {
          inImportBlock = false
          continue
        }
        const imported = parseGoImportSpec(trimmed.replace(/,$/, ''), importBlockLine)
        if (imported) imports.push(imported)
        continue
      }
      if (trimmed === 'import (') {
        inImportBlock = true
        importBlockLine = index + 1
        continue
      }
      const singleImport = /^import\s+(.+)$/.exec(trimmed)
      if (singleImport) {
        const imported = parseGoImportSpec(singleImport[1]!, index + 1)
        if (imported) imports.push(imported)
        continue
      }
      const method = /^func\s+\(([^)]+)\)\s+([A-Za-z_]\w*)\s*\(/.exec(trimmed)
      if (method) {
        const receiver = /\*?([A-Za-z_]\w*)\s*$/.exec(method[1]!.trim())
        addSymbol(symbols, input.path, method[2]!, 'method', index + 1, closeBraceLine(maskedLines, index + 1), /^[A-Z]/.test(method[2]!), receiver?.[1])
        continue
      }
      const fn = /^func\s+([A-Za-z_]\w*)\s*\(/.exec(trimmed)
      if (fn) {
        addSymbol(symbols, input.path, fn[1]!, 'function', index + 1, closeBraceLine(maskedLines, index + 1), /^[A-Z]/.test(fn[1]!))
        continue
      }
      const typeDecl = /^type\s+([A-Za-z_]\w*)\s+(struct|interface|[A-Za-z_]\w*)/.exec(trimmed)
      if (typeDecl) {
        const kind = typeDecl[2] === 'struct' ? 'class' : typeDecl[2] === 'interface' ? 'interface' : 'type'
        addSymbol(symbols, input.path, typeDecl[1]!, kind, index + 1, closeBraceLine(maskedLines, index + 1), /^[A-Z]/.test(typeDecl[1]!))
      }
    }

    return graphFile({
      path: input.path,
      content_digest: input.content_digest,
      bytes: input.bytes,
      language: 'go',
      parser_id: this.parser_id,
      symbols,
      imports,
      calls: collectCalls(masked, GO_CALL_SKIP),
    })
  }
}

function parseRustUse(statement: string, line: number): RepositoryImport[] {
  const trimmed = statement.replace(/;$/, '').trim()
  const grouped = /^([^{]+)::\{([^}]+)\}$/.exec(trimmed)
  if (grouped) {
    const specifier = grouped[1]!.trim()
    const bindings = grouped[2]!.split(',').map((item) => item.trim()).filter(Boolean).flatMap((item) => {
      const renamed = /^([A-Za-z_][\w]*)\s+as\s+([A-Za-z_][\w]*)$/.exec(item)
      if (renamed) return [{ imported: renamed[1]!, local: renamed[2]! }]
      if (/^[A-Za-z_][\w]*$/.test(item) || item === 'self' || item === '*') {
        return [{ imported: item, local: item === 'self' ? specifier.split('::').pop()! : item }]
      }
      return []
    })
    return [{ kind: 'import', specifier, line, bindings }]
  }
  const renamed = /^(.+)::([A-Za-z_][\w]*)\s+as\s+([A-Za-z_][\w]*)$/.exec(trimmed)
  if (renamed) {
    return [{
      kind: 'import',
      specifier: `${renamed[1]}::${renamed[2]}`,
      line,
      bindings: [{ imported: renamed[2]!, local: renamed[3]! }],
    }]
  }
  return [{ kind: 'import', specifier: trimmed, line, bindings: [] }]
}

/** Heuristic Rust source-graph Adapter; no source text or literal values leave the parse. */
export class RustRepositoryParser implements RepositoryLanguageParser {
  readonly parser_id = 'rust-source-graph:v1'

  supports(path: string): boolean {
    return /\.rs$/i.test(path)
  }

  parse(input: { path: string; content: string; content_digest: `sha256:${string}`; bytes: number }): RepositoryIntelligenceFile {
    const masked = maskQuotedAndComments(input.content, {
      lineComment: '//',
      blockComment: { start: '/*', end: '*/' },
      quotes: ['"'],
    })
    const symbols: RepositorySymbol[] = []
    const imports: RepositoryImport[] = []
    const lines = masked.split('\n')
    let implName: string | undefined
    let braceDepth = 0
    let implDepth = -1
    let pendingUse: { line: number; body: string } | undefined

    const visibility = (text: string) => /^pub(?:\([^)]+\))?\s+/.test(text)

    const flushUse = () => {
      if (!pendingUse) return
      imports.push(...parseRustUse(pendingUse.body.replace(/\s+/g, ' ').trim(), pendingUse.line))
      pendingUse = undefined
    }

    for (let index = 0; index < lines.length; index += 1) {
      const raw = lines[index]!
      const trimmed = raw.trim()
      const lineDepth = braceDepth
      for (const character of raw) {
        if (character === '{') braceDepth += 1
        else if (character === '}') braceDepth = Math.max(0, braceDepth - 1)
      }
      if (implName !== undefined && braceDepth <= implDepth) {
        implName = undefined
        implDepth = -1
      }
      if (!trimmed) continue

      if (pendingUse) {
        pendingUse.body += ` ${trimmed}`
        if (pendingUse.body.includes(';')) flushUse()
        continue
      }

      const useMatch = /^(?:pub(?:\([^)]+\))?\s+)?use\s+(.+)$/.exec(trimmed)
      if (useMatch) {
        pendingUse = { line: index + 1, body: useMatch[1]! }
        if (pendingUse.body.includes(';')) flushUse()
        continue
      }

      const implMatch = /^(?:pub(?:\([^)]+\))?\s+)?impl(?:\s*<[^>]+>)?\s+(?:([A-Za-z_][\w:]*)\s+for\s+)?([A-Za-z_][\w:]*)/.exec(trimmed)
      if (implMatch) {
        implName = implMatch[2]!.split('::').pop()
        implDepth = lineDepth
        continue
      }

      const fnMatch = /^(?:pub(?:\([^)]+\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:const\s+)?fn\s+([A-Za-z_]\w*)\s*[<(]/.exec(trimmed)
      if (fnMatch) {
        const name = fnMatch[1]!
        const endLine = closeBraceLine(lines, index + 1)
        if (implName) addSymbol(symbols, input.path, name, 'method', index + 1, endLine, visibility(trimmed), implName)
        else addSymbol(symbols, input.path, name, 'function', index + 1, endLine, visibility(trimmed))
        continue
      }
      const structMatch = /^(?:pub(?:\([^)]+\))?\s+)?struct\s+([A-Za-z_]\w*)/.exec(trimmed)
      if (structMatch) {
        addSymbol(symbols, input.path, structMatch[1]!, 'class', index + 1, closeBraceLine(lines, index + 1), visibility(trimmed))
        continue
      }
      const enumMatch = /^(?:pub(?:\([^)]+\))?\s+)?enum\s+([A-Za-z_]\w*)/.exec(trimmed)
      if (enumMatch) {
        addSymbol(symbols, input.path, enumMatch[1]!, 'enum', index + 1, closeBraceLine(lines, index + 1), visibility(trimmed))
        continue
      }
      const traitMatch = /^(?:pub(?:\([^)]+\))?\s+)?trait\s+([A-Za-z_]\w*)/.exec(trimmed)
      if (traitMatch) {
        addSymbol(symbols, input.path, traitMatch[1]!, 'interface', index + 1, closeBraceLine(lines, index + 1), visibility(trimmed))
        continue
      }
      const typeMatch = /^(?:pub(?:\([^)]+\))?\s+)?type\s+([A-Za-z_]\w*)/.exec(trimmed)
      if (typeMatch) addSymbol(symbols, input.path, typeMatch[1]!, 'type', index + 1, index + 1, visibility(trimmed))
    }
    flushUse()

    return graphFile({
      path: input.path,
      content_digest: input.content_digest,
      bytes: input.bytes,
      language: 'rust',
      parser_id: this.parser_id,
      symbols,
      imports,
      calls: collectCalls(masked, RUST_CALL_SKIP),
    })
  }
}

/** Default parser pack for Repository Intelligence composition. Callers still choose the snapshot; this only names the Adapters. */
export function defaultRepositoryLanguageParsers(): RepositoryLanguageParser[] {
  return [
    new TypeScriptRepositoryParser(),
    new PythonRepositoryParser(),
    new GoRepositoryParser(),
    new RustRepositoryParser(),
  ]
}
