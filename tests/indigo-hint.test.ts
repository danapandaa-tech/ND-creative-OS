import test from 'node:test'
import assert from 'node:assert/strict'
import { parseIndigoHint } from '../lib/indigo-hint.ts'

test('only the two agreed suggestions are accepted, and nothing else is read', () => {
  assert.equal(parseIndigoHint('#indigo=1&hint=brain_dump'), 'brain_dump')
  assert.equal(parseIndigoHint('#indigo=1&hint=focus_block&state=overwhelmed'), 'focus_block')
  for (const hash of ['', '#', '#hint=brain_dump', '#indigo=2&hint=brain_dump', '#indigo=1&hint=overwhelmed', '#indigo=1']) {
    assert.equal(parseIndigoHint(hash), null, hash)
  }
})
