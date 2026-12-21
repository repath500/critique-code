import assert from 'node:assert/strict'
import test from 'node:test'

import { formatAuthorHelp, parseAuthorCommand } from './critique-code-author-commands.ts'

test('slash lines are commands, never chat fallthrough', () => {
  assert.equal(parseAuthorCommand('/help')?.kind, 'help')
  assert.equal(parseAuthorCommand('/')?.kind, 'palette')
  assert.equal(parseAuthorCommand('/ship')?.kind, 'ship')
  assert.deepEqual(parseAuthorCommand('/critique'), { kind: 'cli', argv: [] })
  assert.deepEqual(parseAuthorCommand('/critique review "add retries"'), {
    kind: 'cli',
    argv: ['review', 'add retries'],
  })
  assert.deepEqual(parseAuthorCommand('/critique findings fin_abc'), {
    kind: 'cli',
    argv: ['findings', 'fin_abc'],
  })
  assert.equal(parseAuthorCommand('/login')?.kind, 'settings')
  assert.deepEqual(parseAuthorCommand('/model'), { kind: 'settings', start: 'models' })
  assert.deepEqual(parseAuthorCommand('/models'), { kind: 'settings', start: 'models' })
  assert.deepEqual(parseAuthorCommand('/thinking high'), { kind: 'thinking', level: 'high' })
  assert.deepEqual(parseAuthorCommand('/thinking'), { kind: 'thinking', level: 'medium' })
  assert.deepEqual(parseAuthorCommand('/goal'), { kind: 'goal', action: 'show' })
  assert.deepEqual(parseAuthorCommand('/goal ship the reviewed migration'), {
    kind: 'goal', action: 'set', objective: 'ship the reviewed migration',
  })
  assert.deepEqual(parseAuthorCommand('/goal edit preserve the public API'), {
    kind: 'goal', action: 'edit', objective: 'preserve the public API',
  })
  assert.deepEqual(parseAuthorCommand('/goal pause'), { kind: 'goal', action: 'pause' })
  assert.deepEqual(parseAuthorCommand('/goal resume'), { kind: 'goal', action: 'resume' })
  assert.deepEqual(parseAuthorCommand('/goal clear'), { kind: 'goal', action: 'clear' })
  assert.equal(parseAuthorCommand('thinking high'), undefined)
  const badThinking = parseAuthorCommand('/thinking nope')
  assert.equal(badThinking?.kind, 'unsupported')
  assert.equal(parseAuthorCommand('/skills')?.kind, 'skills')
  assert.equal(parseAuthorCommand('/skill')?.kind, 'skills')
  assert.deepEqual(parseAuthorCommand('/new'), { kind: 'thread', action: 'new' })
  assert.deepEqual(parseAuthorCommand('/new abc123'), { kind: 'thread', action: 'new', id: 'abc123' })
  assert.deepEqual(parseAuthorCommand('/open abc123'), { kind: 'thread', action: 'open', id: 'abc123' })
  assert.deepEqual(parseAuthorCommand('/resume'), { kind: 'thread', action: 'resume' })
  assert.deepEqual(parseAuthorCommand('/fork'), { kind: 'thread', action: 'fork' })
  assert.equal(parseAuthorCommand('/always-approve')?.kind, 'exec_approval')
  assert.equal(parseAuthorCommand('/voice on')?.kind, 'voice')
  assert.equal(parseAuthorCommand('voice on'), undefined)
  assert.equal(parseAuthorCommand('review the auth middleware'), undefined)
  assert.equal(parseAuthorCommand('/diff')?.kind, 'diff')
  assert.deepEqual(parseAuthorCommand('/diff src/a.ts'), { kind: 'diff', path: 'src/a.ts' })
  assert.deepEqual(parseAuthorCommand('/voice off'), { kind: 'voice', mode: 'off' })
  assert.deepEqual(parseAuthorCommand('/review critical'), { kind: 'review', mode: 'since', severity: 'critical' })
  assert.deepEqual(parseAuthorCommand('/review all warnings'), { kind: 'review', mode: 'all', severity: 'warnings' })
  assert.equal(parseAuthorCommand('/checkpoint')?.kind, 'checkpoint')
  assert.equal(parseAuthorCommand('/status')?.kind, 'status')
  assert.equal(parseAuthorCommand('/doctor')?.kind, 'doctor')
  assert.deepEqual(parseAuthorCommand('/remote'), { kind: 'remote' })
  assert.deepEqual(parseAuthorCommand('/remote anywhere'), { kind: 'remote', anywhere: true })
  assert.deepEqual(parseAuthorCommand('/remote lan'), { kind: 'remote', lan: true })
  assert.deepEqual(parseAuthorCommand('/connect K7M2-9QWX'), { kind: 'site', offerCode: 'K7M2-9QWX' })
  assert.deepEqual(parseAuthorCommand('/connect linear'), { kind: 'work_connections', action: 'connect', provider: 'linear' })
  assert.deepEqual(parseAuthorCommand('/connect sentry'), { kind: 'work_connections', action: 'connect', provider: 'sentry' })
  assert.deepEqual(parseAuthorCommand('/connect vercel'), { kind: 'work_connections', action: 'connect', provider: 'vercel' })
  assert.deepEqual(parseAuthorCommand('/connections'), { kind: 'work_connections', action: 'status' })
  assert.deepEqual(parseAuthorCommand('/connections doctor'), { kind: 'work_connections', action: 'doctor', provider: 'linear' })
  assert.deepEqual(parseAuthorCommand('/connections doctor sentry'), { kind: 'work_connections', action: 'doctor', provider: 'sentry' })
  assert.deepEqual(parseAuthorCommand('/connections map linear ENG'), { kind: 'work_connections', action: 'map', provider: 'linear', team: 'ENG' })
  assert.deepEqual(parseAuthorCommand('/connections map sentry web'), { kind: 'work_connections', action: 'map', provider: 'sentry', team: 'web' })
  assert.deepEqual(parseAuthorCommand('/connections map vercel marketing'), { kind: 'work_connections', action: 'map', provider: 'vercel', team: 'marketing' })
  assert.deepEqual(parseAuthorCommand('/connections comment ENG-1 shipped'), {
    kind: 'work_connections',
    action: 'linear_comment_preview',
    provider: 'linear',
    issueIdentifier: 'ENG-1',
    destination: 'ENG-1',
    body: 'shipped',
  })
  assert.deepEqual(parseAuthorCommand('/connections slack-post #eng hello thread:1.2'), {
    kind: 'work_connections',
    action: 'slack_post_preview',
    provider: 'slack',
    channel: '#eng',
    destination: '#eng',
    body: 'hello',
    threadTs: '1.2',
  })
  assert.equal(parseAuthorCommand('/slack')?.kind, 'slack')
  assert.equal(parseAuthorCommand('/telegram')?.kind, 'telegram')
  assert.equal(parseAuthorCommand('/watch on')?.kind, 'watch')
  assert.equal(parseAuthorCommand('/dismiss hyp_1 won\'t-fix')?.kind, 'dismiss')
  assert.equal(parseAuthorCommand('implement hello.ts'), undefined)
  assert.equal(parseAuthorCommand('critique this change'), undefined)
  const unknown = parseAuthorCommand('/please-write-code')
  assert.equal(unknown?.kind, 'unsupported')
  if (unknown?.kind === 'unsupported') {
    assert.match(unknown.message, /Unknown command/)
    assert.match(unknown.message, /\/help/)
  }
})

test('aliases expand into command chains', () => {
  const chain = parseAuthorCommand('/rs', { rs: '/review+/repair' })
  assert.equal(chain?.kind, 'chain')
  if (chain?.kind === 'chain') {
    assert.deepEqual(chain.lines, ['/review', '/repair'])
  }
})

test('author help lists the picker and approval-gated runs', () => {
  const help = formatAuthorHelp()
  assert.match(help, /keep typing to match spelling/)
  assert.match(help, /\/review/)
  assert.match(help, /\/voice/)
  assert.match(help, /\/skills/)
  assert.match(help, /critique_run/)
  assert.match(help, /critique_task/)
  assert.match(help, /\/critique/)
  assert.match(help, /critique_cli/)
  assert.match(help, /\/checkpoint/)
  assert.match(help, /\/goal/)
  assert.match(help, /\/doctor/)
  assert.match(help, /\/remote/)
  assert.match(help, /\/connect/)
  assert.match(help, /\/connections/)
  assert.match(help, /\/slack/)
  assert.match(help, /\/dismiss/)
})
