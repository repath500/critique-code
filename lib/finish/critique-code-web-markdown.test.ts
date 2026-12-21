import assert from 'node:assert/strict'
import test from 'node:test'

import { escapeHtml, renderCritiqueCodeMarkdown } from './critique-code-web-markdown.ts'

test('escapeHtml encodes markup characters', () => {
  assert.equal(escapeHtml('<script src="x">a&b</script>'), '&lt;script src=&quot;x&quot;&gt;a&amp;b&lt;/script&gt;')
})

test('bold renders as strong without treating raw HTML as markup', () => {
  const html = renderCritiqueCodeMarkdown('hello **world** and <b>nope</b>')
  assert.match(html, /<strong>world<\/strong>/)
  assert.match(html, /&lt;b&gt;nope&lt;\/b&gt;/)
  assert.doesNotMatch(html, /<b>nope<\/b>/)
})

test('fenced code wraps a copy button and escapes contents', () => {
  const html = renderCritiqueCodeMarkdown('```js\nconst x = "<hi>"\n```')
  assert.match(html, /<pre class="md-code" data-lang="js">/)
  assert.match(html, /<button type="button" class="copy">Copy<\/button>/)
  assert.match(html, /<code>const x = &quot;&lt;hi&gt;&quot;<\/code>/)
  assert.doesNotMatch(html, /<hi>/)
})

test('pipe tables render header and body cells', () => {
  const html = renderCritiqueCodeMarkdown('| a | b |\n| --- | --- |\n| 1 | 2 |')
  assert.match(html, /<table>/)
  assert.match(html, /<th>a<\/th>/)
  assert.match(html, /<th>b<\/th>/)
  assert.match(html, /<td>1<\/td>/)
  assert.match(html, /<td>2<\/td>/)
})

test('pipe characters in prose do not become a table', () => {
  const html = renderCritiqueCodeMarkdown('critique-code-web-trust.ts | Trust indicators for review cards')
  assert.doesNotMatch(html, /<table>/)
  assert.match(html, /Trust indicators/)
})

test('headings render instead of leaking hash marks', () => {
  const html = renderCritiqueCodeMarkdown('### New files (untracked)\n\nhello')
  assert.match(html, /<h3>New files \(untracked\)<\/h3>/)
  assert.match(html, /<p>hello<\/p>/)
})

test('javascript: links are rejected', () => {
  const html = renderCritiqueCodeMarkdown('see [x](javascript:alert(1)) please')
  assert.doesNotMatch(html, /<a\b/i)
  assert.doesNotMatch(html, /href\s*=/i)
  assert.doesNotMatch(html, /href\s*=\s*["']javascript:/i)
  assert.match(html, /\[x\]\(javascript:alert\(1\)\)/)
})
