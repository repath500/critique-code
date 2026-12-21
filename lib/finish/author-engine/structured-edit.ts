import type TS from 'typescript'
import { createHash } from 'node:crypto'

import { loadTypeScript } from '../lazy-typescript.ts'
import type { PiProjectedTool } from '../pi-check-tool.ts'

export type StructuredEditFile = {
  path: string
  content: string
  digest: `sha256:${string}`
}

export type StructuredEditPreview = {
  edit_id: `sed_${string}`
  operation: 'rename_symbol' | 'replace_expression' | 'insert_member'
  changed_paths: string[]
  occurrences: number
  files: StructuredEditFile[]
  /** Original file bytes retained for transaction-level rollback when a
   * multi-file edit encounters a later CAS conflict. */
  before_files?: StructuredEditFile[]
  precondition_digests: Record<string, `sha256:${string}`>
  syntax_valid: boolean
  limitations: string[]
}

function digest(content: string): `sha256:${string}` { return `sha256:${createHash('sha256').update(content).digest('hex')}` }
function parse(path: string, content: string): TS.SourceFile {
  const ts = loadTypeScript()
  const lower = path.toLowerCase()
  const kind = lower.endsWith('.tsx') ? ts.ScriptKind.TSX : lower.endsWith('.jsx') ? ts.ScriptKind.JSX : ts.ScriptKind.TS
  return ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true, kind)
}
function tokenReplacements(path: string, content: string, oldName: string, newName: string): { content: string; count: number; valid: boolean } {
  const ts = loadTypeScript()
  const source = parse(path, content)
  const spans: Array<{ start: number; end: number }> = []
  const visit = (node: TS.Node) => {
    if (ts.isIdentifier(node) && node.text === oldName) spans.push({ start: node.getStart(source), end: node.getEnd() })
    ts.forEachChild(node, visit)
  }
  visit(source)
  let next = content
  for (const span of spans.sort((left, right) => right.start - left.start)) next = `${next.slice(0, span.start)}${newName}${next.slice(span.end)}`
  const reparsed = parse(path, next)
  const diagnostics = [...((reparsed as TS.SourceFile & { parseDiagnostics?: readonly TS.Diagnostic[] }).parseDiagnostics ?? [])]
  return { content: next, count: spans.length, valid: diagnostics.length === 0 }
}

