import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { CritiqueCodeWorkspaceMemory } from './critique-code-workspace-memory.ts'
import { createPiReadOnlySearchProjectedTool, createPiWorkspaceProjectedTool, PiReadOnlySearchProjection, PiWorkspaceToolProjection } from './critique-code-workspace-tool.ts'
import { patternSecretEgress } from './critique-code-kernel.ts'

async function workspace() {
  const root = await mkdtemp(join(tmpdir(), 'critique-workspace-tool-'))
  await mkdir(join(root, 'src'), { recursive: true })
  await writeFile(join(root, 'src', 'hello.ts'), 'export const foo = 1\nconsole.log(foo)\nconst hidden = "foo"\n')
  await writeFile(join(root, '.env'), 'SECRET=super-secret\nPUBLIC_URL=https://example.com\n')
  await writeFile(join(root, 'pkg.json'), '{"name":"demo"}\n')
  const memory = new CritiqueCodeWorkspaceMemory(join(root, 'memory.json'))
  await memory.load()
  return { root, memory }
}

test('critique_workspace glob grep parse env_keys and rename_ts stay in-repo', async () => {
  const { root, memory } = await workspace()
  const tool = createPiWorkspaceProjectedTool(new PiWorkspaceToolProjection({ workspace_root: root, memory }))
  const glob = await tool.execute({ action: 'glob', pattern: '**/*.ts' }) as { paths: string[] }
  assert.ok(glob.paths.some((path) => path.endsWith('hello.ts')))
  const grep = await tool.execute({ action: 'grep', query: 'export const foo' }) as { hits: Array<{ path: string }> }
  assert.ok(grep.hits.length >= 1)
  const parsed = await tool.execute({ action: 'parse_config', path: 'pkg.json', kind: 'json' }) as { ok: boolean; value: { name: string } }
  assert.equal(parsed.ok, true)
  assert.equal(parsed.value.name, 'demo')
  const env = await tool.execute({ action: 'env_keys', path: '.env' }) as { keys: string[] }
  assert.deepEqual(env.keys.toSorted(), ['PUBLIC_URL', 'SECRET'])
  assert.equal(JSON.stringify(env).includes('super-secret'), false)
  const renamed = await tool.execute({
    action: 'rename_ts',
    path: 'src/hello.ts',
    from: 'foo',
    to: 'bar',
  }) as { ok: boolean; source: string; replacements: number }
  assert.equal(renamed.ok, true)
  assert.equal(renamed.replacements >= 2, true)
  assert.match(renamed.source, /export const bar/)
  assert.match(renamed.source, /"foo"/)
})

test('explore workers cannot fetch or rename', async () => {
  const { root, memory } = await workspace()
  const tool = createPiWorkspaceProjectedTool(new PiWorkspaceToolProjection({
    workspace_root: root,
    memory,
    explore: true,
  }))
  await assert.rejects(() => tool.execute({ action: 'fetch', url: 'https://example.com' }), /Explore workers/)
  await assert.rejects(() => tool.execute({ action: 'rename_ts', path: 'src/hello.ts', from: 'foo', to: 'bar' }), /Explore workers/)
  const glob = await tool.execute({ action: 'glob', pattern: '*.json' }) as { paths: string[] }
  assert.ok(glob.paths.includes('pkg.json'))
})

test('memory remember and recall persist', async () => {
  const { root, memory } = await workspace()
  const tool = createPiWorkspaceProjectedTool(new PiWorkspaceToolProjection({ workspace_root: root, memory }))
  await tool.execute({ action: 'memory_remember', key: 'auth', value: 'login lives in src/hello.ts' })
  const recalled = await tool.execute({ action: 'memory_recall', query: 'login' }) as { records: Array<{ key: string }> }
  assert.equal(recalled.records[0]?.key, 'auth')
})

test('critique_workspace grep honors path and glob scope', async () => {
  const { root, memory } = await workspace()
  const tool = createPiWorkspaceProjectedTool(new PiWorkspaceToolProjection({ workspace_root: root, memory }))
  const scoped = await tool.execute({ action: 'grep', query: 'foo', path: 'src', glob: '*.ts' }) as {
    hits: Array<{ path: string; text: string }>
  }
  assert.ok(scoped.hits.length >= 1)
  assert.equal(scoped.hits.every((hit) => hit.path === 'src/hello.ts'), true)
  const excluded = await tool.execute({ action: 'grep', query: 'foo', path: 'src', glob: '*.json' }) as {
    hits: Array<{ path: string }>
  }
  assert.equal(excluded.hits.length, 0)
  const patternAlias = await tool.execute({ action: 'grep', query: 'foo', path: 'src', pattern: '*.ts' }) as {
    hits: Array<{ path: string }>
  }
  assert.equal(patternAlias.hits.every((hit) => hit.path === 'src/hello.ts'), true)
})

test('critique_search is strictly read-only, ranks symbol definitions first, and redacts secrets', async () => {
  const { root } = await workspace()
  await writeFile(join(root, 'src', 'caller.ts'), 'import { foo } from "./hello.ts"\nconsole.log(foo)\nexport const apiKey = "sk-proj-1234567890abcdefghijklmnop"\n')
  const tool = createPiReadOnlySearchProjectedTool(new PiReadOnlySearchProjection({
    workspace_root: root,
    egress: patternSecretEgress(),
  }))
  assert.equal(tool.name, 'critique_search')
  assert.equal(tool.effect, 'read')
  const glob = await tool.execute({ action: 'glob', pattern: '**/*.ts' }) as { paths: string[] }
  assert.ok(glob.paths.includes('src/hello.ts'))
  const symbol = await tool.execute({ action: 'symbol', query: 'foo' }) as {
    hits: Array<{ path: string; line: number; kind?: string }>
  }
  assert.ok(symbol.hits.length >= 2)
  assert.equal(symbol.hits[0]?.kind, 'definition')
  assert.equal(symbol.hits[0]?.path, 'src/hello.ts')
  const grepSecret = await tool.execute({ action: 'grep', query: 'sk-proj-' }) as {
    hits: Array<{ text: string }>
  }
  assert.equal(grepSecret.hits.some((hit) => hit.text.includes('sk-proj-1234567890')), false)
  for (const forbidden of ['fetch', 'port', 'memory_remember', 'memory_recall', 'rename_ts', 'diff', 'env_keys', 'parse_config']) {
    await assert.rejects(() => tool.execute({ action: forbidden }))
  }
})

test('read-only searches validate directory boundaries and search literal text', async t => {
  const { root } = await workspace()
  t.after(() => rm(root, { force: true, recursive: true }))
  const search = new PiReadOnlySearchProjection({ workspace_root: root })
  await symlink(tmpdir(), join(root, 'outside'), 'dir')
  for (const path of ['..', 'outside']) {
    await assert.rejects(() => search.execute({ action: 'glob', path, pattern: '*.ts' }), /Unsafe workspace path/)
    await assert.rejects(() => search.execute({ action: 'grep', path, query: 'hello' }), /Unsafe workspace path/)
  }
  const symbol = await search.execute({ action: 'symbol', pattern: 'foo' }) as { hits: unknown[] }
  assert.ok(symbol.hits.length)
  const literal = await search.execute({ action: 'grep', query: 'f.o' }) as { hits: unknown[] }
  assert.deepEqual(literal.hits, [])
})
