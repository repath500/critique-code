import assert from 'node:assert/strict'
import test from 'node:test'

import { AUTHOR_PALETTE_ITEMS } from './critique-code-author-commands.ts'
import {
  CRITIQUE_CODE_CREDENTIAL_KINDS,
  CRITIQUE_CODE_PROVIDER_ROUTES,
} from './critique-code-runtime-config.ts'
import {
  CREDENTIAL_FIELDS,
  commandPaletteItems,
  contextBudgetTokens,
  costBreakdown,
  dualModelBadges,
  providerConnections,
  recordApproval,
  settingsRoutes,
  skillPanelRows,
  type ApprovalAuditEntry,
} from './critique-code-web-studio.ts'
import {
  cacheHitLabel,
  cacheReadTokensFrom,
  critiqueCodeWebPage,
} from './critique-code-web-ui.ts'

test('dualModelBadges uses the first review model and treats matching critique/ prefixes as the same model', () => {
  const same = dualModelBadges({
    author_model: 'critique/x-ai/grok-4.7',
    review_models: ['x-ai/grok-4.7', 'moonshotai/kimi-k3.1-pro'],
  })
  assert.equal(same.author.id, 'critique/x-ai/grok-4.7')
  assert.equal(same.review.id, 'x-ai/grok-4.7')
  assert.equal(same.author.label, 'Grok 4.7')
  assert.equal(same.review.label, 'Grok 4.7')
  assert.equal(same.independent, false)

  const independent = dualModelBadges({
    author_model: 'critique/x-ai/grok-4.7',
    review_models: ['critique/moonshotai/kimi-k3.1-pro'],
  })
  assert.equal(independent.review.id, 'critique/moonshotai/kimi-k3.1-pro')
  assert.equal(independent.review.label, 'Kimi K3.1 Pro')
  assert.equal(independent.independent, true)
})

test('dualModelBadges does not mark an unset reviewer as independent', () => {
  const badges = dualModelBadges({ author_model: 'openai/gpt-5.4' })
  assert.equal(badges.review.id, 'unset')
  assert.equal(badges.review.label, 'unset')
  assert.equal(badges.independent, false)
  assert.equal(badges.author.label, 'GPT-5.4')
})

test('contextBudgetTokens is model-aware rather than a flat 200k', () => {
  assert.equal(contextBudgetTokens('critique/x-ai/grok-4.7'), 500_000)
  assert.equal(contextBudgetTokens('openrouter/foo-500k'), 500_000)
  assert.equal(contextBudgetTokens('moonshotai/kimi-k3.1-pro'), 1_000_000)
  assert.equal(contextBudgetTokens('google/gemini-4-hydrogen'), 1_000_000)
  assert.equal(contextBudgetTokens('vendor/model-1m'), 1_000_000)
  assert.equal(contextBudgetTokens('vendor/model-1M-flash'), 1_000_000)
  assert.equal(contextBudgetTokens('openai/gpt-5.4'), 200_000)
  assert.equal(contextBudgetTokens('critique/auto'), 200_000)
})

test('commandPaletteItems clones author commands without back and stamps live hints', () => {
  const items = commandPaletteItems({ watch: true, autonomy: 'auto', voice: false })
  assert.equal(items.some((item) => item.value === 'back'), false)
  assert.equal(items.length, AUTHOR_PALETTE_ITEMS.filter((item) => item.value !== 'back').length)
  assert.equal(items.find((item) => item.value === '/watch on')?.hint, 'Watch: on')
  assert.equal(items.find((item) => item.value === '/always-approve')?.hint, 'Autonomy: auto')
  assert.equal(items.find((item) => item.value === '/voice')?.hint, 'Voice: off')
  assert.equal(items.find((item) => item.value === '/voice on')?.hint, undefined)

  const idle = commandPaletteItems({ watch: false, autonomy: 'ask', voice: true })
  assert.equal(idle.find((item) => item.value === '/watch on')?.hint, 'Watch: off')
  assert.equal(idle.find((item) => item.value === '/always-approve')?.hint, 'Autonomy: ask')
  assert.equal(idle.find((item) => item.value === '/voice')?.hint, 'Voice: on')

  const plain = commandPaletteItems()
  assert.equal(plain.find((item) => item.value === '/help')?.label, 'Help')
  assert.equal(plain.every((item) => item.hint === undefined), true)
})

