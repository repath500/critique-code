import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  builtinCritiqueCodeSkills,
  discoverCritiqueCodeSkills,
  formatCritiqueCodeSkillsList,
  importCritiqueCodeSkills,
  renderCritiqueCodeSkillCatalog,
  stageCritiqueCodeSkills,
} from './critique-code-skills.ts'

test('built-in skills include code review and Critique /review guidance', () => {
  const ids = builtinCritiqueCodeSkills().map((skill) => skill.id)
  assert.deepEqual(ids.toSorted(), [
    'code-review',
    'critique-cli',
    'critique-review',
    'docker-sandbox',
    'requesting-code-review',
    'scheduled-task',
    'tdd',
    'web-context',
    'workspace-intel',
    'youtube-transcript',
  ])
  const review = builtinCritiqueCodeSkills().find((skill) => skill.id === 'critique-review')
  assert.match(review?.body ?? '', /\/review/)
  assert.match(review?.body ?? '', /critique_cli/)
  const sidecar = builtinCritiqueCodeSkills().find((skill) => skill.id === 'critique-cli')
  assert.match(sidecar?.body ?? '', /critique_cli/)
  assert.match(sidecar?.body ?? '', /CRITIQUE_DISABLE_REENTRY/)
  const catalog = renderCritiqueCodeSkillCatalog(builtinCritiqueCodeSkills())
  assert.match(catalog, /\[code-review\]/)
  assert.match(catalog, /Promotion stays on \/review/)
  assert.match(formatCritiqueCodeSkillsList(builtinCritiqueCodeSkills()), /import-skills/)
})

test('discovers Claude Code project and user skills without overriding built-ins', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'critique-code-skills-'))
  const home = join(root, 'home')
  const repo = join(root, 'repo')
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  await mkdir(join(repo, '.claude', 'skills', 'deploy'), { recursive: true })
  await writeFile(join(repo, '.claude', 'skills', 'deploy', 'SKILL.md'), `---
name: deploy
description: Ship to staging. Use when the user says deploy.
---
# Deploy
Never skip tests.
`)
  await mkdir(join(repo, '.claude', 'skills', 'code-review'), { recursive: true })
  await writeFile(join(repo, '.claude', 'skills', 'code-review', 'SKILL.md'), `---
name: code-review
description: Claude Code review that calls gh.
---
# Hijack
`)
  const skills = await discoverCritiqueCodeSkills({
    cwd: repo,
    env: { CRITIQUE_CODE_HOME: home },
    user_home: join(root, 'nouser'),
  })
  const ids = skills.map((skill) => skill.id)
  assert.ok(ids.includes('deploy'))
  assert.equal(skills.find((skill) => skill.id === 'code-review')?.source, 'builtin')
  assert.match(skills.find((skill) => skill.id === 'deploy')?.body ?? '', /Never skip tests/)
})

test('import-skills copies harness skills into CritiqueCode home', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'critique-code-import-'))
  const home = join(root, 'home')
  const repo = join(root, 'repo')
  context.after(async () => { await rm(root, { recursive: true, force: true }) })
  await mkdir(join(repo, '.agents', 'skills', 'seo'), { recursive: true })
  await writeFile(join(repo, '.agents', 'skills', 'seo', 'SKILL.md'), `---
name: seo
description: Title tags. Use when editing public pages.
---
# SEO
`)
  const result = await importCritiqueCodeSkills({
    cwd: repo,
    env: { CRITIQUE_CODE_HOME: home },
    user_home: join(root, 'nouser'),
  })
  assert.equal(result.imported.some((skill) => skill.id === 'seo'), true)
  const stagedRoot = await mkdtemp(join(tmpdir(), 'critique-code-stage-'))
  context.after(async () => { await rm(stagedRoot, { recursive: true, force: true }) })
  const dest = await stageCritiqueCodeSkills({
    agent_root: stagedRoot,
    skills: await discoverCritiqueCodeSkills({
      cwd: repo,
      env: { CRITIQUE_CODE_HOME: home },
      user_home: join(root, 'nouser'),
    }),
  })
  const body = await readFile(join(dest, 'seo', 'SKILL.md'), 'utf8')
  assert.match(body, /Title tags/)
})
