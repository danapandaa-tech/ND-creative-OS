// Run from the root after npm run build. No production credentials required.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'

const dir = mkdtempSync(join(tmpdir(), 'creator-check-'))
process.on('exit', () => {
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }) }
  catch { console.warn('Temporary SQLite files still locked. Remove the creator-check folder after Node exits.') }
})
Object.assign(process.env, {
  NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1',
  DATABASE_URL: '', POSTGRES_URL: '', PILOT_LOCAL_ONLY: 'true',
  PILOT_DB_PATH: join(dir, 'test.sqlite'), PILOT_PUBLISHING_ENABLED: 'false',
  PILOT_TELEGRAM_BOT_USERNAME: 'offline_fixture_bot', PILOT_TELEGRAM_SEND_ENABLED: 'false',
  PILOT_TELEGRAM_AUTO_REGISTER: 'false', AI_BASE_URL: 'https://model.invalid/v1',
  AI_PROVIDER: 'openai-compatible', AI_MODEL: 'offline-test', AI_TIMEOUT_MS: '5000',
})
for (const name of ['AI_API_KEY', 'PILOT_ADMIN_SECRET', 'AGENTMAIL_API_KEY', 'AGENTMAIL_INBOX_ID',
  'PILOT_TELEGRAM_WEBHOOK_SECRET', 'PILOT_TELEGRAM_BOT_TOKEN']) process.env[name] = randomUUID()

const { default: next } = await import('next')
const http = global.fetch
let calls = 0, requests = 0, cookie = '', token, fail = false, confirmed = false
const buffer = []
global.fetch = async (url, init) => {
  const u = String(url.url || url)
  const body = JSON.parse(init?.body || '{}')
  if (u.endsWith('/messages/send')) {
    if (!fail) token = JSON.stringify(body).match(/token=([a-f0-9]{64})/i)?.[1]
    return Response.json({}, { status: fail ? 502 : 200 })
  }
  if (u.includes('buffer.com')) {
    if (body.query.includes('createPost')) {
      return Response.json({ data: { createPost: confirmed ? { post: { id: 'offline-post' } } : null } })
    }
    if (body.query.includes('organizations')) {
      buffer.push('org')
      return Response.json({ data: { account: { organizations: [{ id: 'org', name: 'demo' }] } } })
    }
    if (body.query.includes('organizationId: "org"')) {
      buffer.push('channels')
      return Response.json({ data: { channels: [{ id: 'test-channel', service: 'instagram' }] } })
    }
  }
  if (u.startsWith('https://model.invalid/')) {
    calls++
    await new Promise(resolve => setTimeout(resolve, 120))
    const content = JSON.stringify({ interpretation: 'Start writing.', question: null,
      nextAction: { title: 'Draft first sentence.', detail: 'Write one line.' }, observedFacts: [] })
    return Response.json({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] })
  }
  throw new Error('External request disabled during private tests')
}

const server = createServer()
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const { port } = server.address()
const origin = 'http://127.0.0.1:' + port
process.env.NEXT_PUBLIC_APP_URL = origin
const app = next({ dev: false, hostname: '127.0.0.1', port })
await app.prepare()
server.on('request', app.getRequestHandler())

async function request(path, body, expected = 200, headers = {}) {
  requests++
  const res = await http(origin + '/api/' + path, {
    headers: { origin, cookie, 'content-type': 'application/json', ...headers },
    method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
  })
  if (Array.isArray(expected)) {
    assert.ok(expected.includes(res.status))
    return res.status
  }
  assert.equal(res.status, expected, path + ' HTTP ' + res.status)
  cookie = res.headers.get('set-cookie')?.split(';')[0] || cookie
  return res.json()
}

try {
  const email = randomUUID() + '@example.invalid', password = randomUUID()
  const auth = 'pilot/auth', state = 'pilot/state', turn = 'pilot/turn'
  const account = { email, password, action: 'register' }
  await request('telegram/link', {}, 401)
  await request(auth, account)
  await request(auth, account, 400)
  assert.ok((await request(state)).signedIn)
  const input = { text: 'I need to start my newsletter', idempotencyKey: randomUUID() }
  const first = await request(turn, input)
  const replay = await request(turn, input)
  assert.ok(replay.deduplicated && first.conversationId === replay.conversationId)
  const saved = await request(state)
  assert.equal(saved.messages.length, 2)
  assert.equal(saved.projects.length, 1)
  const overlap = { ...input, idempotencyKey: randomUUID() }
  const pair = await Promise.all([request(turn, overlap, [200,409]), request(turn, overlap, [200,409])])
  assert.deepEqual(pair.sort(), [200,409])
  assert.equal((await request(state)).conversations.length, 2)
  assert.equal(calls, 2)
  const link = await request('telegram/link', {})
  assert.ok(link.deepLink.endsWith('?start=' + link.code.replaceAll('-', '')))
  const headers = { 'x-telegram-bot-api-secret-token': process.env.PILOT_TELEGRAM_WEBHOOK_SECRET }
  const message = { chat: { id: 1234, type: 'private' }, message_id: 1, text: '/start ' + link.code.replaceAll('-', '') }
  const webhook = 'telegram/webhook'
  await request(webhook, { update_id: 1, message }, 401)
  await request(webhook, { update_id: 1, message }, 200, headers)
  const update = { update_id: 2, message: { ...message, message_id: 2, text: 'Write my outline' } }
  await request(webhook, update, 200, headers)
  await request(webhook, update, 200, headers)
  assert.equal(calls, 3)
  assert.equal((await request(state)).conversations.length, 3)
  const key = randomUUID()
  const connected = await request('buffer/key', { apiKey: key })
  assert.ok(connected.connected && !JSON.stringify(connected).includes(key))
  const post = { action: 'schedulePost', channelId: 'test-channel', text: 'offline' }
  await request('buffer', post, 403)
  process.env.PILOT_PUBLISHING_ENABLED = 'true'
  await request('buffer', { action: 'getChannels' })
  assert.deepEqual(buffer, ['org', 'channels', 'org', 'channels'])
  assert.equal((await request('buffer', post, 502)).code, 'unconfirmed')
  confirmed = true
  assert.equal((await request('buffer', post)).post.id, 'offline-post')
  process.env.PILOT_PUBLISHING_ENABLED = 'false'
  const forgot = auth + '/forgot', reset = auth + '/reset'
  await request(forgot, { email })
  const changed = randomUUID()
  await request(reset, { token, password: changed })
  await request(reset, { token, password: changed }, 400)
  assert.equal((await request(state)).signedIn, false)
  await request(auth, { email, password }, 401)
  await request(auth, { email, password: changed })
  await request(forgot, { email })
  fail = true
  assert.deepEqual(await request(forgot, { email }), await request(forgot, { email: 'other@example.invalid' }))
  await request(reset, { token, password: randomUUID() })
  await request(auth, { ...account, email: 'second@example.invalid' })
  assert.equal((await request('buffer/key')).connected, false)
  await request(auth, { action: 'signout' })
  assert.equal((await request(state)).signedIn, false)
  console.log('PASS', requests, 'local HTTP requests,', calls, 'simulated model calls')
  process.exit(0)
} catch (error) {
  console.error('Private check failed', error.message)
  process.exit(1)
}
