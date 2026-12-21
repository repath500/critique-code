import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { createComposer } from '../../packages/critique-code/src/composer.ts'
import { authorDiff } from './critique-code-tui-diff.ts'
import { terminalWidth } from './critique-code-tui-width.ts'

function fixture() {
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true, isRaw: false,
    setRawMode(on: boolean) { this.isRaw = on },
  })
  const stderr = Object.assign(new PassThrough(), { columns: 60, rows: 14 })
  const frames: string[] = []
  stderr.on('data', data => frames.push(data.toString()))
  const history: string[] = []
  const steered: string[] = []
  const composer = createComposer({
    stdin: stdin as unknown as NodeJS.ReadStream,
    stderr: stderr as unknown as NodeJS.WriteStream,
    history, save() {},
  })
  composer.configure({
    cwd: process.cwd(),
    commands: [{ value: '/review', label: 'Review', description: 'Check the patch' }],
    status: () => ({ model: 'test/model', thinking: 'low', color: false, thread: 'default' }),
    steer: async text => { steered.push(text); return true },
  })
  return { stdin, stderr, frames, history, steered, composer }
}

test('editor handles split bracketed paste, multiline drafts, explicit completion and EOF', async t => {
  const { stdin, frames, composer, history } = fixture()
  t.after(composer.close)
  const prompt = composer.readLine()
  stdin.write('\x1b[20')
  stdin.write('0~first\r\nnext\x1b[201~')
  stdin.write('\nend\r')
  assert.equal(await prompt, 'first\nnext\nend')
  const raw = composer.readLine()
  stdin.write('/rev\r')
  assert.equal(await raw, '/rev')
  const completed = composer.readLine()
  stdin.write('/rev')
  await setImmediate()
  assert.match(frames.at(-1)!, /Check the patch/)
  stdin.write('\t\r')
  assert.equal(await completed, '/review')
  assert.equal(history[0], '/review')
  const end = composer.readLine()
  stdin.write('\x04')
  assert.equal(await end, undefined)
  assert.equal(stdin.isRaw, false)
  assert.equal(stdin.listenerCount('data'), 0)
  assert.doesNotMatch(frames.join(''), /\x1b_/)
})

test('queued prompts stay separate from dialog answers and steering', async t => {
  const { stdin, frames, composer, history, steered } = fixture()
  t.after(composer.close)
  let interrupted = 0
  composer.onInterrupt(() => { interrupted++ })
  composer.pause({ interruptible: true })
  stdin.write('follow-up\r')
  await setImmediate()
  assert.match(frames.at(-1)!, /1 queued/)
  stdin.write('\x02 revised\r')
  composer.pause()
  const modal = composer.readLine()
  stdin.write('answer\r')
  assert.equal(await modal, 'answer')
  composer.resume()
  stdin.write('focus here\x07')
  await setImmediate()
  assert.deepEqual(steered, ['focus here'])
  stdin.write('draft\x03')
  assert.equal(interrupted, 1)
  composer.resume()
  assert.equal(await composer.readLine(), 'follow-up revised')
  const continuation = composer.readLine()
  stdin.write(' preserved\r')
  assert.equal(await continuation, 'draft preserved')
  assert.ok(!history.includes('answer'))
})

test('stream frames coalesce, respect a narrow resized terminal and restore raw mode', async t => {
  const { stdin, stderr, frames, composer } = fixture()
  t.after(composer.close)
  composer.pause({ interruptible: true })
  stderr.columns = 26
  stderr.rows = 5
  stderr.emit('resize')
  stdin.write('日本語')
  for (let i = 0; i < 80; i++) composer.write('\r\x1b[2KLoading ' + i)
  await setImmediate()
  assert.equal(frames.filter(frame => frame.includes('Loading')).length, 1)
  assert.match(frames.at(-1)!, /Loading 79/)
  for (const line of frames.at(-1)!.split('\n')) assert.ok(terminalWidth(line) < 26, line)
  composer.close()
  assert.equal(stdin.isRaw, false)
  assert.equal(stderr.listenerCount('resize'), 0)
  assert.match(frames.at(-1)!, /\x1b\[\?2004l/)
})

test('diff shows both sides of a reversed staged patch and strips terminal controls', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'cc-diff-'))
  t.after(() => rmSync(cwd, { force: true, recursive: true }))
  const git = (...args: string[]) => execFileSync('git', args, { cwd })
  git('init', '-q')
  const path = join(cwd, 'sample.ts')
  writeFileSync(path, 'original\n')
  git('add', 'sample.ts')
  git('-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'initial')
  writeFileSync(path, 'edited\x1b[2J\n')
  git('add', 'sample.ts')
  writeFileSync(path, 'original\n')
  const diff = await authorDiff(cwd, 'sample.ts', false)
  assert.match(diff, /Staged.*\+edited.*Unstaged.*-edited.*\+original/s)
  assert.doesNotMatch(diff, /\x1b/)
  assert.match(await authorDiff(cwd, 'missing.ts', false), /No staged/)
})

test('searching history preserves a draft on cancel and never runs the selected command', async t => {
  const { stdin, frames, composer, history } = fixture()
  t.after(composer.close)
  history.push('/review all', '/diff src/index.ts')
  const prompt = composer.readLine()
  stdin.write('draft\x12index')
  await setImmediate()
  assert.match(frames.at(-1)!, /History.*index/)
  stdin.write('\x03\r')
  assert.equal(await prompt, 'draft')
  const recalled = composer.readLine()
  stdin.write('\x12review\r edited\r')
  assert.equal(await recalled, '/review all edited')
})
