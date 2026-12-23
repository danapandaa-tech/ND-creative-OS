import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openIsolatedDb } from '../lib/pilot/db/client.ts'
import * as repo from '../lib/pilot/db/repo.ts'
import { submitTurn } from '../lib/pilot/core/conversation.ts'
import { registerAccount, signIn, resolveSessionUser } from '../lib/pilot/auth/index.ts'
import { reserveAttempt } from '../lib/pilot/auth/limits.ts'
import { issuePasswordResetToken, finishDelivery, consumePasswordResetToken, countRecentResets } from '../lib/pilot/auth/password-reset.ts'
import { getUserBufferKey, setUserBufferKey } from '../lib/pilot/buffer/keys.ts'
import { makeUser, fakeModelConfig, startFakeModel } from './helpers.ts'

test('a registration rollback leaves no account and the connection still works', async t => {
  const db = openIsolatedDb(':memory:')
  t.after(() => db.close())
  const credentials = { email: 'fixture@example.invalid', password: randomUUID() }
  await assert.rejects(db.transaction(async tx => {
    await registerAccount(tx, credentials)
    throw new Error('simulated session failure')
  }), /simulated session failure/)
  assert.equal(await repo.getUserByEmail(db, credentials.email), null)
  const registered = await db.transaction(tx => registerAccount(tx, credentials))
  const session = await signIn(db, credentials)
  assert.ok(session.sessionId)
  assert.equal(await resolveSessionUser(db, session.sessionId), registered.userId)
})

test('attempt budgets are shared across case variants and isolated by action', async t => {
  const db = openIsolatedDb(':memory:')
  t.after(() => db.close())
  assert.ok(await reserveAttempt(db, 'signin', 'Me', 1, 15))
  assert.equal(await reserveAttempt(db, 'signin', 'me', 1, 15), false)
  assert.ok(await reserveAttempt(db, 'register', 'me', 1, 15))
})

test('failed reset delivery keeps the last working link and releases the delivery slot', async t => {
  const db = openIsolatedDb(':memory:')
  t.after(() => db.close())
  const user = await makeUser(db, 'recover@example.invalid')
  const old = await issuePasswordResetToken(db, user.id)
  const stage = await issuePasswordResetToken(db, user.id, true)
  assert.equal((await consumePasswordResetToken(db, stage.token)).ok, false)
  await finishDelivery(db, user.id, stage.token, false)
  assert.equal(await countRecentResets(db, user.id), 1)
  assert.ok((await consumePasswordResetToken(db, old.token)).ok)
})

test('a delivered replacement invalidates its predecessor and redeems once', async t => {
  const db = openIsolatedDb(':memory:')
  t.after(() => db.close())
  const user = await makeUser(db, 'reset@example.invalid')
  const old = await issuePasswordResetToken(db, user.id)
  const stage = await issuePasswordResetToken(db, user.id, true)
  await finishDelivery(db, user.id, stage.token, true)
  assert.equal((await consumePasswordResetToken(db, old.token)).ok, false)
  const results = await Promise.all([1,2].map(() => consumePasswordResetToken(db, stage.token)))
  assert.equal(results.filter(r => r.ok).length, 1)
})

test('Buffer key replacement is encrypted and remains account-specific', async t => {
  const db = openIsolatedDb(':memory:')
  t.after(() => db.close())
  process.env.PILOT_ADMIN_SECRET = randomUUID()
  const first = await makeUser(db, 'first@example.invalid')
  const second = await makeUser(db, 'second@example.invalid')
  const key = randomUUID()
  await setUserBufferKey(db, first.id, randomUUID())
  await setUserBufferKey(db, first.id, key)
  const row = await db.prepare('SELECT key_ciphertext FROM pilot_user_buffer_keys').get()
  assert.ok(!row.key_ciphertext.includes(key))
  assert.ok(await getUserBufferKey(db, first.id) === key)
  assert.equal(await getUserBufferKey(db, second.id), null)
})

test('first-turn overlap and lost-response replay create exactly one thread and action', async t => {
  const db = openIsolatedDb(':memory:')
  const fake = await startFakeModel()
  t.after(async () => { await fake.close(); await db.close() })
  const user = await makeUser(db, 'retry@example.invalid')
  const input = { userId: user.id, text: 'Help me start a newsletter', channel: 'web' as const,
    idempotencyKey: randomUUID(), modelConfig: fakeModelConfig(fake.baseUrl) }
  const results = await Promise.all([submitTurn(db, input), submitTurn(db, input)])
  assert.ok(results.some(r => r.ok))
  const replay = await submitTurn(db, input)
  assert.ok(replay.ok && replay.kind === 'model_turn' && replay.deduplicated)
  assert.equal((await submitTurn(db, {...input, text: 'different thought'})).ok, false)
  assert.equal(fake.calls.length, 1)
  assert.equal((await repo.listProjects(db, user.id)).length, 1)
  assert.equal((await repo.listConversations(db, user.id)).length, 1)
  assert.equal((await repo.listMessages(db, user.id, replay.conversationId)).length, 2)
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM next_actions').get()).n, 1)
})
