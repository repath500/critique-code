import assert from 'node:assert/strict'
import test from 'node:test'

import { localRepairVerificationRecipes } from './critique-code-repair-kernel.ts'

test('repair verification recipes omit synthesized reproduction commands', () => {
  const finding = {
    id: 'f_bug',
    fingerprint: `sha256:${'b'.repeat(64)}` as const,
    claim: 'zero is rejected',
    impact: 'valid requests fail',
    affected_code: [{ file: 'value.ts' }],
    rank: 'verified' as const,
    independent_sources: 1,
    lifecycle: 'VERIFIED' as const,
    evidence_ids: ['ev_support'],
    confidence: 0.7,
    dependencies: [],
  }
  const withoutRepro = localRepairVerificationRecipes({
    finding,
    capabilities: ['scan.secrets', 'test.focused'],
  })
  assert.equal(withoutRepro.some((item) => item.kind === 'original_reproduction'), false)
  assert.ok(withoutRepro.some((item) => item.kind === 'secret_scan'))
  assert.ok(withoutRepro.some((item) => item.kind === 'focused_test'))
  const withShell = localRepairVerificationRecipes({
    finding: {
      ...finding,
      reproduction: {
        reproduction_id: 'repro_bug',
        evidence_id: 'ev_support',
        command: 'npm test -- --grep zero',
        exit_code: 1,
        output_digest: `sha256:${'c'.repeat(64)}`,
      },
    },
    capabilities: ['test.focused'],
  })
  assert.equal(withShell.some((item) => item.kind === 'original_reproduction'), false)
  const withTestId = localRepairVerificationRecipes({
    finding: {
      ...finding,
      reproduction: {
        reproduction_id: 'repro_bug',
        evidence_id: 'ev_support',
        command: 'value.test.ts',
        exit_code: 1,
        output_digest: `sha256:${'c'.repeat(64)}`,
      },
    },
    capabilities: ['test.focused'],
  })
  assert.equal(withTestId.some((item) => item.kind === 'original_reproduction'), true)

  const withProject = localRepairVerificationRecipes({
    finding,
    capabilities: ['scan.secrets', 'test.focused', 'test.project'],
  })
  const focused = withProject.find((item) => item.kind === 'focused_test')
  const nearby = withProject.find((item) => item.kind === 'nearby_regression')
  assert.equal(focused?.request.capability, 'test.focused')
  assert.equal(nearby?.request.capability, 'test.project')
})
