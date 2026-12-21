import type TS from 'typescript'

import { loadTypeScript } from './lazy-typescript.ts'

const TS_IDENTIFIER = /^[A-Za-z_$][\w$]*$/

export function renameTsIdentifier(input: {
  source: string
  fileName?: string
  from: string
  to: string
}): { ok: boolean; source: string; replacements: number; error?: string } {
  const source = input.source
  const from = input.from
  const to = input.to

  if (from === to) {
    return { ok: false, source, replacements: 0, error: 'from and to are the same' }
  }
  if (!TS_IDENTIFIER.test(from) || !TS_IDENTIFIER.test(to)) {
    return { ok: false, source, replacements: 0, error: 'from and to must be valid TypeScript identifiers' }
  }

  const ts = loadTypeScript()
  const fileName = input.fileName ?? 'file.ts'
  const kind = /\.[jt]sx$/i.test(fileName) ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    kind,
  )

  const starts: number[] = []
  const visit = (node: TS.Node) => {
    if (ts.isIdentifier(node) && node.text === from) {
      starts.push(node.getStart(sourceFile))
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)

  starts.sort((a, b) => b - a)
  let next = source
  for (const start of starts) {
    next = `${next.slice(0, start)}${to}${next.slice(start + from.length)}`
  }

  return { ok: true, source: next, replacements: starts.length }
}