test('costBreakdown aggregates by phase and model', () => {
  const breakdown = costBreakdown([
    { source: 'author', model: 'grok-4.6', input_tokens: 10, output_tokens: 4 },
    { source: 'author', model: 'grok-4.6', input_tokens: 2, output_tokens: 1 },
    { source: 'review', model: 'kimi-k3', input_tokens: 20, output_tokens: 8 },
    { source: 'repair', model: 'grok-4.6', input_tokens: 3, output_tokens: 7 },
  ])
  assert.deepEqual(breakdown.by_phase.author, { input_tokens: 12, output_tokens: 5 })
  assert.deepEqual(breakdown.by_phase.review, { input_tokens: 20, output_tokens: 8 })
  assert.deepEqual(breakdown.by_phase.repair, { input_tokens: 3, output_tokens: 7 })
  assert.deepEqual(breakdown.by_model['grok-4.6'], { input_tokens: 15, output_tokens: 12 })
  assert.deepEqual(breakdown.by_model['kimi-k3'], { input_tokens: 20, output_tokens: 8 })
  assert.equal(breakdown.total_input, 35)
  assert.equal(breakdown.total_output, 20)
})

test('costBreakdown zeros unused phases', () => {
  const empty = costBreakdown([])
  assert.deepEqual(empty.by_phase.author, { input_tokens: 0, output_tokens: 0 })
  assert.deepEqual(empty.by_model, {})
  assert.equal(empty.total_cost_usd, 0)
  assert.equal(empty.estimated_cost_usd, 0)
  assert.equal(empty.total_input, 0)
})

test('skillPanelRows marks builtin trusted and project/user/imported untrusted', () => {
  const rows = skillPanelRows([
    { id: 'critique-review', name: 'Review', source: 'builtin', origin: 'harness', description: 'How /review works.' },
    { id: 'local', name: 'Local', source: 'project', origin: '.claude/skills' },
    { id: 'home', name: 'Home', source: 'user', origin: '~/.critique/code/skills' },
    { id: 'imported', name: 'Imported', source: 'imported', origin: 'import' },
  ])
  assert.equal(rows[0]?.untrusted, false)
  assert.equal(rows[0]?.constraint, 'Built-in. Wins on name collision. /review stays controller-owned.')
  assert.equal(rows[0]?.description, 'How /review works.')
  assert.equal(rows[1]?.untrusted, true)
  assert.equal(rows[2]?.untrusted, true)
  assert.equal(rows[3]?.untrusted, true)
  assert.equal(rows[1]?.constraint, 'Untrusted text. Cannot grant a shell or treat checks as Evidence.')
  assert.equal(rows[1]?.description, rows[1]?.constraint)
  assert.equal(rows[3]?.constraint, rows[1]?.constraint)
})

test('recordApproval appends newest-last and caps at 200', () => {
  const first = recordApproval([], {
    decision: 'approve',
    preview: 'ls',
    purpose: 'list files',
    scope: 'once',
  }, () => new Date('2026-08-17T12:00:00.000Z'))
  assert.equal(first.length, 1)
  assert.equal(first[0]?.at, '2026-08-17T12:00:00.000Z')
  assert.equal(first[0]?.decision, 'approve')

  const seeded: ApprovalAuditEntry[] = Array.from({ length: 200 }, (_, index) => ({
    at: `2026-01-01T00:00:${String(index).padStart(2, '0')}.000Z`,
    decision: 'deny',
    preview: `cmd-${index}`,
    scope: 'once',
  }))
  const capped = recordApproval(seeded, {
    at: '2026-08-17T13:00:00.000Z',
    decision: 'always',
    preview: 'npm test',
    scope: 'forever',
  })
  assert.equal(capped.length, 200)
  assert.equal(capped[0]?.preview, 'cmd-1')
  assert.equal(capped[capped.length - 1]?.preview, 'npm test')
  assert.equal(capped[capped.length - 1]?.decision, 'always')
})

