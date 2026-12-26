import test from 'node:test'
import assert from 'node:assert/strict'
import { currentEnergy, energyFromWords, ENERGY_FRESH_MS } from '../lib/pilot/cognitive/energy.ts'
import { scoreSparkResponses } from '../lib/pilot/cognitive/spark.ts'
import { submitTurn } from '../lib/pilot/core/conversation.ts'
import * as repo from '../lib/pilot/db/repo.ts'
import { fakeModelConfig, makeUser, startFakeModel, tempStore } from './helpers.ts'

test('energy is read only when the person says it about themselves', () => {
  assert.equal(energyFromWords("I'm completely exhausted"), 'empty')
  assert.equal(energyFromWords('I’m really tired but want to post'), 'low')
  assert.equal(energyFromWords('feeling fired up today'), 'high')
  for (const text of ['My clients are exhausted', "I'm not tired", 'I retired last year', 'I feel unproductive', 'Launch plan']) {
    assert.equal(energyFromWords(text), null, text)
  }
})

test('a reading expires, and one account never sees another', async (t) => {
  const store = tempStore()
  t.after(store.dispose)
  const a = await makeUser(store.db, 'a@example.invalid')
  const b = await makeUser(store.db, 'b@example.invalid')
  const saved = await repo.saveEnergy(store.db, a.id, 'low', 'tap')
  assert.equal((await currentEnergy(store.db, a.id))?.level, 'low')
  assert.equal(await currentEnergy(store.db, b.id), null)
  const later = new Date(Date.parse(saved.updatedAt) + ENERGY_FRESH_MS + 1)
  assert.equal(await currentEnergy(store.db, a.id, later), null)
})

test('the brain dump request carries the step size and the quiz result', async (t) => {
  const store = tempStore()
  const model = await startFakeModel()
  t.after(async () => { await model.close(); store.dispose() })
  const user = await makeUser(store.db, 'c@example.invalid')
  const send = async (text: string) => {
    const result = await submitTurn(store.db, {
      userId: user.id, text, channel: 'web', modelConfig: fakeModelConfig(model.baseUrl),
    })
    assert.equal(result.ok, true)
    return JSON.stringify(model.calls.at(-1)!.messages)
  }
  const plain = await send('Plan the newsletter')
  assert.ok(!plain.includes('ENERGY TODAY') && !plain.includes('SPARK QUIZ'))

  await repo.saveEnergy(store.db, user.id, 'high', 'tap')
  await repo.saveSparkResult(store.db, user.id, scoreSparkResponses(Array(40).fill(3)))
  const high = await send('Plan the workshop')
  assert.match(high, /ninety minutes/)
  assert.match(high, /The Burning Spark/)

  // Saying it in the message changes the size of this very step.
  assert.match(await send("I'm exhausted, what about the workshop?"), /two minutes or less/)
  assert.equal((await repo.getEnergy(store.db, user.id))?.source, 'words')
})
