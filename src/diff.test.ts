import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseUnifiedDiff } from './diff.ts'

test('parseUnifiedDiff parses hunks, line numbers, additions, deletions and metadata', () => {
  const patch = [
    'diff --git a/src/a.ts b/src/a.ts',
    'index 111..222 100644',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -10,4 +10,5 @@ function greet() {',
    ' const a = 1',
    '-const b = 2',
    '+const b = 20',
    '+const c = 3',
    ' return a + b',
    '\\ No newline at end of file',
    ''
  ].join('\n')

  const parsed = parseUnifiedDiff(patch)
  assert.equal(parsed.added, 2)
  assert.equal(parsed.deleted, 1)
  assert.equal(parsed.hunks.length, 1)
  assert.equal(parsed.hunks[0].header, '@@ -10,4 +10,5 @@ function greet() {')
  assert.deepEqual(parsed.hunks[0].lines, [
    { kind: 'ctx', oldLine: 10, newLine: 10, text: 'const a = 1' },
    { kind: 'del', oldLine: 11, newLine: null, text: 'const b = 2' },
    { kind: 'add', oldLine: null, newLine: 11, text: 'const b = 20' },
    { kind: 'add', oldLine: null, newLine: 12, text: 'const c = 3' },
    { kind: 'ctx', oldLine: 12, newLine: 13, text: 'return a + b' },
    { kind: 'meta', oldLine: null, newLine: null, text: '\\ No newline at end of file' }
  ])
})

test('parseUnifiedDiff handles empty patch', () => {
  assert.deepEqual(parseUnifiedDiff(''), { hunks: [], added: 0, deleted: 0 })
})
