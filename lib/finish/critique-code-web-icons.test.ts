import assert from 'node:assert/strict'
import test from 'node:test'

import { webModelIconSvg, webModelProvider } from './critique-code-web-icons.ts'

test('webModelProvider maps catalog ids to icon families', () => {
  assert.equal(webModelProvider('critique/deepseek/deepseek-v4-flash'), 'deepseek')
  assert.equal(webModelProvider('anthropic/claude-sonnet-4.6'), 'anthropic')
  assert.equal(webModelProvider('openai/gpt-5.4'), 'openai')
  assert.equal(webModelProvider('x-ai/grok-4.6'), 'xai')
  assert.equal(webModelProvider('qwen/qwen3.7-flash'), 'qwen')
  assert.equal(webModelProvider('critique/critique/auto'), 'critique')
})

test('webModelIconSvg emits an inline Lobe mark', () => {
  const svg = webModelIconSvg('critique/deepseek/deepseek-v4-flash')
  assert.match(svg, /<svg/)
  assert.match(svg, /<path/)
  assert.doesNotMatch(svg, /<text/)
  const claude = webModelIconSvg('anthropic/claude-sonnet-4.6')
  assert.match(claude, /#D97757/)
})
