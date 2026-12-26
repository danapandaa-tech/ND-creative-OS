import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { callModel, readModelConfig } from '../lib/pilot/model/index.ts'

/** Stays silent for the first `silent` requests, then answers. */
async function flaky(silent: number, run: (baseUrl: string, calls: () => number) => Promise<void>) {
  let calls = 0
  const server = createServer((_req, res) => {
    if (++calls <= silent) return
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ choices: [{ message: { content: 'hello' }, finish_reason: 'stop' }] }))
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, () => calls)
  } finally {
    server.closeAllConnections()
    server.close()
  }
}

const config = (baseUrl: string) => ({
  ...readModelConfig({} as NodeJS.ProcessEnv),
  provider: 'openai-compatible' as const,
  modelId: 'test',
  baseUrl,
  timeoutMs: 1200,
})
const ask = [{ role: 'user' as const, content: 'hi' }]

test('a silent request is asked again once', () =>
  flaky(1, async (url, calls) => {
    const result = await callModel(ask, config(url), { askAgainAfterMs: 200 })
    assert.equal(result.ok, true)
    assert.equal(calls(), 2)
  }))

test('two silent requests fail within the overall timeout', () =>
  flaky(9, async (url, calls) => {
    const started = Date.now()
    const result = await callModel(ask, config(url), { askAgainAfterMs: 200 })
    assert.equal(!result.ok && result.code, 'model_timeout')
    assert.equal(calls(), 2)
    assert.ok(Date.now() - started < 1900)
  }))

test('without the option a request is sent only once', () =>
  flaky(9, async (url, calls) => {
    await callModel(ask, { ...config(url), timeoutMs: 300 })
    assert.equal(calls(), 1)
  }))
