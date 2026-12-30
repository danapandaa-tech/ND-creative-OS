import test from 'node:test'
import assert from 'node:assert/strict'
import { openIsolatedDb } from '../lib/pilot/db/client.ts'
import * as repo from '../lib/pilot/db/repo.ts'
import { adminReply, isAdminCommand } from '../lib/pilot/telegram/admin.ts'

test('offline Telegram commands respect linked accounts, blockers and repeat completion', async t => {
  const db = openIsolatedDb(':memory:')
  t.after(() => db.close())
  async function fixture(id: string) {
    const { id: userId } = await repo.createUser(db, { email: id + '@example.invalid', displayName: id, passwordHash: 'fixture' })
    await repo.insertTelegramLink(db, { userId, telegramChatId: id, telegramUserId: id })
    const project = await repo.createProject(db, { userId, title: 'Orbit ' + id })
    return (await repo.proposeNextAction(db, { userId, projectId: project.id, title: 'Check ' + id,
      detail: '[Hermes update] blocked · 2026-01-01\nWaiting' })).action
  }
  const a = await fixture('11')
  const b = await fixture('22')
  const sender = { chatId: '11', senderId: '11', privateChat: true }
  const ask = (text: string) => adminReply(db, sender, text)
  for (const cmd of ['today','projects','tasks','blocked','progress','resume','digest']) {
    const text = '/' + cmd + '@CreatoND'
    assert.ok(isAdminCommand(text))
    const reply = await ask(text)
    assert.match(reply, /Orbit 11/)
    assert.doesNotMatch(reply, /Orbit 22|Check 22/)
  }
  assert.ok(!isAdminCommand('/start'))
  assert.ok(isAdminCommand('/done ' + a.id))
  assert.match(await ask('/done ' + b.id), /unavailable/)
  assert.match(await adminReply(db, { ...sender, privateChat: false }, '/tasks'), /Private/)
  assert.match(await adminReply(db, { ...sender, senderId: '22' }, '/tasks'), /Private/)
  assert.match(await ask('/done ' + a.id), /Done/)
  assert.match(await ask('/done ' + a.id), /Already/)
  assert.match(await ask('/blocked'), /No open/)
  assert.match(await ask('/digest'), /1 completed/)
})
