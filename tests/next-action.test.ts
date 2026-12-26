/** Finishing next actions, and finding them again after a new idea. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openIsolatedDb } from '../lib/pilot/db/client.ts'
import * as repo from '../lib/pilot/db/repo.ts'
import { getAccess } from '../lib/pilot/billing/access.ts'
import { markActionStatus, submitTurn } from '../lib/pilot/core/conversation.ts'
import { detectDirective } from '../lib/pilot/core/directives.ts'
import { fakeModelConfig, makeUser, startFakeModel } from './helpers.ts'

const step = (title: string) =>
  JSON.stringify({ interpretation: 'Read.', question: null, nextAction: { title, detail: null }, observedFacts: [] })

async function setup(t: any) {
  const db = openIsolatedDb(':memory:')
  t.after(() => db.close())
  const user = await makeUser(db, `${randomUUID()}@example.invalid`)
  /** One turn whose model answer proposes `title`. */
  const turn = async (title: string, conversationId: string | null = null, text = `About ${title}`) => {
    const fake = await startFakeModel({ reply: step(title) })
    try {
      const result = await submitTurn(db, {
        userId: user.id,
        text,
        channel: 'web',
        conversationId,
        modelConfig: fakeModelConfig(fake.baseUrl),
      })
      // Keeps created_at strictly increasing between turns.
      await new Promise((r) => setTimeout(r, 3))
      return { result, calls: fake.calls.length }
    } finally {
      await fake.close()
    }
  }
  const start = async (title: string) => {
    const { result } = await turn(title)
    assert.ok(result.ok && result.kind === 'model_turn')
    return result
  }
  const open = async () => (await repo.listOpenActions(db, user.id, null)).map((a) => a.title)
  return { db, userId: user.id, turn, start, open }
}

test('an action can be done, dropped and undone, only by its owner', async (t) => {
  const { db, userId, start, open } = await setup(t)
  const actionId = (await start('Send the invoice')).nextAction!.id
  const other = await makeUser(db, `${randomUUID()}@example.invalid`)

  assert.equal((await markActionStatus(db, { userId: other.id, actionId, status: 'done' })).ok, false)
  assert.deepEqual(await open(), ['Send the invoice'])

  assert.ok((await markActionStatus(db, { userId, actionId, status: 'done' })).ok)
  assert.deepEqual(await open(), [])
  assert.ok((await repo.getAction(db, userId, actionId))!.completedAt)

  assert.ok((await markActionStatus(db, { userId, actionId, status: 'proposed' })).ok)
  assert.deepEqual(await open(), ['Send the invoice'])
  assert.equal((await repo.getAction(db, userId, actionId))!.completedAt, null)

  assert.ok((await markActionStatus(db, { userId, actionId, status: 'discarded' })).ok)
  assert.deepEqual(await open(), [])
})

test('a smaller step replaces the big one, which does not come back when it is done', async (t) => {
  const { db, userId, start, turn, open } = await setup(t)
  const first = await start('Write the newsletter')
  const { result } = await turn('Open a blank page', first.conversationId)
  assert.ok(result.ok && result.kind === 'model_turn')
  assert.deepEqual(await open(), ['Open a blank page'])
  await markActionStatus(db, { userId, actionId: result.nextAction!.id, status: 'done' })
  assert.deepEqual(await open(), [])
})

test('a new idea does not hide the open action of another project', async (t) => {
  const { db, userId, start, turn, open } = await setup(t)
  const invoice = await start('Send the invoice')
  const podcast = await start('Name the podcast')
  assert.deepEqual(await open(), ['Name the podcast', 'Send the invoice'])

  await markActionStatus(db, { userId, actionId: podcast.nextAction!.id, status: 'done' })
  const { result, calls } = await turn('unused', podcast.conversationId, 'where was I?')
  assert.ok(result.ok && result.kind === 'directive')
  assert.equal(calls, 0)
  assert.equal(result.card!.nextAction, null)
  const project = await repo.getProject(db, userId, invoice.projectId!)
  assert.match(result.text, /Still open in .*: Send the invoice/)
  assert.equal(result.card!.openElsewhere!.projectName, project!.title)
})

test('saying "done" ticks the action off without a generation', async (t) => {
  const { db, userId, start, turn, open } = await setup(t)
  const { conversationId } = await start('Send the invoice')
  const used = (await getAccess(db, userId)).trial.used
  const { result, calls } = await turn('unused', conversationId, 'Done!!')
  assert.ok(result.ok && result.kind === 'directive' && result.directive === 'mark_done')
  assert.match(result.text, /Send the invoice/)
  assert.equal(calls, 0)
  assert.equal((await getAccess(db, userId)).trial.used, used)
  assert.deepEqual(await open(), [])

  const again = await turn('unused', conversationId, 'done')
  assert.ok(again.result.ok && again.result.kind === 'directive')
  assert.match(again.result.text, /no open next action/)
})

test('"done" only counts as the whole message', () => {
  for (const text of ['done', '/done', 'All done.', 'I did it!', 'finished it']) {
    assert.equal(detectDirective(text), 'mark_done', text)
  }
  for (const text of ['done with the draft, now what?', 'I want to be done', 'not done', 'how is it done']) {
    assert.equal(detectDirective(text), null, text)
  }
})
