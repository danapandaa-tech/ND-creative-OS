/** Trial, credit and premium rules, exercised through the real generators. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openIsolatedDb, type Db } from '../lib/pilot/db/client.ts'
import * as repo from '../lib/pilot/db/repo.ts'
import {
  TRIAL_GENERATIONS,
  authorizeGeneration,
  getAccess,
  reserveGeneration,
  settleGeneration,
} from '../lib/pilot/billing/access.ts'
import { consumeCredit, getEntitlement, grantCredits, grantPremium } from '../lib/pilot/billing/entitlements.ts'
import { submitTurn } from '../lib/pilot/core/conversation.ts'
import { generateDrafts, listDrafts } from '../lib/pilot/core/drafts.ts'
import { deadModelConfig, fakeModelConfig, makeUser, startFakeModel, type FakeModelOptions } from './helpers.ts'

const DAY = 86_400_000
const DRAFT = JSON.stringify({ drafts: [{ channel: 'linkedin', hook: null, body: 'A real draft.', hashtags: [] }] })

async function setup(t: any, opts: FakeModelOptions = {}) {
  const db = openIsolatedDb(':memory:')
  const fake = await startFakeModel(opts)
  t.after(async () => {
    await fake.close()
    await db.close()
  })
  const user = await makeUser(db, `${randomUUID()}@example.invalid`)
  const say = (over = {}) =>
    submitTurn(db, {
      userId: user.id,
      text: 'Help me start a newsletter',
      channel: 'web',
      modelConfig: fakeModelConfig(fake.baseUrl),
      ...over,
    })
  return { db, fake, userId: user.id, say }
}

/** Record successful generations without a model call. */
async function spend(db: Db, userId: string, count: number, at = new Date()) {
  for (let i = 0; i < count; i += 1) {
    await db.transaction(async (tx) => {
      const grant = await authorizeGeneration(tx, userId, at)
      assert.ok(grant.ok)
      const runId = randomUUID()
      await reserveGeneration(tx, { userId, runId, source: grant.source, holdMs: 60_000 }, at)
      await settleGeneration(tx, userId, runId, at)
    })
  }
}

test('the clock starts at the first success, and turns and drafts share one allowance', async (t) => {
  const { db, userId, say } = await setup(t)
  assert.equal((await getAccess(db, userId)).trial.startedAt, null)
  assert.ok((await say()).ok)

  const writer = await startFakeModel({ reply: DRAFT })
  t.after(() => writer.close())
  const drafts = await generateDrafts(db, {
    userId,
    kind: 'social',
    channels: ['linkedin'],
    modelConfig: fakeModelConfig(writer.baseUrl),
  })
  assert.ok(drafts.ok)

  const { trial } = await getAccess(db, userId)
  assert.equal(trial.used, 2)
  assert.equal(Date.parse(trial.endsAt!) - Date.parse(trial.startedAt!), 5 * DAY)
})

test('the sixteenth generation is refused before the model, but the thought is saved', async (t) => {
  const { db, fake, userId, say } = await setup(t)
  await spend(db, userId, TRIAL_GENERATIONS)
  const refused = await say()
  assert.ok(!refused.ok && refused.kind === 'trial_ended' && refused.reason === 'trial_used')
  assert.equal(fake.calls.length, 0)
  const saved = await repo.listMessages(db, userId, refused.conversationId!)
  assert.deepEqual(saved.map((m) => [m.role, m.content]), [['user', 'Help me start a newsletter']])
})

test('a thought saved after the trial is answered on retry, without being stored twice', async (t) => {
  const { db, fake, userId, say } = await setup(t)
  await spend(db, userId, TRIAL_GENERATIONS)
  const idempotencyKey = randomUUID()
  const first = await say({ idempotencyKey })
  const again = await say({ idempotencyKey })
  assert.ok(!first.ok && first.kind === 'trial_ended' && !again.ok && again.kind === 'trial_ended')
  assert.equal(again.conversationId, first.conversationId)
  assert.equal((await repo.listProjects(db, userId)).length, 1)
  const reused = await say({ idempotencyKey, text: 'Something else' })
  assert.equal(!reused.ok && reused.kind, 'invalid_input')

  await grantCredits(db, userId, 1)
  const answered = await say({ idempotencyKey, conversationId: first.conversationId })
  assert.ok(answered.ok && answered.kind === 'model_turn')
  assert.equal(fake.calls.length, 1)
  const roles = (await repo.listMessages(db, userId, first.conversationId!)).map((m) => m.role)
  assert.deepEqual(roles, ['user', 'assistant'])
  assert.equal((await getEntitlement(db, userId)).credits, 0)
})

test('a refused thought cannot be saved into another account', async (t) => {
  const { db, userId, say } = await setup(t)
  const other = await makeUser(db, `${randomUUID()}@example.invalid`)
  const theirs = await repo.createConversation(db, { userId: other.id, projectId: null, channel: 'web', title: 'Private' })
  await spend(db, userId, TRIAL_GENERATIONS)
  const refused = await say({ conversationId: theirs.id })
  assert.equal(!refused.ok && refused.kind, 'not_found')
  assert.equal((await repo.listMessages(db, other.id, theirs.id)).length, 0)
})

