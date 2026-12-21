import assert from 'node:assert/strict'
import test from 'node:test'

import { renameTsIdentifier } from './critique-code-ts-edit.ts'

test('renames identifier occurrences and leaves string literals unchanged', () => {
  const result = renameTsIdentifier({
    source: 'const foo = 1; console.log(foo); const label = "foo"',
    from: 'foo',
    to: 'bar',
  })
  assert.equal(result.ok, true)
  assert.equal(result.replacements, 2)
  assert.equal(result.source, 'const bar = 1; console.log(bar); const label = "foo"')
})

test('renames identifiers in import specifiers', () => {
  const result = renameTsIdentifier({
    source: "import { foo } from './x'",
    from: 'foo',
    to: 'bar',
  })
  assert.equal(result.ok, true)
  assert.equal(result.replacements, 1)
  assert.equal(result.source, "import { bar } from './x'")
})

test('invalid names return ok false', () => {
  const result = renameTsIdentifier({
    source: 'const foo = 1',
    from: 'foo',
    to: '123bar',
  })
  assert.equal(result.ok, false)
  assert.equal(result.replacements, 0)
  assert.equal(result.source, 'const foo = 1')
  assert.ok(result.error)
})
