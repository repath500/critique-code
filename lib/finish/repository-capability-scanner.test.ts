import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { RepositoryCapabilityScanner, type RepositoryFileInventory } from './repository-capability-scanner.ts'

class FixedInventory implements RepositoryFileInventory {
  readonly files: string[]
  constructor(files: string[]) { this.files = files }
  async list(): Promise<string[]> { return [...this.files] }
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'critique-capability-scanner-'))
  const files: Record<string, string> = {
    'package.json': JSON.stringify({ packageManager: 'pnpm@10.10.0', scripts: { lint: 'touch SHOULD_NOT_EXIST', test: 'node --test' } }),
    'pnpm-lock.yaml': 'lockfileVersion: 9\n',
    'README.md': '# Repo\n',
    'packages/api/package.json': JSON.stringify({ scripts: { typecheck: 'tsc --noEmit', 'test:unit': 'vitest' } }),
    'packages/api/tsconfig.json': '{}',
    'packages/api/src/auth.ts': 'export const auth = true\n',
    'packages/api/test/auth.test.ts': 'test("auth", () => {})\n',
    'packages/api/openapi.yaml': 'openapi: 3.1.0\n',
    'packages/web/package.json': JSON.stringify({ scripts: { test: 'playwright test' } }),
    'packages/web/playwright.config.ts': 'export default {}\n',
    'packages/web/src/page.tsx': 'export default function Page() {}\n',
    'workers/go.mod': 'module example.com/worker\n',
    'workers/main.go': 'package main\n',
    'python/pyproject.toml': '[project]\nname="demo"\n',
    'python/app.py': 'print("safe")\n',
  }
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, '..'), { recursive: true })
    await writeFile(join(root, path), content)
  }
  return { root, paths: Object.keys(files) }
}

test('discovery maps monorepo files to nearest project and returns names, never script bodies', async () => {
  const item = await fixture()
  try {
    const scanner = new RepositoryCapabilityScanner({ inventory: new FixedInventory(item.paths) })
    const discovery = await scanner.discover(item.root)
    assert.deepEqual(discovery.projects.map((project) => project.root), ['.', 'packages/api', 'packages/web', 'python', 'workers'])
    const root = discovery.projects.find((project) => project.root === '.')!
    assert.equal(root.package_manager, 'pnpm')
    assert.deepEqual(root.script_names, ['lint', 'test'])
    assert.equal(JSON.stringify(discovery).includes('touch SHOULD_NOT_EXIST'), false)

    const api = discovery.projects.find((project) => project.root === 'packages/api')!
    assert.equal(api.package_manager, 'pnpm')
    assert.deepEqual(api.languages, ['typescript'])
    assert.ok(api.configured_capabilities.includes('typecheck.native'))
    assert.ok(api.configured_capabilities.includes('test.focused'))
    assert.ok(api.configured_capabilities.includes('contract.openapi'))

    const web = discovery.projects.find((project) => project.root === 'packages/web')!
    assert.ok(web.configured_capabilities.includes('browser.test'))

    const worker = discovery.projects.find((project) => project.root === 'workers')!
    assert.ok(worker.configured_capabilities.includes('typecheck.native'))
    assert.ok(worker.configured_capabilities.includes('test.project'))

    const python = discovery.projects.find((project) => project.root === 'python')!
    assert.deepEqual(python.languages, ['python'])
    assert.ok(python.configured_capabilities.includes('typecheck.native'))
    assert.ok(python.configured_capabilities.includes('lint.native'))
    assert.ok(python.configured_capabilities.includes('test.project'))
  } finally {
    await rm(item.root, { recursive: true, force: true })
  }
})

test('malformed package metadata becomes an inspectable warning without losing other projects', async () => {
  const item = await fixture()
  try {
    await writeFile(join(item.root, 'packages/api/package.json'), '{bad')
    const discovery = await new RepositoryCapabilityScanner({ inventory: new FixedInventory(item.paths) }).discover(item.root)
    assert.equal(discovery.warnings.length, 1)
    assert.equal(discovery.warnings[0]?.path, 'packages/api/package.json')
    assert.ok(discovery.projects.some((project) => project.root === 'packages/api'))
  } finally {
    await rm(item.root, { recursive: true, force: true })
  }
})

test('discovery rejects unsafe inventory and symlinked metadata escape', async () => {
  const item = await fixture()
  const outside = await mkdtemp(join(tmpdir(), 'critique-capability-outside-'))
  try {
    await assert.rejects(
      () => new RepositoryCapabilityScanner({ inventory: new FixedInventory(['../outside']) }).discover(item.root),
      /unsafe path/,
    )
    await writeFile(join(outside, 'package.json'), '{}')
    await rm(join(item.root, 'packages/api/package.json'))
    await symlink(join(outside, 'package.json'), join(item.root, 'packages/api/package.json'))
    const discovery = await new RepositoryCapabilityScanner({ inventory: new FixedInventory(item.paths) }).discover(item.root)
    assert.match(discovery.warnings[0]?.message ?? '', /escapes the repository/)
  } finally {
    await rm(item.root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

test('discovery enforces repository and project cardinality limits', async () => {
  const item = await fixture()
  try {
    await assert.rejects(
      () => new RepositoryCapabilityScanner({ inventory: new FixedInventory(item.paths), max_files: 2 }).discover(item.root),
      /exceeds 2 files/,
    )
    await assert.rejects(
      () => new RepositoryCapabilityScanner({ inventory: new FixedInventory(item.paths), max_projects: 2 }).discover(item.root),
      /exceeds 2 projects/,
    )
  } finally {
    await rm(item.root, { recursive: true, force: true })
  }
})

test('a package with test scripts and no lockfile defaults to npm', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'critique-npm-discovery-'))
  context.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }))
  const discovery = await new RepositoryCapabilityScanner({ inventory: new FixedInventory(['package.json', 'index.test.js']) }).discover(root)
  assert.equal(discovery.projects[0]?.package_manager, 'npm')
  assert.ok(discovery.projects[0]?.configured_capabilities.includes('test.focused'))
})
