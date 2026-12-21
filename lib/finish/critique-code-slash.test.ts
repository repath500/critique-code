import assert from 'node:assert/strict'
import test from 'node:test'

import { AUTHOR_PALETTE_ITEMS } from './critique-code-author-commands.ts'
import {
  closestSlashMatch,
  filterMenuRows,
  formatSkillPrompt,
  formatUnknownCommand,
  matchSlashSkill,
  rankSlashItems,
  slashCatalog,
  slashItemScore,
} from './critique-code-slash.ts'

const catalog = slashCatalog({
  commands: AUTHOR_PALETTE_ITEMS.filter((item) => item.value !== 'back'),
  skills: [
    { id: 'code-review', name: 'Code review', description: 'Five-axis review of the change you just wrote.', source: 'builtin' },
    { id: 'tdd', name: 'TDD', description: 'Red-green-refactor for a failing test.', source: 'builtin' },
  ],
})

test('slashCatalog lists commands then skills and skips colliding skill ids', () => {
  const items = slashCatalog({
    commands: [{ value: '/skills', label: 'Skills', description: 'List skills' }],
    skills: [
      { id: 'skills', name: 'Skills hijack', description: 'Should not win', source: 'project' },
      { id: 'code-review', name: 'Code review', description: 'Review the tree', source: 'builtin' },
    ],
  })
  assert.deepEqual(items.map((item) => item.value), ['/skills', '/code-review'])
  assert.equal(items[1]?.kind, 'skill')
  assert.equal(items[1]?.hint, 'builtin')
})

test('empty slash query keeps command order and still includes skills', () => {
  const ranked = rankSlashItems(catalog, '')
  assert.equal(ranked[0]?.value, '/help')
  assert.ok(ranked.some((item) => item.value === '/review'))
  assert.ok(ranked.some((item) => item.value === '/code-review' && item.kind === 'skill'))
  assert.ok(ranked.some((item) => item.value === '/tdd' && item.kind === 'skill'))
})

test('prefix typing ranks the closest command first', () => {
  assert.equal(rankSlashItems(catalog, 'rev')[0]?.value, '/review')
  assert.equal(rankSlashItems(catalog, '/review a')[0]?.value, '/review all')
  assert.equal(rankSlashItems(catalog, 'ship')[0]?.value, '/ship')
})

test('misspellings still surface the closest command or skill', () => {
  assert.equal(rankSlashItems(catalog, 'reveiw')[0]?.value, '/review')
  assert.equal(rankSlashItems(catalog, 'skilz')[0]?.value, '/skills')
  assert.equal(rankSlashItems(catalog, 'code-revie')[0]?.value, '/code-review')
  assert.equal(rankSlashItems(catalog, 'code-revie')[0]?.kind, 'skill')
  assert.equal(rankSlashItems(catalog, 'td')[0]?.value, '/tdd')
})

test('closestSlashMatch only suggests tight spelling matches', () => {
  assert.equal(closestSlashMatch(catalog, 'reveiw')?.value, '/review')
  assert.equal(closestSlashMatch(catalog, 'code-revie')?.value, '/code-review')
  assert.equal(closestSlashMatch(catalog, 'please-write-code'), undefined)
})

test('slashItemScore treats exact and prefix as better than typos', () => {
  const review = catalog.find((item) => item.value === '/review')!
  const exact = slashItemScore('review', review)!
  const prefix = slashItemScore('rev', review)!
  const typo = slashItemScore('reveiw', review)!
  assert.ok(exact < prefix)
  assert.ok(prefix < typo)
})

test('matchSlashSkill accepts id or spaced name', () => {
  const skills = [{ id: 'code-review', name: 'Code review' }]
  assert.equal(matchSlashSkill('/code-review', skills)?.id, 'code-review')
  assert.equal(matchSlashSkill('/Code-Review extra', skills)?.id, 'code-review')
  assert.equal(matchSlashSkill('/missing', skills), undefined)
})

test('formatUnknownCommand can stamp the closest slash item', () => {
  assert.match(formatUnknownCommand('/nope'), /\/help/)
  assert.match(formatUnknownCommand('/reveiw', catalog.find((item) => item.value === '/review')), /Closest: \/review/)
})

test('formatSkillPrompt tells the author to follow the staged skill', () => {
  const text = formatSkillPrompt({
    id: 'code-review',
    name: 'Code review',
    description: 'Five-axis review.',
  })
  assert.match(text, /Follow the Code review skill \(code-review\)/)
  assert.match(text, /skills\/code-review\/SKILL.md/)
  assert.match(text, /not Evidence/)
})

test('filterMenuRows type-to-filters a picker and keeps Cancel', () => {
  const rows = [
    { value: '/help', label: 'Help', description: 'this picker' },
    { value: '/voice', label: 'Voice', description: 'talk once' },
    { value: 'back', label: 'Cancel', description: 'return' },
  ]
  assert.deepEqual(filterMenuRows(rows, '').map((item) => item.value), ['/help', '/voice', 'back'])
  assert.deepEqual(filterMenuRows(rows, 'vo').map((item) => item.value), ['/voice', 'back'])
  assert.deepEqual(filterMenuRows(rows, 'voce').map((item) => item.value), ['/voice', 'back'])
})
