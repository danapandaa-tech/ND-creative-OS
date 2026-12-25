/**
 * Account export and deletion.
 *
 * The fixtures are built from the live schema: every table with a user_id gets a
 * row for two people, so adding a table without covering it here fails the suite.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { ACCOUNT_TABLES, deleteAccount, exportAccount } from '../lib/pilot/account/data.ts'
import type { Publisher } from '../lib/pilot/automation/composio.ts'
import { openIsolatedDb, type Db } from '../lib/pilot/db/client.ts'
import * as repo from '../lib/pilot/db/repo.ts'
import { makeUser } from './helpers.ts'

const PASSWORD = 'test-password-123' // set by makeUser
/** Credentials, by column. sessions.id is the cookie value. */
const isSecret = (table: string, column: string) =>
  /hash|cipher|secret|password/.test(column) || (table === 'sessions' && column === 'id')

async function schema(db: Db) {
  const tables = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY rowid").all()
  return Promise.all(
    tables.map(async ({ name }) => ({
      name: name as string,
      columns: await db.prepare(`PRAGMA table_info(${name})`).all(),
      links: await db.prepare(`PRAGMA foreign_key_list(${name})`).all(),
    }))
  )
}

const cell = (userId: string, table: string, column: string) => `${userId}/${table}/${column}`

/** One row in every table that belongs to a user, each text cell naming its owner. */
async function fill(db: Db, userId: string) {
  for (const { name, columns, links } of await schema(db)) {
    if (!columns.some((c) => c.name === 'user_id')) continue
    const values = columns.map((c) => {
      if (c.name === 'user_id') return userId
      const link = links.find((l) => l.from === c.name)
      if (link) return cell(userId, link.table, 'id')
      return c.type === 'INTEGER' ? 1 : cell(userId, name, c.name)
    })
    await db
      .prepare(`INSERT INTO ${name} (${columns.map((c) => c.name)}) VALUES (${columns.map(() => '?')})`)
      .run(...values)
  }
}

async function dump(db: Db) {
  const all: Record<string, any[]> = {}
  for (const { name } of await schema(db)) all[name] = await db.prepare(`SELECT * FROM ${name}`).all()
  return all
}

function fakePublisher(removeUser: Publisher['removeUser']): Publisher {
  const unused = () => assert.fail('not expected')
  return { availableChannels: () => [], connections: unused, connect: unused, disconnect: unused, publish: unused, removeUser }
}

async function setup(t: any) {
  const db = openIsolatedDb(':memory:')
  t.after(() => db.close())
  const ana = await makeUser(db, 'ana@example.invalid')
  const ben = await makeUser(db, 'ben@example.invalid')
  await fill(db, ana.id)
  await fill(db, ben.id)
  const extra = db.prepare(
    `INSERT INTO telegram_outbox (id, user_id, chat_id, body, purpose, gateway, created_at) VALUES (?, NULL, ?, 'hello', 'x', 'x', 'x')`
  )
  await extra.run('ana-unowned', cell(ana.id, 'telegram_links', 'telegram_chat_id'))
  await extra.run('ben-unowned', cell(ben.id, 'telegram_links', 'telegram_chat_id'))
  for (const [id, email] of [['ana-payment', 'Ana@example.invalid'], ['ben-payment', 'ben@example.invalid']]) {
    await db
      .prepare(`INSERT INTO stripe_unmatched (id, event_id, email, created_at) VALUES (?, ?, ?, 'x')`)
      .run(id, id, email)
  }
  return { db, ana, ben }
}

test('every table holding user data is covered', async (t) => {
  const { db } = await setup(t)
  const owned = (await schema(db)).filter((s) => s.columns.some((c) => c.name === 'user_id')).map((s) => s.name)
  assert.deepEqual(ACCOUNT_TABLES.map((x) => x.name).sort(), owned.sort())
})

test('the export holds every column of every row, except credentials', async (t) => {
  const { db, ana, ben } = await setup(t)
  const data = await exportAccount(db, ana.id)
  assert.ok(data)
  assert.equal(data.account.email, 'ana@example.invalid')
  for (const { name, columns } of await schema(db)) {
    if (!columns.some((c) => c.name === 'user_id')) continue
    const expected = columns.map((c) => c.name).filter((c) => !isSecret(name, c))
    assert.deepEqual(Object.keys(data.records[name][0]).sort(), expected.sort(), name)
  }
  assert.deepEqual(data.records.telegram_outbox.map((r) => r.id).includes('ana-unowned'), true)
  assert.deepEqual(data.records.stripe_unmatched.map((r) => r.id), ['ana-payment'])

  const text = JSON.stringify(data)
  for (const theirs of [ben.id, 'ben-', 'ben@']) assert.equal(text.includes(theirs), false, theirs)
  assert.equal(text.includes((await repo.getUserById(db, ana.id))!.passwordHash), false)
})

test('deletion erases one person everywhere and leaves everyone else untouched', async (t) => {
  const { db, ana, ben } = await setup(t)
  const before = await exportAccount(db, ben.id)
  const removed: string[] = []
  const result = await deleteAccount(db, ana.id, PASSWORD, fakePublisher(async (id) => void removed.push(id)))
  assert.deepEqual(result, { ok: true })
  assert.deepEqual(removed, [ana.id])

  const left = await dump(db)
  const text = JSON.stringify(left).toLowerCase()
  for (const trace of [ana.id, 'ana@example.invalid', 'ana-unowned']) assert.equal(text.includes(trace), false, trace)
  assert.equal(left.stripe_unmatched.find((r) => r.id === 'ana-payment').email, null)

  const after = await exportAccount(db, ben.id)
  assert.deepEqual({ ...after, exportedAt: '' }, { ...before, exportedAt: '' })
  assert.equal(await exportAccount(db, ana.id), null)
})

test('a wrong password, or a failure to remove social logins, deletes nothing', async (t) => {
  const { db, ana } = await setup(t)
  const before = await dump(db)
  const untouched = fakePublisher(async () => assert.fail('must not run before the password is checked'))
  assert.deepEqual(await deleteAccount(db, ana.id, 'wrong-password', untouched), { ok: false, reason: 'wrong_password' })

  t.mock.method(console, 'error', () => {})
  const failing = fakePublisher(async () => { throw new Error('Composio is down') })
  assert.deepEqual(await deleteAccount(db, ana.id, PASSWORD, failing), { ok: false, reason: 'connections' })
  assert.deepEqual(await dump(db), before)
})

test('work that finishes after the deletion cannot write about the person again', async (t) => {
  const { db, ana, ben } = await setup(t)
  await deleteAccount(db, ana.id, PASSWORD, null)
  await repo.audit(db, { userId: ana.id, action: 'late', detail: 'private words' })
  await repo.audit(db, { userId: ben.id, action: 'late' })
  await repo.audit(db, { action: 'late' })
  const late = (await dump(db)).audit_log.filter((r) => r.action === 'late')
  assert.deepEqual(late.map((r) => r.user_id), [ben.id, null])
})
