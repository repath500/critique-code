import assert from 'node:assert/strict'
import test from 'node:test'
import { approvalSettings, resolveApprovalPolicy, updateApprovalPolicy } from './critique-code-approval-policy.ts'

test('Auto to Ask restores prompting and survives a settings round trip', () => {
  let policy = updateApprovalPolicy('prompt', { autonomy: 'auto' })
  assert.equal(policy, 'always')
  policy = updateApprovalPolicy(policy, { autonomy: 'ask' })
  assert.equal(policy, 'prompt')
  assert.equal(resolveApprovalPolicy(JSON.parse(JSON.stringify(approvalSettings(policy)))), 'prompt')
  assert.equal(updateApprovalPolicy(policy, {}), 'prompt')
})

test('conflicting legacy approval settings fail closed', () => {
  assert.equal(resolveApprovalPolicy({ exec_approval: 'always', autonomy: 'ask' }), 'prompt')
  assert.equal(resolveApprovalPolicy({ exec_approval: 'prompt', autonomy: 'auto' }), 'prompt')
  assert.equal(resolveApprovalPolicy(), 'prompt')
})

import { extractCommandPrefix, matchesApprovalPrefix } from './critique-code-approval-policy.ts'

test('command prefix allowlists match on word boundaries and reject shell chaining', () => {
  assert.equal(extractCommandPrefix('pnpm test foo.test.ts  (cwd .)'), 'pnpm test')
  assert.equal(extractCommandPrefix('pytest -x'), 'pytest')
  assert.equal(extractCommandPrefix('git status'), 'git status')
  assert.equal(extractCommandPrefix('rm -rf /'), undefined)
  assert.equal(extractCommandPrefix('pnpm test && rm -rf /'), undefined)
  assert.equal(matchesApprovalPrefix('pnpm test foo.test.ts  (cwd .)', ['pnpm test']), true)
  assert.equal(matchesApprovalPrefix('pnpm testing', ['pnpm test']), false)
  for (const bad of ['pnpm test && rm -rf /', 'pnpm test; ls', 'pnpm test | sh', 'pnpm test `id`', 'pnpm test $(id)', 'pnpm test || x']) {
    assert.equal(matchesApprovalPrefix(bad, ['pnpm test']), false, bad)
  }
})
