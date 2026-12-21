import assert from 'node:assert/strict'
import test from 'node:test'

import { ProofBudgetPool } from './proof-budget-pool.ts'

const focused = { demand_units: 8, floor_units: 8 }

test('reservations never exceed what a Hypothesis can spend', async () => {
  const pool = new ProofBudgetPool(100, [{ demand_units: 3, floor_units: 3 }, focused])
  assert.equal(await pool.reserve(0), 3)
  assert.equal(await pool.reserve(1), 8)
})

test('a request below its floor waits for returned units while others hold reservations', async () => {
  const pool = new ProofBudgetPool(12, [focused, focused])
  const first = await pool.reserve(0)
  assert.equal(first, 8)
  let second: number | undefined
  const pending = pool.reserve(1).then((units) => { second = units })
  await Promise.resolve()
  assert.equal(second, undefined, 'only 4 units remain, below the 8-unit floor')
  pool.settle(first, 2)
  await pending
  assert.equal(second, 8)
  assert.equal(pool.spent_units, 2)
})

test('a request takes what is left when nothing else can return budget', async () => {
  const pool = new ProofBudgetPool(5, [focused])
  assert.equal(await pool.reserve(0), 5)
})

test('waiting requests are served in risk order', async () => {
  const pool = new ProofBudgetPool(8, [focused, { demand_units: 3, floor_units: 3 }, focused])
  const first = await pool.reserve(0)
  const grants: Array<[number, number]> = []
  const later = pool.reserve(2).then((units) => { grants.push([2, units]); return units })
  const sooner = pool.reserve(1).then((units) => { grants.push([1, units]); return units })
  pool.settle(first, 0)
  const second = await sooner
  assert.deepEqual(grants, [[1, 3]], 'the riskier request is served first; 5 units are below the next floor')
  pool.settle(second, 0)
  await later
  assert.deepEqual(grants, [[1, 3], [2, 8]])
})

test('greedy mode offers every remaining unit', async () => {
  const pool = new ProofBudgetPool(7, [focused, focused], { greedy: true })
  const first = await pool.reserve(0)
  assert.equal(first, 7)
  pool.settle(first, 3)
  assert.equal(await pool.reserve(1), 4)
  assert.equal(pool.remaining_units, 4)
})

test('settlements outside the reservation are rejected', () => {
  const pool = new ProofBudgetPool(8, [focused])
  assert.throws(() => pool.settle(4, 5), /outside/)
})