function declarationCount(path: string, content: string, oldName: string): number {
  const ts = loadTypeScript()
  const source = parse(path, content)
  let count = 0
  const visit = (node: TS.Node) => {
    if (ts.isIdentifier(node) && node.text === oldName) {
      const parent = node.parent
      if (ts.isVariableDeclaration(parent) || ts.isParameter(parent)
        || ts.isFunctionDeclaration(parent) || ts.isClassDeclaration(parent)
        || ts.isMethodDeclaration(parent) || ts.isPropertyDeclaration(parent)
        || ts.isInterfaceDeclaration(parent) || ts.isTypeAliasDeclaration(parent)
        || ts.isEnumDeclaration(parent) || ts.isImportClause(parent)
        || ts.isImportSpecifier(parent) || ts.isNamespaceImport(parent)) count += 1
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return count
}

export function previewTypeScriptRename(input: {
  files: readonly StructuredEditFile[]
  old_name: string
  new_name: string
  expected_digests?: Readonly<Record<string, `sha256:${string}`>>
}): StructuredEditPreview {
  if (!/^[A-Za-z_$][\w$]*$/.test(input.old_name) || !/^[A-Za-z_$][\w$]*$/.test(input.new_name)) throw new Error('Structured symbol names must be valid identifiers.')
  if (input.old_name === input.new_name) {
    return { edit_id: `sed_${createHash('sha256').update('noop').digest('hex').slice(0, 24)}`, operation: 'rename_symbol', changed_paths: [], occurrences: 0, files: [], before_files: [], precondition_digests: {}, syntax_valid: true, limitations: ['Rename is a no-op.'] }
  }
  const output: StructuredEditFile[] = []
  let occurrences = 0
  const limitations: string[] = []
  const preconditionDigests: Record<string, `sha256:${string}`> = {}
  const beforeFiles: StructuredEditFile[] = []
  for (const file of input.files) {
    if (!/\.(?:[cm]?tsx?|jsx?)$/i.test(file.path)) { limitations.push(`Unsupported language for ${file.path}; use CAS fallback.`); continue }
    const expected = input.expected_digests?.[file.path]
    if (expected && expected !== file.digest) throw new Error(`Structured edit digest precondition failed for ${file.path}.`)
    preconditionDigests[file.path] = file.digest
    const declarations = declarationCount(file.path, file.content, input.old_name)
    if (declarations > 1) throw new Error(`Structured rename is ambiguous in ${file.path}; resolve a symbol identity before editing.`)
    const result = tokenReplacements(file.path, file.content, input.old_name, input.new_name)
    if (!result.valid) throw new Error(`Structured rename would produce a syntax error in ${file.path}.`)
    if (result.count > 0) {
      occurrences += result.count
      output.push({ path: file.path, content: result.content, digest: digest(result.content) })
      beforeFiles.push(structuredClone(file))
    }
  }
  if (occurrences === 0) limitations.push(`No resolved ${input.old_name} identifier was found in the supplied files.`)
  const edit_id = `sed_${createHash('sha256').update(JSON.stringify({ old: input.old_name, new: input.new_name, files: output.map((file) => [file.path, file.digest]) })).digest('hex').slice(0, 24)}` as `sed_${string}`
  return { edit_id, operation: 'rename_symbol', changed_paths: output.map((file) => file.path).sort(), occurrences, files: output, before_files: beforeFiles, precondition_digests: preconditionDigests, syntax_valid: true, limitations }
}

export function previewTypeScriptExpressionReplacement(input: {
  file: StructuredEditFile
  expression: string
  replacement: string
}): StructuredEditPreview {
  const ts = loadTypeScript()
  const source = parse(input.file.path, input.file.content)
  const matches: Array<{ start: number; end: number }> = []
  const visit = (node: TS.Node) => {
    if (input.file.content.slice(node.getStart(source), node.getEnd()) === input.expression) {
      matches.push({ start: node.getStart(source), end: node.getEnd() })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  if (matches.length === 0) return {
    edit_id: `sed_${createHash('sha256').update('missing').digest('hex').slice(0, 24)}`,
    operation: 'replace_expression', changed_paths: [], occurrences: 0, files: [], precondition_digests: {}, syntax_valid: true,
    before_files: [], limitations: ['Expression was not found as a parsed TypeScript/JavaScript node.'],
  }
  if (matches.length !== 1) throw new Error('Structured expression replacement requires one unique occurrence in the parsed source.')
  const match = matches[0]!
  const content = `${input.file.content.slice(0, match.start)}${input.replacement}${input.file.content.slice(match.end)}`
  const reparsed = parse(input.file.path, content)
  if (((reparsed as TS.SourceFile & { parseDiagnostics?: readonly TS.Diagnostic[] }).parseDiagnostics ?? []).length > 0) throw new Error(`Expression replacement would produce a syntax error in ${input.file.path}.`)
  return {
    edit_id: `sed_${createHash('sha256').update(JSON.stringify([input.file.path, input.expression, input.replacement])).digest('hex').slice(0, 24)}`,
    operation: 'replace_expression', changed_paths: [input.file.path], occurrences: 1,
    files: [{ path: input.file.path, content, digest: digest(content) }], before_files: [structuredClone(input.file)], precondition_digests: { [input.file.path]: input.file.digest }, syntax_valid: true, limitations: [],
  }
}

function findContainer(source: TS.SourceFile, containerName: string): TS.Node[] {
  const ts = loadTypeScript()
  const matches: TS.Node[] = []
  const visit = (node: TS.Node) => {
    if ((ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node))
      && node.name?.text === containerName) matches.push(node)
    if (ts.isVariableDeclaration(node)
      && ts.isIdentifier(node.name)
      && node.name.text === containerName
      && node.initializer
      && ts.isObjectLiteralExpression(node.initializer)) matches.push(node.initializer)
    ts.forEachChild(node, visit)
  }
  visit(source)
  return matches
}

/**
 * Preview insertion of one member into one resolved TypeScript class,
 * interface, or object literal.  This intentionally accepts a container
 * identity (name + unique match in the supplied file), never a blind text
 * replacement.  Ambiguous names fail closed and callers can fall back to a
 * CAS hunk when a language-service symbol identity is needed.
 */
export function previewTypeScriptInsertMember(input: {
  file: StructuredEditFile
  container_name: string
  member: string
  expected_digest?: `sha256:${string}`
}): StructuredEditPreview {
  if (!/^[A-Za-z_$][\w$]*$/.test(input.container_name)) throw new Error('Structured container names must be valid identifiers.')
  if (!input.member.trim()) throw new Error('Structured member insertion requires non-empty member text.')
  if (input.expected_digest && input.expected_digest !== input.file.digest) throw new Error(`Structured edit digest precondition failed for ${input.file.path}.`)
  if (!/\.(?:[cm]?tsx?|jsx?)$/i.test(input.file.path)) {
    return {
      edit_id: `sed_${createHash('sha256').update('unsupported').digest('hex').slice(0, 24)}`,
      operation: 'insert_member', changed_paths: [], occurrences: 0, files: [], precondition_digests: {}, syntax_valid: true,
      limitations: [`Unsupported language for ${input.file.path}; use CAS fallback.`],
    }
  }
  const ts = loadTypeScript()
  const source = parse(input.file.path, input.file.content)
  const containers = findContainer(source, input.container_name)
  if (containers.length === 0) {
    return {
      edit_id: `sed_${createHash('sha256').update(JSON.stringify([input.file.path, input.container_name, 'missing'])).digest('hex').slice(0, 24)}`,
      operation: 'insert_member', changed_paths: [], occurrences: 0, files: [], precondition_digests: {}, syntax_valid: true,
      limitations: [`No unique ${input.container_name} class, interface, or object literal was found in ${input.file.path}.`],
    }
  }
  if (containers.length !== 1) throw new Error(`Structured member insertion is ambiguous for ${input.container_name} in ${input.file.path}.`)
  const container = containers[0]!
  const close = input.file.content.lastIndexOf('}', container.end)
  if (close < container.getStart(source)) throw new Error(`Could not locate the closing brace for ${input.container_name}.`)
  const lineStart = input.file.content.lastIndexOf('\n', close - 1) + 1
  const closingIndent = input.file.content.slice(lineStart, close).match(/^\s*/)?.[0] ?? ''
  const memberIndent = `${closingIndent}  `
  const memberLines = input.member.trim().split(/\r?\n/).map((line) => `${memberIndent}${line.trimStart()}`)
  const insertion = `\n${memberLines.join('\n')}\n${closingIndent}`
  const content = `${input.file.content.slice(0, close)}${insertion}${input.file.content.slice(close)}`
  const reparsed = parse(input.file.path, content)
  const diagnostics = [...((reparsed as TS.SourceFile & { parseDiagnostics?: readonly TS.Diagnostic[] }).parseDiagnostics ?? [])]
  if (diagnostics.length > 0) throw new Error(`Structured member insertion would produce a syntax error in ${input.file.path}.`)
  return {
    edit_id: `sed_${createHash('sha256').update(JSON.stringify([input.file.path, input.container_name, input.member, digest(content)])).digest('hex').slice(0, 24)}`,
    operation: 'insert_member', changed_paths: [input.file.path], occurrences: 1,
    files: [{ path: input.file.path, content, digest: digest(content) }],
    before_files: [structuredClone(input.file)],
    precondition_digests: { [input.file.path]: input.file.digest }, syntax_valid: true, limitations: [],
  }
}

export async function applyStructuredPreview(input: {
  preview: StructuredEditPreview
  write: (file: StructuredEditFile) => Promise<void>
  rollback?: (file: StructuredEditFile) => Promise<void>
}): Promise<{ applied_paths: string[]; patch_digest: `sha256:${string}` }> {
  if (!input.preview.syntax_valid) throw new Error('Cannot apply a syntax-invalid structured edit preview.')
  const applied: StructuredEditFile[] = []
  try {
    for (const file of input.preview.files) {
      await input.write(file)
      applied.push(file)
    }
  } catch (error) {
    if (input.rollback) {
      for (const file of [...applied].reverse()) {
        const before = input.preview.before_files?.find((candidate) => candidate.path === file.path)
        if (before) await input.rollback({ ...before, digest: file.digest })
      }
    }
    throw error
  }
  return {
    applied_paths: [...input.preview.changed_paths],
    patch_digest: digest(JSON.stringify(input.preview.files.map((file) => [file.path, file.digest]))),
  }
}

export function createPiStructuredRenameProjectedTool(input: {
  loadFiles: (paths: readonly string[]) => Promise<StructuredEditFile[]>
  getWorkspaceDigest: () => `sha256:${string}` | undefined
  onApply: (preview: StructuredEditPreview) => Promise<void>
}): PiProjectedTool {
  return {
    name: 'critique_rename_symbol',
    label: 'Preview and apply TypeScript rename',
    description: 'Rename a resolved TypeScript/JavaScript identifier across supplied files. Preview is mandatory; every file digest and syntax parse is controller checked.',
    effect: 'write',
    input_schema: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' }, maxItems: 200 },
        old_name: { type: 'string', minLength: 1, maxLength: 512 },
        new_name: { type: 'string', minLength: 1, maxLength: 512 },
        preview_only: { type: 'boolean' },
      },
      required: ['paths', 'old_name', 'new_name'],
      additionalProperties: false,
    },
    async execute(raw: unknown) {
      if (!input.getWorkspaceDigest()) throw new Error('Structured edit requires a captured workspace state.')
      if (!raw || typeof raw !== 'object') throw new Error('Structured rename input must be an object.')
      const value = raw as { paths?: unknown; old_name?: unknown; new_name?: unknown; preview_only?: unknown }
      const paths = Array.isArray(value.paths) ? value.paths.filter((path): path is string => typeof path === 'string') : []
      if (paths.length === 0 || typeof value.old_name !== 'string' || typeof value.new_name !== 'string') throw new Error('Structured rename requires paths, old_name, and new_name.')
      const files = await input.loadFiles(paths)
      const preview = previewTypeScriptRename({ files, old_name: value.old_name, new_name: value.new_name })
      if (value.preview_only === true || preview.occurrences === 0) return { preview }
      await input.onApply(preview)
      return { preview, applied: true }
    },
  }
}

export function createPiStructuredInsertMemberProjectedTool(input: {
  loadFile: (path: string) => Promise<StructuredEditFile>
  getWorkspaceDigest: () => `sha256:${string}` | undefined
  onApply: (preview: StructuredEditPreview) => Promise<void>
}): PiProjectedTool {
  return {
    name: 'critique_insert_member',
    label: 'Preview and insert a TypeScript member',
    description: 'Insert one resolved member into a unique TypeScript class, interface, or object literal. Preview is mandatory; file digest and syntax guards remain controller-owned.',
    effect: 'write',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 1_024 },
        container_name: { type: 'string', minLength: 1, maxLength: 512 },
        member: { type: 'string', minLength: 1, maxLength: 16_384 },
        preview_only: { type: 'boolean' },
      },
      required: ['path', 'container_name', 'member'],
      additionalProperties: false,
    },
    async execute(raw: unknown) {
      if (!input.getWorkspaceDigest()) throw new Error('Structured edit requires a captured workspace state.')
      if (!raw || typeof raw !== 'object') throw new Error('Structured member input must be an object.')
      const value = raw as { path?: unknown; container_name?: unknown; member?: unknown; preview_only?: unknown }
      if (typeof value.path !== 'string' || typeof value.container_name !== 'string' || typeof value.member !== 'string') {
        throw new Error('Structured member insertion requires path, container_name, and member.')
      }
      const file = await input.loadFile(value.path)
      const preview = previewTypeScriptInsertMember({
        file,
        container_name: value.container_name,
        member: value.member,
      })
      if (value.preview_only === true || preview.occurrences === 0) return { preview }
      await input.onApply(preview)
      return { preview, applied: true }
    },
  }
}

