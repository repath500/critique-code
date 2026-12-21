import { createHash } from 'node:crypto'
import type TS from 'typescript'

import { loadTypeScript } from './lazy-typescript.ts'

import {
  repositoryIntelligenceFileSchema,
  type RepositoryCall,
  type RepositoryImport,
  type RepositoryIntelligenceFile,
  type RepositorySymbol,
} from '@critique/protocol'

// Bound by TypeScriptRepositoryParser on first use; helpers below only run inside parse().
let ts = undefined as unknown as typeof TS

function bindTypeScript(): typeof TS {
  ts ??= loadTypeScript()
  return ts
}

export interface RepositoryLanguageParser {
  readonly parser_id: string
  supports(path: string): boolean
  parse(input: { path: string; content: string; content_digest: `sha256:${string}`; bytes: number }): RepositoryIntelligenceFile
}

export function symbolId(path: string, qualifiedName: string, startLine: number): string {
  return `sym_${createHash('sha256').update(`${path}\0${qualifiedName}\0${startLine}`).digest('hex').slice(0, 24)}`
}

function lineOf(source: TS.SourceFile, position: number): number {
  return source.getLineAndCharacterOfPosition(position).line + 1
}

function exported(node: TS.Node): boolean {
  return Boolean(ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((modifier) =>
    modifier.kind === ts.SyntaxKind.ExportKeyword || modifier.kind === ts.SyntaxKind.DefaultKeyword))
}

function declarationName(node: TS.NamedDeclaration): string | undefined {
  return node.name && ts.isIdentifier(node.name) ? node.name.text : undefined
}

function scriptKind(path: string): TS.ScriptKind {
  if (/\.tsx$/i.test(path)) return ts.ScriptKind.TSX
  if (/\.jsx$/i.test(path)) return ts.ScriptKind.JSX
  if (/\.[cm]?js$/i.test(path)) return ts.ScriptKind.JS
  return ts.ScriptKind.TS
}

function importBindings(clause: TS.ImportClause | undefined) {
  const bindings: Array<{ imported: string; local: string }> = []
  if (!clause) return bindings
  if (clause.name) bindings.push({ imported: 'default', local: clause.name.text })
  if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) {
    bindings.push({ imported: '*', local: clause.namedBindings.name.text })
  } else if (clause.namedBindings) {
    for (const element of clause.namedBindings.elements) {
      bindings.push({ imported: element.propertyName?.text ?? element.name.text, local: element.name.text })
    }
  }
  return bindings
}

export function isTestPath(path: string): boolean {
  return /(?:^|\/)(?:test|tests|__tests__|spec)(?:\/|$)|(?:\.test|\.spec|_test)\.[^.\/]+$|(?:^|\/)test_[^\/]+\.py$/i.test(path)
}

export function dedupe<T>(values: T[], key: (value: T) => string): T[] {
  const seen = new Set<string>()
  return values.filter((value) => {
    const identity = key(value)
    if (seen.has(identity)) return false
    seen.add(identity)
    return true
  })
}

/** TypeScript-compiler AST Adapter; no source text or literal values cross its Interface. */
export class TypeScriptRepositoryParser implements RepositoryLanguageParser {
  get parser_id(): string {
    return `typescript-ast@${bindTypeScript().version}:v1`
  }

  supports(path: string): boolean {
    return /\.[cm]?[jt]sx?$/i.test(path)
  }

  parse(input: { path: string; content: string; content_digest: `sha256:${string}`; bytes: number }): RepositoryIntelligenceFile {
    bindTypeScript()
    const source = ts.createSourceFile(input.path, input.content, ts.ScriptTarget.Latest, true, scriptKind(input.path))
    const symbols: RepositorySymbol[] = []
    const imports: RepositoryImport[] = []
    const calls: RepositoryCall[] = []

    const addSymbol = (node: TS.NamedDeclaration, kind: RepositorySymbol['kind'], parentName?: string) => {
      const name = declarationName(node)
      if (!name) return
      const qualifiedName = parentName ? `${parentName}.${name}` : name
      const startLine = lineOf(source, node.getStart(source))
      symbols.push({
        symbol_id: symbolId(input.path, qualifiedName, startLine),
        name,
        qualified_name: qualifiedName,
        kind,
        exported: parentName ? exported(node.parent) : exported(node),
        start_line: startLine,
        end_line: lineOf(source, node.getEnd()),
      })
    }

    const visit = (node: TS.Node, className?: string) => {
      if (ts.isFunctionDeclaration(node)) addSymbol(node, 'function')
      else if (ts.isClassDeclaration(node)) {
        addSymbol(node, 'class')
        className = declarationName(node)
      } else if (ts.isInterfaceDeclaration(node)) addSymbol(node, 'interface')
      else if (ts.isTypeAliasDeclaration(node)) addSymbol(node, 'type')
      else if (ts.isEnumDeclaration(node)) addSymbol(node, 'enum')
      else if (ts.isMethodDeclaration(node) && className) addSymbol(node, 'method', className)
      else if (ts.isVariableStatement(node)) {
        for (const declaration of node.declarationList.declarations) {
          addSymbol(declaration, 'variable')
        }
      }

      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        imports.push({
          kind: 'import', specifier: node.moduleSpecifier.text,
          line: lineOf(source, node.getStart(source)), bindings: importBindings(node.importClause),
        })
      } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        const bindings = node.exportClause && ts.isNamedExports(node.exportClause)
          ? node.exportClause.elements.map((element) => ({ imported: element.propertyName?.text ?? element.name.text, local: element.name.text }))
          : []
        imports.push({ kind: 'reexport', specifier: node.moduleSpecifier.text, line: lineOf(source, node.getStart(source)), bindings })
      } else if (ts.isCallExpression(node)) {
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
          imports.push({ kind: 'dynamic', specifier: node.arguments[0].text, line: lineOf(source, node.getStart(source)), bindings: [] })
        } else {
          const callee = ts.isIdentifier(node.expression)
            ? node.expression.text
            : ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : undefined
          if (callee) calls.push({ callee, line: lineOf(source, node.expression.getStart(source)) })
        }
      }
      ts.forEachChild(node, (child) => visit(child, className))
    }
    visit(source)

    return repositoryIntelligenceFileSchema.parse({
      path: input.path,
      content_digest: input.content_digest,
      bytes: input.bytes,
      language: /tsx?$/i.test(input.path) ? 'typescript' : 'javascript',
      parser_id: this.parser_id,
      symbols: dedupe(symbols, (symbol) => symbol.symbol_id),
      imports: dedupe(imports, (item) => `${item.kind}\0${item.specifier}\0${item.line}`),
      calls: dedupe(calls, (call) => `${call.callee}\0${call.line}`),
      is_test: isTestPath(input.path),
    })
  }
}
