import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  commitMessageFromReview,
  commitOnBranch,
  commitWorkspace,
  createWorkingTreeSnapshot,
  grepWorkspace,
  listGitBranches,
  listWorkspaceTree,
  nestWorkspaceEntries,
  porcelainFileKinds,
  readWorkspaceFile,
  restoreWorkingTreeSnapshot,
  revertWorkspacePath,
  safeRepoPath,
  stashWorkingTree,
  suggestedBranchName,
  popWorkingTreeStash,
  undoLastCommit,
  workingTreeChanges,
} from './critique-code-web-changes.ts'

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

async function gitRepo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'critique-code-web-changes-'))
  git(root, 'init', '-q')
  git(root, 'config', 'user.email', 'test@critique.sh')
  git(root, 'config', 'user.name', 'Critique Test')
  await mkdir(join(root, 'src'), { recursive: true })
  await writeFile(join(root, 'src/app.ts'), 'export const marker = "alpha-marker"\n')
  git(root, 'add', 'src/app.ts')
  git(root, 'commit', '-qm', 'base')
  return realpath(root)
}

test('workspace tree, grep, revert, and commit operate on a git repo', async (context) => {
  const root = await gitRepo()
  context.after(async () => { await rm(root, { recursive: true, force: true }) })

  const tree = listWorkspaceTree(root)
  assert.ok(tree.some((entry) => entry.path === 'src' && entry.dir))
  assert.ok(tree.some((entry) => entry.path === 'src/app.ts' && !entry.dir))

  const hits = grepWorkspace(root, 'alpha-marker')
  assert.equal(hits.length, 1)
  assert.equal(hits[0]?.path, 'src/app.ts')
  assert.equal(hits[0]?.line, 1)
  assert.match(hits[0]?.text ?? '', /alpha-marker/)

  const file = readWorkspaceFile(root, 'src/app.ts')
  assert.equal(file.path, 'src/app.ts')
  assert.equal(file.truncated, false)
  assert.match(file.text, /alpha-marker/)

  await writeFile(join(root, 'src/app.ts'), 'export const marker = "changed"\n')
  revertWorkspacePath(root, 'src/app.ts')
  assert.equal(await readFile(join(root, 'src/app.ts'), 'utf8'), 'export const marker = "alpha-marker"\n')

  const empty = commitWorkspace(root, 'empty')
  assert.equal(empty.ok, false)
  assert.ok(empty.error)

  await mkdir(join(root, 'src/nested'), { recursive: true })
  await writeFile(join(root, 'src/nested/new.ts'), 'export const neu = true\n')
  await writeFile(join(root, 'src/app.ts'), 'export const marker = "changed"\n')
  const kinds = porcelainFileKinds(root)
  assert.equal(kinds.get('src/nested/new.ts'), 'untracked')
  assert.equal(kinds.get('src/app.ts'), 'modified')
  const dirtyTree = listWorkspaceTree(root)
  assert.equal(dirtyTree.find((entry) => entry.path === 'src/nested/new.ts')?.kind, 'untracked')
  const nested = nestWorkspaceEntries(dirtyTree)
  const src = nested.find((node) => node.name === 'src')
  assert.equal(src?.dir, true)
  assert.ok(src?.children.some((child) => child.name === 'nested' && child.dir))
  assert.ok(src?.children.some((child) => child.name === 'app.ts' && child.kind === 'modified'))
  const changes = workingTreeChanges(root)
  assert.ok(changes.files.some((file) => file.path === 'src/nested/new.ts' && file.kind === 'untracked'))
  assert.ok(changes.files.some((file) => file.path === 'src/app.ts' && file.kind === 'modified'))
  assert.equal(suggestedBranchName(changes.files.filter((file) => file.kind === 'untracked')), 'critique/new')

  const branched = commitOnBranch(root, { message: 'feat on branch', branch: 'critique/new', create: true })
  assert.equal(branched.ok, true)
  assert.equal(branched.branch, 'critique/new')
  assert.equal(git(root, 'rev-parse', '--abbrev-ref', 'HEAD'), 'critique/new')
  assert.match(branched.sha ?? '', /^[0-9a-f]{40}$/)

  await mkdir(join(root, 'node_modules/pkg'), { recursive: true })
  await writeFile(join(root, 'node_modules/pkg/index.js'), 'secret\n')
  await mkdir(join(root, '.critique'), { recursive: true })
  await writeFile(join(root, '.critique/cache.json'), '{}\n')
  await writeFile(join(root, 'notes.md'), 'untracked note\n')
  const treeWithUntracked = listWorkspaceTree(root)
  assert.ok(treeWithUntracked.some((entry) => entry.path === 'notes.md' && !entry.dir))
  assert.equal(treeWithUntracked.some((entry) => entry.path.includes('node_modules')), false)
  assert.equal(treeWithUntracked.some((entry) => entry.path.includes('.critique')), false)

  revertWorkspacePath(root, 'notes.md')
  await assert.rejects(() => readFile(join(root, 'notes.md')))
  await rm(join(root, 'node_modules'), { recursive: true, force: true })
  await rm(join(root, '.critique'), { recursive: true, force: true })

  await writeFile(join(root, 'feat.ts'), 'export const feat = true\n')
  const committed = commitWorkspace(root, 'add feat')
  assert.equal(committed.ok, true)
  assert.match(committed.sha ?? '', /^[0-9a-f]{40}$/)
  assert.equal(git(root, 'rev-parse', 'HEAD'), committed.sha)

  const undone = undoLastCommit(root)
  assert.equal(undone.ok, true)
  assert.equal(git(root, 'diff', '--cached', '--name-only').split('\n').includes('feat.ts'), true)

  assert.throws(() => safeRepoPath(root, '../escape.ts'))
  assert.throws(() => safeRepoPath(root, '/etc/passwd'))
  assert.ok(safeRepoPath(root, 'src/app.ts').startsWith(root))
})