export function createPiStructuredExpressionProjectedTool(input: {
  loadFile: (path: string) => Promise<StructuredEditFile>
  getWorkspaceDigest: () => `sha256:${string}` | undefined
  onApply: (preview: StructuredEditPreview) => Promise<void>
}): PiProjectedTool {
  return {
    name: 'critique_replace_expression',
    label: 'Preview and replace a TypeScript expression',
    description: 'Replace one unique source expression in a TypeScript/JavaScript file. The controller checks the current file digest and parses the projected result before applying it.',
    effect: 'write',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 1_024 },
        expression: { type: 'string', minLength: 1, maxLength: 16_384 },
        replacement: { type: 'string', minLength: 1, maxLength: 16_384 },
        expected_digest: { type: 'string', pattern: '^sha256:[a-f0-9]{64}$' },
        preview_only: { type: 'boolean' },
      },
      required: ['path', 'expression', 'replacement'],
      additionalProperties: false,
    },
    async execute(raw: unknown) {
      if (!input.getWorkspaceDigest()) throw new Error('Structured edit requires a captured workspace state.')
      if (!raw || typeof raw !== 'object') throw new Error('Structured expression input must be an object.')
      const value = raw as { path?: unknown; expression?: unknown; replacement?: unknown; expected_digest?: unknown; preview_only?: unknown }
      if (typeof value.path !== 'string' || typeof value.expression !== 'string' || typeof value.replacement !== 'string') {
        throw new Error('Structured expression replacement requires path, expression, and replacement.')
      }
      const file = await input.loadFile(value.path)
      if (value.expected_digest !== undefined && value.expected_digest !== file.digest) {
        throw new Error(`Structured edit digest precondition failed for ${file.path}.`)
      }
      const preview = previewTypeScriptExpressionReplacement({
        file,
        expression: value.expression,
        replacement: value.replacement,
      })
      if (value.preview_only === true || preview.occurrences === 0) return { preview }
      await input.onApply(preview)
      return { preview, applied: true }
    },
  }
}
