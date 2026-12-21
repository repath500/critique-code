import assert from 'node:assert/strict'
import test from 'node:test'

import { CritiqueCodeAuthorCoordinator } from '../critique-code-author-coordinator.ts'
import { buildAuthorContext, renderAuthorContext, type AuthorKnownFact } from './context-broker.ts'
import { clipHeadTailUtf8, clipUtf8 } from './text-bounds.ts'
import type { AuthorRepositoryContext } from './repository-context.ts'

const digest = (character: string) => `sha256:${character.repeat(64)}` as const

function repository(digestValue: `sha256:${string}`): AuthorRepositoryContext {
  return {
    schema_version: 'critique.author-repository-context.v1',
    workspace_digest: digestValue,
    files_indexed: 2,
    symbols: [],
    references: [],
    likely_entrypoints: [],
    public_api: [],
    relevant_tests: [],
    dependency_neighborhoods: [],
    unresolved_specifiers: [],
    unsupported_languages: [],
    limitations: ['partial fixture coverage'],
    map: {
      schema_version: 'critique.author-repository-map.v1',
      files_indexed: 2,
      languages: ['TypeScript'],
      package_managers: ['pnpm'],
      projects: [],
      validation_capabilities: [],
      paths: ['src/value.ts', 'tests/value.test.ts'],
      source_paths: ['src/value.ts'],
      test_paths: ['tests/value.test.ts'],
      configuration_paths: [],
    },
  }
}

test('context broker drops facts and attempts tied to an older workspace state', () => {
  const coordinator = new CritiqueCodeAuthorCoordinator({ conversation_id: 'pi_context_broker' })
  coordinator.start({ intent: 'Add value behavior.', workspace_digest: digest('b'), current_workspace_digest: digest('b') })
  const staleFact: AuthorKnownFact = { fact: 'old assumption', provenance: 'source_read', source_ids: ['read-1'], workspace_digest: digest('a') }
  const currentFact: AuthorKnownFact = { fact: 'current observation', provenance: 'controller', source_ids: ['ctrl-1'], workspace_digest: digest('b') }
  const context = buildAuthorContext({
    session: coordinator.session(),
    repository: repository(digest('b')),
    known_facts: [staleFact, currentFact],
    failed_attempts: [
      { attempt_id: 'attempt-old', reason: 'old', changed_paths: ['old.ts'], workspace_digest: digest('a') },
      { attempt_id: 'attempt-current', reason: 'current', changed_paths: ['src/value.ts'], workspace_digest: digest('b') },
    ],
  })
  assert.deepEqual(context.known_facts.map((fact) => fact.fact), ['current observation'])
  assert.deepEqual(context.failed_attempts.map((attempt) => attempt.attempt_id), ['attempt-current'])
  assert.equal(context.workspace_digest, digest('b'))
})

test('context rendering is deterministic, bounded, and retains decision-critical sections', () => {
  const coordinator = new CritiqueCodeAuthorCoordinator({ conversation_id: 'pi_context_broker_render' })
  coordinator.start({ intent: 'Implement the value API.', acceptance_criteria: ['Expose value.'], workspace_digest: digest('a') })
  const context = buildAuthorContext({
    session: coordinator.session(),
    repository: repository(digest('a')),
    known_facts: Array.from({ length: 100 }, (_, index) => ({
      fact: `fact-${index}-${'x'.repeat(200)}`,
      provenance: 'source_read' as const,
      source_ids: [`source-${index}`],
      workspace_digest: digest('a'),
    })),
  })
  const first = renderAuthorContext(context, 1_200)
  const second = renderAuthorContext(context, 1_200)
  assert.equal(first, second)
  assert.ok(Buffer.byteLength(first) <= 1_200)
  assert.match(first, /PHASE:/)
  assert.match(first, /OBJECTIVE:/)
  assert.match(first, /WORKSPACE_DIGEST: sha256:a{64}/)
  assert.match(first, /REQUIREMENTS:/)
  assert.match(first, /LIMITATIONS:|KNOWN FACTS:/)
  assert.match(first, /context clipped/)
})

test('context broker keeps intent invariants, historical failed attempts, and UTF-8 safe clipping under tight budgets', () => {
  const coordinator = new CritiqueCodeAuthorCoordinator({ conversation_id: 'pi_context_broker_utf8' })
  coordinator.start({
    intent: 'Add CSV export and preserve JSON compatibility.',
    acceptance_criteria: ['CSV contains a header.'],
    workspace_digest: digest('b'),
    current_workspace_digest: digest('b'),
  })
  const context = buildAuthorContext({
    session: coordinator.session(),
    repository: repository(digest('b')),
    invariants: coordinator.invariants(),
    failed_attempts: [
      { attempt_id: 'old-dead-end', reason: 'Broke JSON export', changed_paths: ['src/export.ts'], workspace_digest: digest('a') },
    ],
    known_facts: Array.from({ length: 40 }, (_, index) => ({
      fact: `fact-${index}-🚀日本語-${'y'.repeat(120)}`,
      provenance: 'source_read' as const,
      source_ids: [`src-${index}`],
      workspace_digest: digest('b'),
    })),
  })
  assert.equal(context.failed_attempts.length, 0)
  assert.deepEqual(context.historical_failed_attempts?.map((item) => item.attempt_id), ['old-dead-end'])
  assert.ok(context.invariants.includes('preserve JSON compatibility.'))

  const rendered = renderAuthorContext(context, 1_500)
  assert.ok(Buffer.byteLength(rendered, 'utf8') <= 1_500)
  assert.match(rendered, /INVARIANTS:\n- preserve JSON compatibility\./)
  assert.match(rendered, /HISTORICAL FAILED ATTEMPTS/)
  assert.match(rendered, /old-dead-end/)
  assert.equal(Buffer.from(rendered, 'utf8').toString('utf8'), rendered)

  // Surrogate-pair and multi-byte safety checks.
  const multiByte = 'Head 🚀 日本語 ' + '中'.repeat(200) + ' Tail ✅'
  const clipped = clipUtf8(multiByte, 25)
  assert.ok(Buffer.byteLength(clipped, 'utf8') <= 25)
  assert.equal(Buffer.from(clipped, 'utf8').toString('utf8'), clipped)
  assert.doesNotMatch(clipped, /\uFFFD/)

  const headTail = clipHeadTailUtf8(multiByte, 120)
  assert.ok(Buffer.byteLength(headTail, 'utf8') <= 120)
  assert.match(headTail, /^Head/)
  assert.match(headTail, /Tail ✅$/)
  assert.match(headTail, /bytes omitted/)
})
