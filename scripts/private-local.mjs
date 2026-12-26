// Private Windows or Linux preview. Must be launched from the app folder.
import { resolve } from 'node:path'
import { createServer } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'

const liveModel = process.argv.includes('--model')
const port = 3100
const hostname = '127.0.0.1'
// The file wins; otherwise the settings come from whoever started this process.
const model = !liveModel ? {} : existsSync('.env.model.local') ? parseEnv(readFileSync('.env.model.local', 'utf8')) : { ...process.env }
if (liveModel && (!model.AI_MODEL || !model.AI_API_KEY || !model.AI_BASE_URL?.startsWith('https://'))) {
  throw new Error('Set AI_BASE_URL, AI_MODEL and AI_API_KEY in .env.model.local or the environment')
}
Object.assign(process.env, {
  NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1',
  DATABASE_URL: '', POSTGRES_URL: '', PILOT_LOCAL_ONLY: 'true',
  PILOT_DB_PATH: resolve('data', liveModel ? 'private-model.sqlite' : 'private-offline.sqlite'),
  PILOT_PUBLISHING_ENABLED: 'false', PILOT_TELEGRAM_SEND_ENABLED: 'false',
  PILOT_TELEGRAM_WEBHOOK_SECRET: '', PILOT_TELEGRAM_BOT_TOKEN: '', PILOT_TELEGRAM_BOT_USERNAME: '',
  AGENTMAIL_API_KEY: '', PILOT_ADMIN_SECRET: '', PILOT_MODEL_API_KEY: '',
  AI_PROVIDER: 'openai-compatible', AI_MODEL: model.AI_MODEL || 'private-offline-fixture',
  AI_API_KEY: model.AI_API_KEY || '', AI_BASE_URL: model.AI_BASE_URL || 'http://127.0.0.1:3100/fixture',
  AI_TIMEOUT_MS: '60000',
})
const { default: next } = await import('next')
const app = next({ dev: false, hostname, port })
await app.prepare()
const handler = app.getRequestHandler()
const server = createServer((req,res) => {
  if (req.headers.host !== hostname + ':' + port) { res.writeHead(403); res.end(); return }
  const path = req.url.split('?')[0]
  if (['/api/buffer','/api/telegram','/api/pilot/auth/forgot'].some(p => path.startsWith(p))) {
    res.writeHead(403, {'Content-Type':'application/json'})
    res.end(JSON.stringify({ ok:false, error:'External service disabled in local review.' }))
    return
  }
  if (!liveModel && path === '/fixture/chat/completions') {
    req.resume()
    const content = JSON.stringify({
      interpretation: 'Offline rehearsal · This fixed example checks the save and return flow.',
      question: null,
      nextAction: { title: 'Write one opening line for your newsletter.', detail: 'Leave the title until later.' },
      observedFacts: [],
    })
    res.writeHead(200, {'Content-Type':'application/json'})
    res.end(JSON.stringify({choices:[{message:{role:'assistant',content},finish_reason:'stop'}]}))
    return
  }
  return handler(req,res)
})
server.listen(port, hostname, () => console.log('http://127.0.0.1:3100', liveModel ?
  'Real provider enabled. Test prompts leave this computer.' : 'Offline rehearsal. Fixed example responses.'))
