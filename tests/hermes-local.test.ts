import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { openIsolatedDb } from '../lib/pilot/db/client.ts'
import * as repo from '../lib/pilot/db/repo.ts'
import { issueMcpToken, revokeMcpToken } from '../lib/pilot/auth/index.ts'

test('local Hermes stdio uses owned projects and durable, retry-safe updates', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'creator-test-'))
  const file = join(dir, 'test.hermes.sqlite')
  const db = openIsolatedDb(file)
  const clients: Client[] = []
  t.after(async () => {
    for (const c of clients) await c.close()
    await db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  async function seed(name: string) {
    const user = await repo.createUser(db, { email: name + '@example.invalid', displayName: name, passwordHash: 'fixture' })
    return repo.createProject(db, { userId: user.id, title: 'Test ' + name })
  }
  const orbit = await seed('Orbit')
  const other = await seed('Other')
  const session = await issueMcpToken(db, orbit.userId, 'integration')
  async function connect(token: string, extra = {}) {
    const c = new Client({ name: 'fixture', version: '1' })
    clients.push(c)
    await c.connect(new StdioClientTransport({ command: process.execPath, args: ['mcp/hermes-local.ts'],
      stderr: 'ignore', env: { PILOT_LOCAL_ONLY: 'true', PILOT_DB_PATH: file, PILOT_MCP_TOKEN: token, ...extra } }))
    return c
  }
  await assert.rejects(connect(''))
  await assert.rejects(connect('invalid'))
  await assert.rejects(connect(session.token, { DATABASE_URL: 'forbidden' }))
  let c = await connect(session.token)
  assert.equal((await c.listTools()).tools.length, 5)
  const call = (name: string, args = {}) => c.callTool({ name, arguments: { projectId: orbit.id, ...args } })
  const read = async (name: string, args = {}) => {
    const r = await call(name, args)
    assert.ok(!r.isError, JSON.stringify(r.content))
    return JSON.parse((r.content as { text: string }[])[0].text)
  }
  assert.ok((await call('get_project_context', { projectId: other.id })).isError)
  await read('get_project_context')
  const proposal = { title: 'Verify chart', operationId: 'p' }
  const actionId = (await read('propose_next_action', proposal)).action.id
  const update = { actionId, operationId: 'u', status: 'blocked', result: 'Waiting', next: 'Review', evidence: '' }
  await read('record_progress', update)
  await c.close()
  c = await connect(session.token)
  assert.equal((await read('propose_next_action', proposal)).deduplicated, true)
  assert.equal((await read('record_progress', update)).deduplicated, true)
  assert.ok((await call('record_progress', { ...update, result: 'Changed' })).isError)
  assert.equal((await read('get_reentry_card')).open.length, 1)
  const done = { ...update, status: 'done', operationId: 'd', result: 'Verified' }
  assert.ok((await call('record_progress', done)).isError)
  await read('record_progress', { ...done, evidence: 'fixture.log' })
  assert.equal((await read('get_task', { actionId })).updates.length, 2)
  assert.equal((await read('get_reentry_card')).open.length, 0)
  assert.ok((await call('record_progress', { ...update, operationId: 'late' })).isError)
  await revokeMcpToken(db, orbit.userId, session.tokenId)
  assert.ok((await call('get_task', { actionId })).isError)
  await assert.rejects(connect(session.token))
})
