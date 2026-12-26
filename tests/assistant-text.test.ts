import assert from 'node:assert/strict'
import { test } from 'node:test'
import { splitAssistantText } from '../lib/assistant-text.ts'
import { buildTurnMessages, composeAssistantText, type PromptContext } from '../lib/pilot/core/prompts.ts'

const nextAction = { title: 'Write one line', detail: 'Just the first.' }

test('a stored reply splits back into its words and its step, without labels', () => {
  const full = composeAssistantText({ interpretation: 'Here is a line.\n\nTry it.', question: 'Who is it for?', nextAction })
  assert.deepEqual(splitAssistantText(full), {
    body: 'Here is a line.\n\nTry it.\n\nWho is it for?',
    step: 'Write one line — Just the first.',
  })
  assert.deepEqual(splitAssistantText('Saved for later.'), { body: 'Saved for later.', step: null })
})

test('only a message inside a conversation is answered as a reply', () => {
  const ctx = { project: null, facts: [], openActions: [], history: [] } as PromptContext
  assert.doesNotMatch(buildTurnMessages(ctx, 'hello')[0].content, /mid-conversation/)
  const history = [{ role: 'user', content: 'a book' }, { role: 'assistant', content: 'ok' }] as PromptContext['history']
  assert.match(buildTurnMessages({ ...ctx, history }, 'how do I start?')[0].content, /mid-conversation/)
  // The first answer failed, but the person is still carrying on from it.
  assert.match(buildTurnMessages({ ...ctx, history: history.slice(0, 1) }, 'x')[0].content, /mid-conversation/)
  const reply = buildTurnMessages({ ...ctx, history }, 'x')[0].content
  assert.doesNotMatch(reply, /CONCISE interpretation|three unfinished projects/)
})