test('working-tree snapshots, stash, and commit messages round-trip', async (context) => {
  const root = await gitRepo()
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  await writeFile(join(root, 'src/app.ts'), 'export const marker = "snap"\n')
  const snapshot = createWorkingTreeSnapshot(root)
  assert.equal(snapshot.ok, true)
  assert.ok(snapshot.sha)
  await writeFile(join(root, 'src/app.ts'), 'export const marker = "later"\n')
  const restored = restoreWorkingTreeSnapshot(root, snapshot.sha!)
  assert.equal(restored.ok, true)
  assert.match(await readFile(join(root, 'src/app.ts'), 'utf8'), /snap/)
  const stashed = stashWorkingTree(root, 'tmp')
  assert.equal(stashed.ok, true)
  const popped = popWorkingTreeStash(root)
  assert.equal(popped.ok, true)
  const branches = listGitBranches(root)
  assert.ok(branches.branches.length >= 1)
  assert.match(commitMessageFromReview({ conclusion: 'none_promoted', findings: [] }), /wip|working tree|none/i)
})

test('nestWorkspaceEntries builds a collapsible tree and suggested names stay slug-like', () => {
  const tree = nestWorkspaceEntries([
    { path: '.agents', dir: true },
    { path: '.agents/skills', dir: true },
    { path: '.agents/skills/adapt/SKILL.md', dir: false, kind: 'untracked' },
    { path: 'src/app.ts', dir: false, kind: 'modified' },
    { path: 'gone.ts', dir: false, kind: 'deleted' },
  ])
  const agents = tree.find((node) => node.name === '.agents')
  const skills = agents?.children.find((node) => node.name === 'skills')
  const adapt = skills?.children.find((node) => node.name === 'adapt')
  assert.equal(adapt?.dir, true)
  assert.equal(adapt?.children[0]?.name, 'SKILL.md')
  assert.equal(adapt?.children[0]?.kind, 'untracked')
  assert.equal(tree.find((node) => node.name === 'gone.ts')?.kind, 'deleted')
  assert.equal(suggestedBranchName([{ path: 'lib/finish/web.ts' }]), 'critique/web')
  assert.equal(suggestedBranchName([]), 'critique/changes')
})

