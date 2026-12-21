import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  findFreePort,
  globWorkspace,
  grepWorkspaceIntel,
  matchGlob,
  parseDotenvKeys,
  parseStructuredConfig,
  stripReadableHtml,
  unifiedDiff,
} from './critique-code-workspace-intel.ts'

test('matchGlob supports *, **, ?, and **/', () => {
  assert.equal(matchGlob('src/foo.ts', '**/*.ts'), true)
  assert.equal(matchGlob('foo.ts', '**/*.ts'), true)
  assert.equal(matchGlob('src/foo.ts', '*.ts'), false)
  assert.equal(matchGlob('foo.ts', '*.ts'), true)
  assert.equal(matchGlob('a/x/b', 'a/**/b'), true)
  assert.equal(matchGlob('a/b', 'a/**/b'), true)
  assert.equal(matchGlob('abc', 'a?c'), true)
  assert.equal(matchGlob('abbc', 'a?c'), false)
  assert.equal(matchGlob('pkg/index.js', '**/index.js'), true)
})

test('grepWorkspaceIntel finds a line in a temp file', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'critique-code-intel-'))
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  mkdirSync(join(root, 'src'))
  writeFileSync(join(root, 'src', 'note.txt'), 'alpha\nunique-intel-token-42\nomega\n')
  const hits = await grepWorkspaceIntel(root, 'unique-intel-token-42')
  assert.equal(hits.length, 1)
  assert.equal(hits[0]?.path, 'src/note.txt')
  assert.equal(hits[0]?.line, 2)
  assert.match(hits[0]?.text ?? '', /unique-intel-token-42/)
  const globbed = await globWorkspace(root, '**/*.txt')
  assert.ok(globbed.includes('src/note.txt'))
})

test('unifiedDiff shows +hello for an inserted line', () => {
  const diff = unifiedDiff('world\n', 'hello\nworld\n', 'readme.txt')
  assert.match(diff, /^\+hello$/m)
  assert.equal(unifiedDiff('same\n', 'same\n', 'readme.txt'), '')
})

test('large diffs stay bounded and retain all replacement lines', () => {
  const before = Array.from({ length: 10_000 }, (_, n) => `before ${n}`).join('\n')
  const after = Array.from({ length: 10_000 }, (_, n) => `after ${n}`).join('\n')
  const patch = unifiedDiff(before, after, 'large.txt')
  assert.equal(patch.split('\n').filter((line) => line.startsWith('-before ')).length, 10_000)
  assert.equal(patch.split('\n').filter((line) => line.startsWith('+after ')).length, 10_000)
})

test('stripReadableHtml drops script contents', () => {
  const text = stripReadableHtml('<p>hi</p><script>alert(1)</script><b>there</b>')
  assert.match(text, /hi/)
  assert.match(text, /there/)
  assert.doesNotMatch(text, /alert/)
  assert.doesNotMatch(text, /<script/i)
})

test('parseDotenvKeys returns names and never values', () => {
  const keys = parseDotenvKeys('SECRET=super-secret-value\nexport TOKEN="abc=def"\n# IGNORE=nope\n')
  assert.deepEqual(keys, ['SECRET', 'TOKEN'])
  assert.equal(keys.join(' '), 'SECRET TOKEN')
  assert.ok(!keys.some((key) => key.includes('super-secret') || key.includes('abc')))
})

test('parseStructuredConfig parses JSON', () => {
  const parsed = parseStructuredConfig('{"ok":true,"n":3}', 'json')
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.value, { ok: true, n: 3 })
})

test('findFreePort returns a number', async () => {
  const port = await findFreePort()
  assert.equal(typeof port, 'number')
  assert.ok(Number.isInteger(port))
  assert.ok(port >= 3100 && port <= 3180)
})

test('grepWorkspaceIntel scopes by path and glob and skips heavy build dirs', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'critique-code-intel-scope-'))
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  mkdirSync(join(root, 'src'))
  mkdirSync(join(root, 'other'))
  mkdirSync(join(root, 'build'))
  mkdirSync(join(root, '.next'))
  writeFileSync(join(root, 'src', 'a.ts'), 'needle-token-7\n')
  writeFileSync(join(root, 'src', 'b.md'), 'needle-token-7\n')
  writeFileSync(join(root, 'other', 'c.ts'), 'needle-token-7\n')
  writeFileSync(join(root, 'build', 'out.ts'), 'needle-token-7\n')
  writeFileSync(join(root, '.next', 'cache.ts'), 'needle-token-7\n')

  const scoped = await grepWorkspaceIntel(root, 'needle-token-7', 80, { path: 'src' })
  assert.deepEqual(scoped.map((hit) => hit.path).sort(), ['src/a.ts', 'src/b.md'])

  const filtered = await grepWorkspaceIntel(root, 'needle-token-7', 80, { path: 'src', glob: '*.ts' })
  assert.deepEqual(filtered.map((hit) => hit.path), ['src/a.ts'])

  const all = await globWorkspace(root, '**/*')
  assert.equal(all.some((path) => path.startsWith('build/')), false)
  assert.equal(all.some((path) => path.startsWith('.next/')), false)
  assert.ok(all.includes('src/a.ts'))
})