test('the trial expires five days in, and saved work stays readable', async (t) => {
  const { db, fake, userId, say } = await setup(t)
  const first = await say()
  assert.ok(first.ok && first.kind === 'model_turn')
  await repo.createContentDraft(db, { userId, kind: 'social', channel: 'linkedin', body: 'Kept', source: 'test' })
  const backdate = (ms: number) =>
    db.prepare('UPDATE pilot_generation_charges SET settled_at = ?').run(new Date(Date.now() - ms).toISOString())

  await backdate(5 * DAY - 60_000)
  assert.equal((await getAccess(db, userId)).source, 'trial')
  await backdate(5 * DAY)
  const refused = await say()
  assert.ok(!refused.ok && refused.kind === 'trial_ended' && refused.reason === 'trial_expired')
  const refusedDrafts = await generateDrafts(db, {
    userId,
    kind: 'social',
    channels: ['linkedin'],
    modelConfig: fakeModelConfig(fake.baseUrl),
  })
  assert.equal(!refusedDrafts.ok && refusedDrafts.kind, 'trial_ended')
  assert.equal(fake.calls.length, 1)

  assert.equal((await repo.listMessages(db, userId, first.conversationId)).length, 2)
  assert.equal((await listDrafts(db, userId)).length, 1)
  const card = await say({ text: 'where was I?' })
  assert.ok(card.ok && card.kind === 'directive')
})

test('unreachable and malformed answers are free, for the trial and for credits', async (t) => {
  const { db, userId, say } = await setup(t, { malformed: true })
  assert.equal((await say()).ok, false)
  assert.equal((await say({ modelConfig: deadModelConfig() })).ok, false)
  let access = await getAccess(db, userId)
  assert.equal(access.trial.used, 0)
  assert.equal(access.trial.startedAt, null)

  await spend(db, userId, TRIAL_GENERATIONS)
  await grantCredits(db, userId, 1)
  assert.equal((await say()).ok, false)
  access = await getAccess(db, userId)
  assert.equal(access.credits, 1)
  assert.equal(access.source, 'credit')
})

test('retrying a failed request charges once, and replaying a success is free', async (t) => {
  const { db, userId, say } = await setup(t)
  const idempotencyKey = randomUUID()
  assert.equal((await say({ idempotencyKey, modelConfig: deadModelConfig() })).ok, false)
  assert.ok((await say({ idempotencyKey })).ok)
  await spend(db, userId, TRIAL_GENERATIONS - 1)
  const replay = await say({ idempotencyKey })
  assert.ok(replay.ok && replay.kind === 'model_turn' && replay.deduplicated)
  assert.equal((await getAccess(db, userId)).trial.used, TRIAL_GENERATIONS)
})

test('credits carry on past the trial, one per success, and never go negative', async (t) => {
  const { db, userId, say } = await setup(t)
  await grantCredits(db, userId, 2)
  assert.ok((await say()).ok)
  assert.equal((await getEntitlement(db, userId)).credits, 2, 'the free allowance is spent first')
  await spend(db, userId, TRIAL_GENERATIONS - 1)

  assert.ok((await say()).ok)
  assert.ok((await say()).ok)
  assert.equal((await getEntitlement(db, userId)).credits, 0)
  assert.equal((await say()).ok, false)
  assert.equal(await consumeCredit(db, userId), false)
  assert.equal((await getEntitlement(db, userId)).credits, 0)
})

test('parallel requests cannot overspend the last credit or the last trial slot', async (t) => {
  const { db, fake, userId, say } = await setup(t)
  await spend(db, userId, TRIAL_GENERATIONS - 1)
  const trial = await Promise.all(Array.from({ length: 5 }, () => say()))
  assert.equal(trial.filter((r) => r.ok).length, 1)
  await grantCredits(db, userId, 1)
  const credit = await Promise.all(Array.from({ length: 5 }, () => say()))
  assert.equal(credit.filter((r) => r.ok).length, 1)
  assert.equal(fake.calls.length, 2)
  assert.equal((await getEntitlement(db, userId)).credits, 0)
})

test('a slot held by a process that died is freed when its hold expires', async (t) => {
  const { db, userId } = await setup(t)
  await spend(db, userId, TRIAL_GENERATIONS - 1)
  const now = new Date()
  await db.transaction((tx) =>
    reserveGeneration(tx, { userId, runId: randomUUID(), source: 'trial', holdMs: 60_000 }, now)
  )
  assert.equal((await getAccess(db, userId, now)).source, null)
  assert.equal((await getAccess(db, userId, new Date(now.getTime() + 60_001))).source, 'trial')
})

test('premium is unlimited and spends no credits', async (t) => {
  const { db, userId, say } = await setup(t)
  await spend(db, userId, TRIAL_GENERATIONS)
  await grantCredits(db, userId, 3)
  await grantPremium(db, userId)
  assert.ok((await say()).ok)
  const access = await getAccess(db, userId)
  assert.equal(access.source, 'premium')
  assert.equal(access.credits, 3)
})
