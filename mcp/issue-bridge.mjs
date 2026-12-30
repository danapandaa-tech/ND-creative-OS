// One private GitHub issue per task. No background work, model or Telegram calls.
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

export function github(path, body) {
  const args = ['api', '--hostname', 'github.com', path]
  if (body) args.push('--method', 'POST', '--input', '-')
  const env = { ...process.env, GH_PROMPT_DISABLED: '1' }
  delete env.PILOT_MCP_TOKEN
  return JSON.parse(execFileSync('gh', args, {
    env, encoding: 'utf8', timeout: 15000, stdio: ['pipe', 'pipe', 'pipe'],
    input: body ? JSON.stringify({ body }) : undefined,
  }))
}

export async function sync(config, api, call) {
  const { repo, issue, author, projectId, mode } = config
  if (!/^[\w-]+\/[\w.-]+$/.test(repo) || !/^[1-9]\d*$/.test(issue) ||
      !author || !projectId || !['pull', 'publish-status'].includes(mode)) throw Error('Invalid configuration')
  const root = 'repos/' + repo
  const info = await api(root)
  if (info.visibility !== 'private' || !info.private || info.full_name !== repo) throw Error('Private repository required')
  const path = root + '/issues/' + issue
  const item = await api(path)
  if (item.pull_request || item.state !== 'open' || item.user.login !== author ||
      item.number !== Number(issue) || !item.title.startsWith('[Creator OS] ')) throw Error('Unapproved issue')
  const title = item.title.slice(13).trim()
  if (!title || title.length > 180 || /[\r\n]/.test(title)) throw Error('Invalid title')
  const key = 'github-' + info.id + '-' + item.id
  const operationId = key + '-proposal'
  if (mode === 'pull') {
    const { action } = await call('propose_next_action', { projectId, operationId, title })
    return { actionId: action.id, status: action.status }
  }
  // Read only the exact linked task. Publishing never creates a proposal.
  const { task, updates } = await call('get_task', { projectId, actionId: config.actionId })
  if (task.title !== title || task.projectId !== projectId || task.operationId !== operationId) throw Error('Task mismatch')
  const status = updates.length ? JSON.parse(updates[0].payload).status : 'proposed'
  if (!['working','blocked','awaiting_dana','done','proposed'].includes(status) ||
      task.status !== (status === 'done' ? 'done' : status === 'proposed' ? 'proposed' : 'accepted')) throw Error('Stale status')
  const body = 'Creator OS update: ' + status + ' <!-- creator-os:' + key + ':' + updates.length + ':' + (updates[0]?.created ?? 'initial') + ' -->'
  const comments = await api(path + '/comments?per_page=100')
  if (comments.length >= 100) throw Error('Review long thread manually')
  if (comments.some(c => c.body === body)) return { status, duplicate: true }
  await api(path + '/comments', body)
  return { status, published: true }
}

async function main() {
  const e = process.env
  if (e.DATABASE_URL || e.POSTGRES_URL || e.PILOT_LOCAL_ONLY !== 'true' || !e.PILOT_MCP_TOKEN || !e.PILOT_DB_PATH) throw Error()
  const client = new Client({ name: 'creator-issue-bridge', version: '1' })
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath,
      args: [fileURLToPath(new URL('./hermes-local.ts', import.meta.url))],
      env: { PILOT_LOCAL_ONLY: 'true', PILOT_DB_PATH: e.PILOT_DB_PATH, PILOT_MCP_TOKEN: e.PILOT_MCP_TOKEN } }))
    const result = await sync({ repo: e.CREATOR_PRIVATE_REPO, author: e.CREATOR_ISSUE_AUTHOR,
      projectId: e.CREATOR_PROJECT_ID, issue: process.argv[3], mode: process.argv[2], actionId: process.argv[4] },
      github, async (name, args) => {
        const response = await client.callTool({ name, arguments: args })
        if (response.isError) throw Error()
        return JSON.parse(response.content[0].text)
      })
    console.log(JSON.stringify(result))
  } finally { await client.close() }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error('Bridge stopped. Verify private issue, task mapping and local session before retrying.'); process.exitCode = 1 })
}
