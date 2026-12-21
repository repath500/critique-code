import assert from 'node:assert/strict'
import test from 'node:test'

import {
  clampHostedReasoningLevel,
  clampThinkingLevelForModel,
  continueAuthorChat,
  formatSessionMention,
  hostedReasoningLevelsForModel,
  parseThinkingLevel,
  thinkingLevelLabel,
  transcriptFromEvents,
} from './critique-code-thinking.ts'

test('parseThinkingLevel accepts aliases and rejects junk', () => {
  assert.equal(parseThinkingLevel('low'), 'low')
  assert.equal(parseThinkingLevel('MED'), 'medium')
  assert.equal(parseThinkingLevel('x-high'), 'xhigh')
  assert.equal(parseThinkingLevel('none'), 'off')
  assert.equal(parseThinkingLevel('nope'), undefined)
})

test('thinkingLevelLabel is short UI copy', () => {
  assert.equal(thinkingLevelLabel('xhigh'), 'Extra high')
  assert.equal(thinkingLevelLabel('medium'), 'Medium')
})

test('hosted reasoning sliders stop at high except OpenAI and Anthropic', () => {
  assert.deepEqual(hostedReasoningLevelsForModel('z-ai/glm-5.3'), ['low', 'medium', 'high'])
  assert.deepEqual(hostedReasoningLevelsForModel('openrouter/moonshotai/kimi-k2.7-code'), ['low', 'medium', 'high'])
  assert.deepEqual(
    hostedReasoningLevelsForModel('openrouter/openai/gpt-5.6-terra'),
    ['low', 'medium', 'high', 'xhigh'],
  )
  assert.deepEqual(
    hostedReasoningLevelsForModel('anthropic/claude-sonnet-5'),
    ['low', 'medium', 'high', 'xhigh'],
  )
  assert.equal(clampThinkingLevelForModel('xhigh', 'z-ai/glm-5.3'), 'high')
  assert.equal(clampThinkingLevelForModel('xhigh', 'openai/gpt-5.6-luna'), 'xhigh')
  assert.equal(clampHostedReasoningLevel('xhigh', 'qwen/qwen3.8-max'), 'high')
  assert.equal(clampHostedReasoningLevel('off', 'openai/gpt-5.6-terra'), 'low')
  assert.equal(clampHostedReasoningLevel(undefined, 'deepseek/deepseek-v4.1-flash'), 'medium')
})

test('continueAuthorChat prefixes prior discussion for the next model', () => {
  const wrapped = continueAuthorChat({
    prior: 'User: add a health check\nAssistant: added src/health.ts',
    reason: 'switched author model to qwen/qwen3.7-flash',
    prompt: 'what did we discuss?',
  })
  assert.match(wrapped, /switched author model to qwen\/qwen3.7-flash/)
  assert.match(wrapped, /src\/health\.ts/)
  assert.match(wrapped, /what did we discuss\?$/)
})

test('continueAuthorChat skips empty prior transcripts', () => {
  assert.equal(continueAuthorChat({
    prior: '   ',
    reason: 'changed thinking to high',
    prompt: 'go',
  }), 'go')
})

test('transcriptFromEvents concatenates assistant deltas', () => {
  const text = transcriptFromEvents([
    { type: 'user', text: 'hi' },
    { type: 'assistant_delta', text: 'hel' },
    { type: 'assistant_delta', text: 'lo' },
    { type: 'user', text: 'again' },
  ])
  assert.equal(text, 'User: hi\n\nAssistant: hello\n\nUser: again')
})

test('formatSessionMention wraps a titled transcript', () => {
  const mention = formatSessionMention({
    title: 'Health check',
    events: [{ type: 'user', text: 'add health.ts' }],
  })
  assert.match(mention, /Prior chat "Health check"/)
  assert.match(mention, /add health\.ts/)
})
