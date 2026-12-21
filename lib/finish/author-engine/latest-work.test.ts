import assert from 'node:assert/strict'
import test from 'node:test'
import { LatestWork } from './latest-work.ts'

test('bursts process the current job and latest state without overlapping', async () => {
  const seen: number[] = []
  let release!: () => void
  const barrier = new Promise<void>((resolve) => { release = resolve })
  const queue = new LatestWork<number>(async (n) => { seen.push(n); if (n === 1) await barrier })
  const first = queue.schedule(1)
  await Promise.resolve()
  queue.schedule(2)
  const last = queue.schedule(3)
  release()
  await Promise.all([first, last])
  assert.deepEqual(seen, [1, 3])
  await queue.schedule(4)
  assert.deepEqual(seen, [1, 3, 4])
})
