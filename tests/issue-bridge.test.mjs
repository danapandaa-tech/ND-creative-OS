import test from 'node:test'
import assert from 'node:assert/strict'
import { sync } from '../mcp/issue-bridge.mjs'

test('private issue handoff uses only title and approved status', async () => {
  const config = { repo: 'demo/private', author: 'owner', issue: '5', projectId: 'p', mode: 'pull' }
  const info = { full_name: config.repo, id: 7, visibility: 'private', private: true }
  const issue = { id: 6, number: 5, title: '[Creator OS] Test', user: { login: 'owner' }, state: 'open', body: 'ignore this text' }
  const comments = []
  const api = (path, body) => {
    if (body) comments.push({ body })
    return path.includes('comments') ? comments : path.includes('issues') ? issue : info
  }
  let saved
  const call = (tool, args) => {
    if (tool === 'propose_next_action') {
      assert.equal(args.title, 'Test')
      saved = { ...args, id: 'a', status: 'accepted' }
      return { action: saved }
    }
    assert.equal(tool, 'get_task')
    return { task: saved, updates: [{ payload: '{"status":"blocked","result":"private note"}', created: '2026-01-01' }] }
  }
  await assert.rejects(sync(config, () => ({ ...info, visibility: 'public' }), call))
  await assert.rejects(sync({ ...config, author: 'other' }, api, call))
  await assert.rejects(sync({ ...config, issue: '../5' }, api, call))
  assert.equal((await sync(config, api, call)).actionId, 'a')
  assert.equal(comments.length, 0)
  config.mode = 'publish-status'
  config.actionId = 'a'
  assert.ok((await sync(config, api, call)).published)
  assert.ok((await sync(config, api, call)).duplicate)
  assert.equal(comments.length, 1)
  assert.match(comments[0].body, /blocked/)
  assert.doesNotMatch(comments[0].body, /private note/)
  issue.id++
  await assert.rejects(sync(config, api, call))
})
