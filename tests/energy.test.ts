import test from 'node:test'
import assert from 'node:assert/strict'
import { currentEnergy, energyFromWords, ENERGY_FRESH_MS } from '../lib/pilot/cognitive/energy.ts'
import { scoreSparkResponses } from '../lib/pilot/cognitive/spark.ts'
import { submitTurn } from '../lib/pilot/core/conversation.ts'
import { generateDrafts } from '../lib/pilot/core/drafts.ts'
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
  assert.ok(!plain.includes('ENERGY TODAY') && !plain.includes('HOW THEY LIKE TO WORK'))

  await repo.saveEnergy(store.db, user.id, 'high', 'tap')
  await repo.saveSparkResult(store.db, user.id, scoreSparkResponses(Array(40).fill(3)))
  const high = await send('Plan the workshop')
  assert.match(high, /ninety minutes/)
  assert.match(high, /HOW THEY LIKE TO WORK: Pick one thread/)

  // Saying it in the message changes the size of this very step.
  assert.match(await send("I'm exhausted, what about the workshop?"), /two minutes or less/)
  assert.equal((await repo.getEnergy(store.db, user.id))?.source, 'words')
})

test('posts and offers get shorter on a low day, and never carry the quiz', async (t) => {
  const store = tempStore()
  const model = await startFakeModel()
  t.after(async () => { await model.close(); store.dispose() })
  const user = await makeUser(store.db, 'd@example.invalid')
  const modelConfig = fakeModelConfig(model.baseUrl)
  await submitTurn(store.db, { userId: user.id, text: 'Plan the newsletter', channel: 'web', modelConfig })
  await repo.saveSparkResult(store.db, user.id, scoreSparkResponses(Array(40).fill(3)))
  const ask = async (kind: 'social' | 'offer') => {
    await generateDrafts(store.db, { userId: user.id, kind, channels: [kind === 'social' ? 'linkedin' : 'gumroad'], modelConfig })
    return JSON.stringify(model.calls.at(-1)!.messages)
  }
  const plain = await ask('social')
  assert.ok(!plain.includes('SIZE FOR TODAY') && !plain.includes('HOW THEY LIKE TO WORK'))
  await repo.saveEnergy(store.db, user.id, 'empty', 'tap')
  assert.match(await ask('social'), /SIZE FOR TODAY: Keep each body under 30 words/)
  assert.match(await ask('offer'), /two features and one package/)
  await repo.saveEnergy(store.db, user.id, 'high', 'tap')
  assert.ok(!(await ask('offer')).includes('SIZE FOR TODAY'))
})