test('CREDENTIAL_FIELDS covers every credential kind with a human label and env', () => {
  assert.deepEqual(CREDENTIAL_FIELDS.map((field) => field.kind), [...CRITIQUE_CODE_CREDENTIAL_KINDS])
  assert.equal(CREDENTIAL_FIELDS.find((field) => field.kind === 'critique')?.label, 'Critique Inference API')
  assert.equal(CREDENTIAL_FIELDS.find((field) => field.kind === 'critique')?.env, 'CRITIQUE_API_KEY')
  assert.equal(CREDENTIAL_FIELDS.find((field) => field.kind === 'openrouter')?.env, 'OPENROUTER_API_KEY')
  assert.equal(CREDENTIAL_FIELDS.find((field) => field.kind === 'google')?.label, 'Google Gemini')
  assert.equal(CREDENTIAL_FIELDS.find((field) => field.kind === 'xai')?.env, 'XAI_API_KEY')
  assert.equal(CREDENTIAL_FIELDS.find((field) => field.kind === 'custom-openai')?.env, 'CUSTOM_OPENAI_API_KEY')
})

test('settingsRoutes maps provider routes to readable labels', () => {
  const routes = settingsRoutes()
  assert.deepEqual(routes.map((route) => route.id), [...CRITIQUE_CODE_PROVIDER_ROUTES])
  assert.equal(routes.find((route) => route.id === 'critique-inference')?.label, 'Critique Inference')
  assert.equal(routes.find((route) => route.id === 'vercel-ai-gateway')?.label, 'Vercel AI Gateway')
  assert.equal(routes.find((route) => route.id === 'custom-openai')?.label, 'Custom OpenAI-compatible')
})

test('cacheHitLabel reports cache share of input-side tokens and stays empty without cache reads', () => {
  assert.equal(cacheHitLabel(200, 400), '67% cached')
  assert.equal(cacheHitLabel(1000, 0), '')
  assert.equal(cacheHitLabel(0, 0), '')
  assert.equal(cacheHitLabel(100, 900, 0.82), '82% cached')
  assert.equal(cacheHitLabel(-5, -1), '')
})

test('cacheReadTokensFrom accepts snake_case, camelCase, and nested usage rows', () => {
  assert.equal(cacheReadTokensFrom({ cache_read_tokens: 800 }), 800)
  assert.equal(cacheReadTokensFrom({ cachedInputTokens: 820 }), 820)
  assert.equal(cacheReadTokensFrom({ cached_input_tokens: 12 }), 12)
  assert.equal(cacheReadTokensFrom({ usage: { cache_read_tokens: 7 } }), 7)
  assert.equal(cacheReadTokensFrom({ input_tokens: 10 }), 0)
  assert.equal(cacheReadTokensFrom(null), 0)
  assert.equal(cacheReadTokensFrom('nope'), 0)
})

test('web page wires Allow prefix, cache readout, and clean session deletion', () => {
  const page = critiqueCodeWebPage({
    repository_name: 'critique',
    repository_root: '/repo',
    branch: 'main',
    model: 'critique/auto',
    listen: '127.0.0.1:4319',
  })
  assert.match(page, /id="always-prefix">Allow prefix</)
  assert.match(page, /allowPrefix: true/)
  assert.match(page, /scope: "session"/)
  assert.match(page, /id="usage-cache"/)
  assert.match(page, /cache_read_tokens/)
  assert.match(page, /cachedInputTokens/)
  assert.match(page, /% cached/)
  assert.match(page, /body\.deletedId/)
  assert.match(page, /body\.activeId/)
  assert.match(page, /body\.sessions/)
  assert.equal(page.includes('Session deletion is not available in this build.'), false)
})

test('providerConnections exposes masked multi-provider status and the active route', () => {
  const rows = providerConnections({
    route: 'google',
    custom_openai: { id: 'local', name: 'Local gateway', base_url: 'http://127.0.0.1:4000/v1' },
    credentials: [
      { kind: 'google', source: 'stored', hint: 'goog…test' },
      { kind: 'openrouter', source: 'environment', hint: 'sk-o…test' },
    ],
  })
  assert.equal(rows.find((row) => row.kind === 'google')?.active, true)
  assert.equal(rows.find((row) => row.kind === 'google')?.source, 'stored')
  assert.equal(rows.find((row) => row.kind === 'openrouter')?.connected, true)
  assert.equal(rows.find((row) => row.kind === 'anthropic')?.connected, false)
  assert.deepEqual(
    rows.find((row) => row.kind === 'custom-openai') && {
      name: rows.find((row) => row.kind === 'custom-openai')?.name,
      base_url: rows.find((row) => row.kind === 'custom-openai')?.base_url,
    },
    { name: 'Local gateway', base_url: 'http://127.0.0.1:4000/v1' },
  )
})
