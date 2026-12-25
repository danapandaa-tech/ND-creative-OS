/** Scheduled posting. The publisher is a test double; nothing leaves the machine. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openIsolatedDb } from '../lib/pilot/db/client.ts'
import * as repo from '../lib/pilot/db/repo.ts'
import {
  escapeLinkedInText,
  getPublisher,
  linkedInAuthorUrn,
  type Publisher,
  type PublishOutcome,
} from '../lib/pilot/automation/composio.ts'
import { isAuthorizedCron } from '../lib/pilot/automation/cron-auth.ts'
import { MAX_FAILURES, runDueSchedules } from '../lib/pilot/automation/runner.ts'
import { addDays, changeSchedule, createSchedule, listRuns, listSchedules, takenDraftIds } from '../lib/pilot/automation/schedules.ts'
import type { AutomationChannel } from '../lib/pilot/automation/types.ts'
import { makeUser } from './helpers.ts'

const DAY1 = '2027-01-04'
const at = (day: string) => new Date(`${day}T09:20:00Z`)

async function setup(t: any) {
  const db = openIsolatedDb(':memory:')
  const before = process.env.PILOT_PUBLISHING_ENABLED
  process.env.PILOT_PUBLISHING_ENABLED = 'true'
  t.after(async () => {
    if (before === undefined) delete process.env.PILOT_PUBLISHING_ENABLED
    else process.env.PILOT_PUBLISHING_ENABLED = before
    await db.close()
  })
  const user = await makeUser(db, `${randomUUID()}@example.invalid`)
  const sent: { userId: string; text: string }[] = []
  const box = { outcome: { status: 'succeeded' } as PublishOutcome }
  const publisher: Publisher = {
    availableChannels: () => ['linkedin'],
    connections: async () => [{ channel: 'linkedin', connected: true }],
    connect: async () => 'https://example.invalid',
    disconnect: async () => {},
    removeUser: async () => {},
    publish: async ({ userId, text }) => {
      await new Promise((r) => setTimeout(r, 5))
      sent.push({ userId, text })
      return box.outcome
    },
  }
  const draft = async (body: string, channel: AutomationChannel = 'linkedin', userId = user.id) =>
    (await repo.createContentDraft(db, { userId, kind: 'social', channel, body, source: 'test' })).id
  const schedule = async (draftIds: string[], cadence = 'daily') => {
    const result = await createSchedule(
      db,
      user.id,
      { channel: 'linkedin', cadence, startOn: DAY1, draftIds },
      at(DAY1)
    )
    assert.ok(result.ok, JSON.stringify(result))
    return result.id
  }
  const run = (day: string) => runDueSchedules(db, publisher, { now: at(day) })
  const only = async () => (await listSchedules(db, user.id))[0]
  return { db, userId: user.id, sent, box, publisher, draft, schedule, run, only }
}

test('a daily schedule posts its drafts in order, then finishes', async (t) => {
  const s = await setup(t)
  await s.schedule([await s.draft('one'), await s.draft('two')])
  await s.run(DAY1)
  assert.equal((await s.only()).nextRunOn, addDays(DAY1, 1))
  await s.run(addDays(DAY1, 1))
  await s.run(addDays(DAY1, 2))
  assert.deepEqual(s.sent.map((p) => p.text), ['one', 'two'])
  assert.equal((await s.only()).status, 'completed')
  assert.deepEqual((await listRuns(s.db, s.userId)).map((r) => r.status), ['succeeded', 'succeeded'])
})

test('duplicate and overlapping cron deliveries post once', async (t) => {
  const s = await setup(t)
  await s.schedule([await s.draft('one'), await s.draft('two')])
  await Promise.all([s.run(DAY1), s.run(DAY1), s.run(DAY1)])
  await s.run(DAY1)
  assert.equal(s.sent.length, 1)
})

test('a clean failure is surfaced and retried next slot, then pauses after repeated failures', async (t) => {
  const s = await setup(t)
  const id = await s.schedule([await s.draft('one')])
  s.box.outcome = { status: 'failed', error: 'token expired' }
  await s.run(DAY1)
  assert.equal((await s.only()).lastError, 'token expired')
  assert.equal((await s.only()).status, 'active')
  for (let i = 1; i < MAX_FAILURES; i += 1) await s.run(addDays(DAY1, i))
  assert.equal((await s.only()).status, 'paused')
  await s.run(addDays(DAY1, MAX_FAILURES))
  assert.equal(s.sent.length, MAX_FAILURES)

  s.box.outcome = { status: 'succeeded' }
  const later = addDays(DAY1, 10)
  assert.ok((await changeSchedule(s.db, s.userId, id, 'resume', at(later))).ok)
  await s.run(later)
  assert.equal((await s.only()).status, 'completed')
  assert.equal((await s.only()).lastError, null)
})

test('an unconfirmed post is never sent again, and cannot be rescheduled', async (t) => {
  const s = await setup(t)
  const first = await s.draft('one')
  await s.schedule([first, await s.draft('two')])
  s.box.outcome = { status: 'unknown', error: 'timed out' }
  await s.run(DAY1)
  assert.match((await s.only()).lastError!, /may or may not have been posted/)
  s.box.outcome = { status: 'succeeded' }
  await s.run(addDays(DAY1, 1))
  assert.deepEqual(s.sent.map((p) => p.text), ['one', 'two'])
  const again = await createSchedule(
    s.db,
    s.userId,
    { channel: 'linkedin', cadence: 'once', startOn: DAY1, draftIds: [first] },
    at(DAY1)
  )
  assert.equal(again.ok, false)
  assert.ok((await takenDraftIds(s.db, s.userId)).includes(first))
})

test('a run whose process died is reported as unknown, not repeated', async (t) => {
  const s = await setup(t)
  await s.schedule([await s.draft('one')])
  const dying: Publisher = { ...s.publisher, publish: () => new Promise(() => {}) }
  void runDueSchedules(s.db, dying, { now: at(DAY1) })
  await new Promise((r) => setTimeout(r, 30))
  assert.equal((await listRuns(s.db, s.userId))[0].status, 'running')
  await s.run(addDays(DAY1, 1))
  assert.equal(s.sent.length, 0)
  assert.equal((await listRuns(s.db, s.userId))[0].status, 'unknown')
})

test('missed days are recorded, not posted in a burst, and weekly keeps its weekday', async (t) => {
  const s = await setup(t)
  await s.schedule([await s.draft('one'), await s.draft('two')], 'weekly')
  await s.run(addDays(DAY1, 3))
  assert.equal(s.sent.length, 0)
  assert.equal((await listRuns(s.db, s.userId))[0].status, 'missed')
  assert.equal((await s.only()).nextRunOn, addDays(DAY1, 7))
  await s.run(addDays(DAY1, 7))
  assert.equal(s.sent.length, 1)
})

test('a missed one-off waits for its owner instead of posting late', async (t) => {
  const s = await setup(t)
  const id = await s.schedule([await s.draft('one')], 'once')
  await s.run(addDays(DAY1, 1))
  assert.equal((await s.only()).status, 'paused')
  assert.equal(s.sent.length, 0)
  await changeSchedule(s.db, s.userId, id, 'resume', at(addDays(DAY1, 1)))
  await s.run(addDays(DAY1, 1))
  assert.equal(s.sent.length, 1)
  assert.equal((await s.only()).status, 'completed')
})

test('nothing runs while publishing is off or Composio is not configured', async (t) => {
  const s = await setup(t)
  await s.schedule([await s.draft('one')])
  process.env.PILOT_PUBLISHING_ENABLED = 'false'
  assert.deepEqual(await s.run(DAY1), { skipped: 'publishing_disabled' })
  process.env.PILOT_PUBLISHING_ENABLED = 'true'
  assert.deepEqual(await runDueSchedules(s.db, null, { now: at(DAY1) }), { skipped: 'not_configured' })
  assert.equal(s.sent.length, 0)
  assert.equal((await s.only()).nextRunOn, DAY1)
})

test('paused, deleted and discarded items are not posted', async (t) => {
  const s = await setup(t)
  const paused = await s.schedule([await s.draft('paused')])
  const deleted = await s.schedule([await s.draft('deleted')])
  const binned = await s.draft('binned')
  await s.schedule([binned, await s.draft('kept')])
  await changeSchedule(s.db, s.userId, paused, 'pause', at(DAY1))
  await changeSchedule(s.db, s.userId, deleted, 'delete', at(DAY1))
  await repo.deleteContentDraft(s.db, s.userId, binned)
  await s.run(DAY1)
  assert.deepEqual(s.sent.map((p) => p.text), ['kept'])
})

test('schedules are private, and only valid drafts are accepted', async (t) => {
  const s = await setup(t)
  const other = await makeUser(s.db, 'other@example.invalid')
  const mine = await s.draft('mine')
  const id = await s.schedule([mine])
  assert.deepEqual(await listSchedules(s.db, other.id), [])
  assert.deepEqual(await listRuns(s.db, other.id), [])
  const stolen = await changeSchedule(s.db, other.id, id, 'delete')
  assert.ok(!stolen.ok && stolen.status === 404)

  const refuse = async (over: Record<string, unknown>) =>
    assert.equal(
      (await createSchedule(s.db, s.userId, { channel: 'linkedin', cadence: 'daily', startOn: DAY1, ...over }, at(DAY1))).ok,
      false,
      JSON.stringify(over)
    )
  await refuse({ draftIds: [mine] }) // already queued
  await refuse({ draftIds: [await s.draft('theirs', 'linkedin', other.id)] })
  await refuse({ draftIds: [await s.draft('wrong channel', 'twitter')] })
  await refuse({ draftIds: [await s.draft('x'.repeat(281), 'twitter')], channel: 'twitter' })
  const good = await s.draft('good')
  await refuse({ draftIds: [] })
  await refuse({ draftIds: [good], startOn: '2027-02-30' })
  await refuse({ draftIds: [good], startOn: addDays(DAY1, -1) })
  await refuse({ draftIds: [good], cadence: 'hourly' })
  await refuse({ draftIds: [good], channel: 'instagram' })
})

test('one account failing hard does not stop the others', async (t) => {
  const s = await setup(t)
  await s.schedule([await s.draft('one')])
  await s.schedule([await s.draft('two')])
  const flaky: Publisher = {
    ...s.publisher,
    publish: async (input) => {
      if (input.text === 'one') throw new Error('boom')
      return s.publisher.publish(input)
    },
  }
  const summary = await runDueSchedules(s.db, flaky, { now: at(DAY1) })
  assert.ok(summary.skipped === null && summary.succeeded === 1 && summary.unknown === 1)
})

test('the cron route accepts only the exact bearer secret, and nobody when it is unset', (t) => {
  const before = process.env.CRON_SECRET
  t.after(() => {
    if (before === undefined) delete process.env.CRON_SECRET
    else process.env.CRON_SECRET = before
  })
  const secret = randomUUID()
  process.env.CRON_SECRET = secret
  assert.ok(isAuthorizedCron(`Bearer ${secret}`))
  for (const header of [null, '', secret, 'Bearer ', `Bearer ${secret}x`]) assert.equal(isAuthorizedCron(header), false)
  delete process.env.CRON_SECRET
  assert.equal(isAuthorizedCron('Bearer undefined'), false)
})

test('Composio stays off without a key, and LinkedIn text and ids are prepared correctly', (t) => {
  const before = process.env.COMPOSIO_API_KEY
  t.after(() => {
    if (before !== undefined) process.env.COMPOSIO_API_KEY = before
  })
  delete process.env.COMPOSIO_API_KEY
  assert.equal(getPublisher(), null)
  assert.equal(escapeLinkedInText('Ship it (today) #focus # 1_a'), 'Ship it \\(today\\) #focus \\# 1\\_a')
  assert.equal(linkedInAuthorUrn({ response_dict: { author_id: 'urn:li:person:a' } }), 'urn:li:person:a')
  assert.equal(linkedInAuthorUrn({ sub: 'abc' }), 'urn:li:person:abc')
  assert.equal(linkedInAuthorUrn({ name: 'No id' }), null)
})
