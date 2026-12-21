import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { applyFilesToAuthorWorkspace } from './critique-code-author-apply.ts'
import { CritiqueCodeAuthorCoordinator } from './critique-code-author-coordinator.ts'
import { testVerifiedRepairPortfolioRun } from './critique-code.test-support.ts'

test('verified repair files are CAS-applied onto the author workspace', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'critique-author-apply-'))
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  await writeFile(join(root, 'value.ts'), 'export const n = 0\n')
  const applied = await applyFilesToAuthorWorkspace({
    workspace_root: root,
    files: [
      { path: 'value.ts', content: 'export const n = 1\n' },
      { path: 'src/health.ts', content: 'export const ok = true\n' },
    ],
  })
  assert.deepEqual(applied.applied_paths, ['src/health.ts', 'value.ts'])
  assert.match(applied.patch_digest, /^sha256:[a-f0-9]{64}$/)
  assert.equal(await readFile(join(root, 'value.ts'), 'utf8'), 'export const n = 1\n')
  assert.equal(await readFile(join(root, 'src/health.ts'), 'utf8'), 'export const ok = true\n')
  const coordinator = new CritiqueCodeAuthorCoordinator({ conversation_id: 'pi_author_apply' })
  coordinator.start({ intent: 'Fix the parser.' })
  coordinator.recordWrite({ path: 'value.ts', operation: 'replace' })
  const record = await coordinator.applyVerifiedRepair({
    run: testVerifiedRepairPortfolioRun({ repair_run_id: 'repair_author_apply' }),
    applied_paths: applied.applied_paths,
    patch_digest: applied.patch_digest,
  })
  assert.deepEqual(record.applied_paths, ['src/health.ts', 'value.ts'])
  await assert.rejects(() => coordinator.applyVerifiedRepair({
    run: testVerifiedRepairPortfolioRun({ repair_run_id: 'repair_author_apply' }),
    applied_paths: applied.applied_paths,
    patch_digest: applied.patch_digest,
  }), /already applied/)
})

test('multi-file author apply rolls back earlier files when a later CAS write fails', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'critique-author-apply-rollback-'))
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  await writeFile(join(root, 'first.ts'), 'export const first = 0\n')
  await writeFile(join(root, 'outside.ts'), 'export const outside = true\n')
  await symlink(join(root, 'outside.ts'), join(root, 'blocked.ts'))

  await assert.rejects(
    () => applyFilesToAuthorWorkspace({
      workspace_root: root,
      files: [
        { path: 'first.ts', content: 'export const first = 1\n' },
        { path: 'blocked.ts', content: 'export const blocked = true\n' },
      ],
    }),
    /all previously applied files were rolled back/,
  )
  assert.equal(await readFile(join(root, 'first.ts'), 'utf8'), 'export const first = 0\n')
  assert.equal(await readFile(join(root, 'outside.ts'), 'utf8'), 'export const outside = true\n')
})
