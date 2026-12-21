import assert from 'node:assert/strict'
import test from 'node:test'

import {
  applyStructuredPreview,
  createPiStructuredExpressionProjectedTool,
  previewTypeScriptExpressionReplacement,
  previewTypeScriptInsertMember,
  previewTypeScriptRename,
} from './structured-edit.ts'

const digest = (content: string) => `sha256:${createHash(content)}` as const
function createHash(content: string): string {
  // The preview functions validate the digest shape only at their boundary;
  // use a deterministic fixture digest without pulling hashing into tests.
  return content.length.toString(16).padStart(64, '0').slice(-64)
}

test('TypeScript rename previews every token replacement and preserves syntax', async () => {
  const file = { path: 'src/value.ts', content: 'export const oldValue = 1\nconsole.log(oldValue)\n', digest: digest('source') }
  const preview = previewTypeScriptRename({ files: [file], old_name: 'oldValue', new_name: 'newValue' })
  assert.equal(preview.operation, 'rename_symbol')
  assert.equal(preview.occurrences, 2)
  assert.equal(preview.files[0]?.content.includes('newValue'), true)
  assert.equal(preview.syntax_valid, true)
  const written: string[] = []
  const applied = await applyStructuredPreview({ preview, write: async (next) => { written.push(next.path) } })
  assert.deepEqual(applied.applied_paths, ['src/value.ts'])
  assert.deepEqual(written, ['src/value.ts'])
})

test('ambiguous declarations and stale digests fail closed', () => {
  const ambiguous = { path: 'src/value.ts', content: 'const oldValue = 1\nconst oldValue = 2\n', digest: digest('ambiguous') }
  assert.throws(() => previewTypeScriptRename({ files: [ambiguous], old_name: 'oldValue', new_name: 'newValue' }), /ambiguous/i)
  const file = { path: 'src/value.ts', content: 'const oldValue = 1\n', digest: digest('source') }
  assert.throws(() => previewTypeScriptRename({ files: [file], old_name: 'oldValue', new_name: 'newValue', expected_digests: { 'src/value.ts': digest('different') } }), /digest precondition/i)
})

test('expression replacement requires one occurrence and a parseable result', () => {
  const file = { path: 'src/value.ts', content: 'const value = 1\n', digest: digest('source') }
  const preview = previewTypeScriptExpressionReplacement({ file, expression: '1', replacement: '2' })
  assert.equal(preview.occurrences, 1)
  assert.match(preview.files[0]?.content ?? '', /const value = 2/)
  assert.throws(() => previewTypeScriptExpressionReplacement({ file: { ...file, content: '1 + 1\n' }, expression: '1', replacement: '2' }), /one unique occurrence/i)
})

test('member insertion resolves one class container and preserves syntax', () => {
  const content = 'export class Store {\n  value = 1\n}\n'
  const file = { path: 'src/store.ts', content, digest: digest(content) }
  const preview = previewTypeScriptInsertMember({
    file,
    container_name: 'Store',
    member: 'getValue() { return this.value }',
  })
  assert.equal(preview.operation, 'insert_member')
  assert.equal(preview.occurrences, 1)
  assert.match(preview.files[0]?.content ?? '', /getValue\(\)/)
  assert.equal(preview.syntax_valid, true)
})

test('member insertion rejects ambiguous containers', () => {
  const content = 'class Store {}\nclass Store {}\n'
  const file = { path: 'store.ts', content, digest: digest(content) }
  assert.throws(() => previewTypeScriptInsertMember({ file, container_name: 'Store', member: 'value = 1' }), /ambiguous/i)
})

test('expression projection requires an exact digest and supports preview/apply', async () => {
  const content = 'const value = 1\n'
  const file = { path: 'src/value.ts', content, digest: digest(content) }
  let applied = false
  const tool = createPiStructuredExpressionProjectedTool({
    loadFile: async () => file,
    getWorkspaceDigest: () => digest('workspace'),
    onApply: async (preview) => {
      applied = true
      assert.equal(preview.occurrences, 1)
    },
  })
  const preview = await tool.execute({ path: file.path, expression: '1', replacement: '2', preview_only: true }) as { preview: { occurrences: number } }
  assert.equal(preview.preview.occurrences, 1)
  assert.equal(applied, false)
  await assert.rejects(tool.execute({ path: file.path, expression: '1', replacement: '2', expected_digest: digest('stale') }), /digest precondition/i)
  await tool.execute({ path: file.path, expression: '1', replacement: '2' })
  assert.equal(applied, true)
})

test('multi-file structured application rolls back earlier files on a later conflict', async () => {
  const first = { path: 'src/first.ts', content: 'const oldName = 1\n', digest: digest('first') }
  const second = { path: 'src/second.ts', content: 'const oldName = 2\n', digest: digest('second') }
  const preview = previewTypeScriptRename({ files: [first, second], old_name: 'oldName', new_name: 'newName' })
  const applied: string[] = []
  const rolledBack: string[] = []
  await assert.rejects(applyStructuredPreview({
    preview,
    write: async (file) => {
      applied.push(file.path)
      if (file.path === 'src/second.ts') throw new Error('stale second file')
    },
    rollback: async (file) => { rolledBack.push(file.path) },
  }), /stale second file/)
  assert.deepEqual(applied, ['src/first.ts', 'src/second.ts'])
  assert.deepEqual(rolledBack, ['src/first.ts'])
})

test('expression replacement ignores comments and string text', () => {
  const file = { path: 'src/value.ts', content: '// value\nconst text = "value"\nconst value = 1\n', digest: digest('value') }
  const preview = previewTypeScriptExpressionReplacement({ file, expression: 'value', replacement: 'changed' })
  assert.equal(preview.occurrences, 1)
  assert.match(preview.files[0]?.content ?? '', /const changed = 1/)
})
