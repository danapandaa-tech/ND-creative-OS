'use client'

/**
 * Settings — now a read-only view of the *server's* model configuration.
 *
 * This screen used to collect Groq / OpenRouter / Claude keys into browser
 * localStorage and describe that as "stored securely in your browser". It is
 * not secure: anything in localStorage is readable by any script on the page
 * and travels with the browser profile. The keys were then posted to
 * /api/generate as `clientKey`, which that route now refuses with HTTP 400.
 *
 * Model configuration lives in the server environment instead
 * (AI_BASE_URL, AI_MODEL, AI_API_KEY). Nothing on this page can change it, and
 * no key value is ever sent to the browser — only whether one is present.
 *
 * `lib/providers/provider-manager.ts` is left in the repo untouched; it is just
 * no longer reachable from the UI.
 */

import { useEffect, useState } from 'react'
import { AlertCircle, CheckCircle2, KeyRound, Loader2, Server, Sparkles, Trash2 } from 'lucide-react'
import { AccountDataPanel } from './account-data-panel'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { useBufferStore, usePilotStore, useUIStore } from '@/lib/stores'
import type { Access } from '@/lib/pilot/billing/access.ts'
import { AutomationPanel } from './automation-panel'

function planSummary(access: Access): string {
  const credits = `${access.credits} credit${access.credits === 1 ? '' : 's'}`
  if (access.premium) return 'Premium: unlimited generations.'
  const { used, limit, endsAt } = access.trial
  if (!access.reason) {
    const until = endsAt ? `, until ${new Date(endsAt).toLocaleString()}` : ', for 5 days from your first one'
    const after = access.credits > 0 ? ` Then ${credits}.` : ''
    return `Free trial: ${limit - used} of ${limit} generations left${until}.${after}`
  }
  if (access.credits > 0) return `${credits} left. Each generation uses one.`
  return 'Your free trial has ended. Everything you saved is still here to read.'
}

export function SettingsScreen() {
  const model = usePilotStore((s) => s.model)
  const recentModelRuns = usePilotStore((s) => s.recentModelRuns)
  const user = usePilotStore((s) => s.user)
  const access = usePilotStore((s) => s.access)
  const { providerSettings, updateProviderSettings } = useUIStore()
  const bufferKey = useBufferStore((s) => s.apiKey)

  const [purged, setPurged] = useState(false)

  // Buffer BYOK connection state — the server is the source of truth. The key
  // value itself is never returned by the API; only a "…last4" hint.
  const [bufferConnected, setBufferConnected] = useState(false)
  const [bufferKeyHint, setBufferKeyHint] = useState<string | null>(null)
  const [bufferKeyInput, setBufferKeyInput] = useState('')
  const [bufferSaving, setBufferSaving] = useState(false)
  const [bufferError, setBufferError] = useState<string | null>(null)
  const [bufferChannels, setBufferChannels] = useState<
    { id: string; name: string; service: string }[]
  >([])

  // Usage moves on other screens, so read it again on the way in.
  useEffect(() => {
    const { refresh, activeConversationId } = usePilotStore.getState()
    void refresh(activeConversationId)
  }, [])

  useEffect(() => {
    fetch('/api/buffer/key')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data) return
        setBufferConnected(Boolean(data.connected))
        setBufferKeyHint(data.keyHint ?? null)
        if (data.connected) useBufferStore.getState().setConnected(true)
      })
      .catch(() => {})
  }, [])

  async function saveBufferKey() {
    setBufferSaving(true)
    setBufferError(null)
    try {
      const res = await fetch('/api/buffer/key', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: bufferKeyInput }),
      })
      const data = await res.json()
      if (!res.ok || data.error) {
        setBufferError(data.error || 'Could not save the key.')
      } else {
        setBufferConnected(true)
        setBufferKeyHint(data.keyHint ?? null)
        setBufferChannels(data.channels || [])
        setBufferKeyInput('')
        useBufferStore.getState().setConnected(true)
        useBufferStore.getState().setChannels(data.channels || [])
      }
    } catch {
      setBufferError('Could not reach the server.')
    } finally {
      setBufferSaving(false)
    }
  }

  async function disconnectBuffer() {
    setBufferSaving(true)
    setBufferError(null)
    try {
      await fetch('/api/buffer/key', { method: 'DELETE' })
      setBufferConnected(false)
      setBufferKeyHint(null)
      setBufferChannels([])
      useBufferStore.getState().disconnect()
    } catch {
      setBufferError('Could not reach the server.')
    } finally {
      setBufferSaving(false)
    }
  }

  const storedKeys = [
    providerSettings.groqKey && 'groqKey',
    providerSettings.openRouterKey && 'openRouterKey',
    providerSettings.claudeKey && 'claudeKey',
    bufferKey && 'bufferApiKey',
  ].filter(Boolean) as string[]

  function purgeBrowserKeys() {
    updateProviderSettings({ groqKey: '', openRouterKey: '', claudeKey: '' })
    // A publishing key is the worst one to leave behind: the old scheduling
    // dialog could turn it into a real post. Clear the connection flag too, so
    // the dialog shows the disabled notice rather than a stale "connected" form.
    useBufferStore.getState().setApiKey('')
    useBufferStore.getState().setConnected(false)
    setPurged(true)
  }

  return (
    <div className="space-y-6 p-6 lg:p-8 animate-in fade-in duration-500">
      <div>
        <h1 className="mb-2 text-3xl font-bold text-balance">Settings</h1>
        <p className="text-muted-foreground">
          Your account, premium access and connections.
        </p>
      </div>

      {/* AI status */}
      <Card className="bg-card border-border">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Server className="h-5 w-5 text-primary" />
            AI status
          </CardTitle>
          <CardDescription>
            The AI that powers your readings and drafts. Nothing to set up here.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {!model ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : model.configured ? (
            <>
              <div className="flex items-center gap-2 text-sm font-medium text-chart-3">
                <CheckCircle2 className="h-4 w-4" />
                AI is ready — real generations enabled
              </div>
              <details className="text-sm">
                <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
                  Technical details
                </summary>
                <dl className="mt-2 grid gap-2 text-sm sm:grid-cols-[140px_1fr]">
                  <dt className="text-muted-foreground">Provider</dt>
                  <dd className="font-mono">{model.provider}</dd>
                  <dt className="text-muted-foreground">Model</dt>
                  <dd className="font-mono">{model.modelId}</dd>
                  <dt className="text-muted-foreground">Endpoint</dt>
                  <dd className="font-mono break-all">{model.baseUrl}</dd>
                  <dt className="text-muted-foreground">Location</dt>
                  <dd>{model.local ? 'Local (loopback) — nothing leaves this machine' : 'Remote'}</dd>
                  <dt className="text-muted-foreground">API key</dt>
                  <dd>
                    {model.local
                      ? 'Not required for a loopback endpoint'
                      : model.apiKeyPresent
                        ? 'Present in the server environment'
                        : 'MISSING — calls will be refused'}
                  </dd>
                </dl>
              </details>
            </>
          ) : (
            <>
              <div className="flex items-center gap-2 text-sm font-medium text-destructive">
                <AlertCircle className="h-4 w-4" />
                The AI is not available right now — nothing will be generated
              </div>
              <p className="text-sm text-muted-foreground">{model.message}</p>
              <p className="text-xs text-muted-foreground">
                Code: <span className="font-mono">{model.code}</span>
              </p>
            </>
          )}
        </CardContent>
      </Card>

      {/* Premium model access */}
      <Card className="bg-card border-border">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-primary" />
            Premium model access
          </CardTitle>
          <CardDescription>
            One payment, yours for good. £29 founding price, secure checkout via Stripe. After
            checkout, forward your receipt to{' '}
            <a href="mailto:contact@indigos.uk" className="underline hover:text-primary">
              contact@indigos.uk
            </a>{' '}
            and we enable premium on your account within 24 hours.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {access && <p className="mb-4 text-sm font-medium">{planSummary(access)}</p>}
          <Button asChild className="gap-2">
            <a
              href="https://buy.stripe.com/cNi00c9po21YbwGgaq7N604"
              target="_blank"
              rel="noopener noreferrer"
            >
              Get premium access · £29 one-time
            </a>
          </Button>
          <p className="mt-3 text-xs text-muted-foreground">
            Bringing your own keys stays free, always.
          </p>
          <Button asChild variant="outline" className="mt-3 gap-2">
            <a
              href="https://buy.stripe.com/eVqcMYbxweOKeIS3nE7N602"
              target="_blank"
              rel="noopener noreferrer"
            >
              Buy a credit pack · 30 generations, £3
            </a>
          </Button>
        </CardContent>
      </Card>

      {/* Buffer publishing (BYOK) */}
      <Card className="bg-card border-border">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-primary" />
            Buffer publishing
          </CardTitle>
          <CardDescription>
            Connect your own Buffer account. The key is sent once over HTTPS, stored encrypted on
            the server (AES-256-GCM), and never kept in this browser. Only the last 4 characters
            are ever shown back.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {bufferConnected ? (
            <>
              <p className="flex items-center gap-2 text-sm text-chart-3">
                <CheckCircle2 className="h-4 w-4" />
                Connected{bufferKeyHint ? (
                  <>
                    {' '}— key <span className="font-mono">{bufferKeyHint}</span>
                  </>
                ) : null}
              </p>
              {bufferChannels.length > 0 && (
                <p className="text-sm text-muted-foreground">
                  Channels:{' '}
                  <span className="text-foreground">
                    {bufferChannels.map((c) => `${c.name} (${c.service})`).join(', ')}
                  </span>
                </p>
              )}
              <Button
                variant="outline"
                onClick={disconnectBuffer}
                disabled={bufferSaving}
                className="gap-2 border-destructive/40 text-destructive"
              >
                {bufferSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                Disconnect
              </Button>
            </>
          ) : (
            <>
              <div className="flex gap-2">
                <Input
                  type="password"
                  value={bufferKeyInput}
                  onChange={(e) => setBufferKeyInput(e.target.value)}
                  placeholder="Paste your Buffer API key"
                  autoComplete="off"
                  className="bg-input border-border"
                />
                <Button onClick={saveBufferKey} disabled={bufferSaving || !bufferKeyInput.trim()}>
                  {bufferSaving ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      Testing…
                    </>
                  ) : (
                    'Save & test'
                  )}
                </Button>
              </div>
              <div className="rounded-md bg-secondary/50 p-3 text-xs text-muted-foreground space-y-1.5">
                <p className="font-medium text-foreground">New to Buffer? Two minutes:</p>
                <ol className="list-decimal list-inside space-y-1">
                  <li>
                    Create a free account at{' '}
                    <a href="https://buffer.com" target="_blank" rel="noopener noreferrer" className="underline hover:text-primary">buffer.com</a>{' '}
                    and connect the social channels you want to post to.
                  </li>
                  <li>
                    Open{' '}
                    <a href="https://developers.buffer.com" target="_blank" rel="noopener noreferrer" className="underline hover:text-primary">developers.buffer.com</a>{' '}
                    and create an API key.
                  </li>
                  <li>Paste it above. Posts you schedule here go to your channels through your Buffer account.</li>
                </ol>
              </div>
              <p className="text-xs text-muted-foreground">
                The key is verified against Buffer before it is stored. Publishing still requires
                the operator to enable it on the server.
              </p>
            </>
          )}
          {bufferError && (
            <p className="flex items-center gap-2 text-sm text-destructive">
              <AlertCircle className="h-4 w-4" />
              {bufferError}
            </p>
          )}
        </CardContent>
      </Card>

      <AutomationPanel />

      {/* Browser key purge */}
      <Card className={storedKeys.length ? 'bg-card border-destructive/40' : 'bg-card border-border'}>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-muted-foreground" />
            Keys stored in this browser
          </CardTitle>
          <CardDescription>
            Older builds of this app saved provider keys — and a Buffer publishing key — to
            localStorage. No code path uses them any more, and the values should not stay on the
            machine.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {storedKeys.length > 0 ? (
            <>
              <p className="text-sm text-destructive">
                Found {storedKeys.length} leftover value(s):{' '}
                <span className="font-mono">{storedKeys.join(', ')}</span>
              </p>
              <Button variant="outline" onClick={purgeBrowserKeys} className="gap-2 border-destructive/40 text-destructive">
                <Trash2 className="h-4 w-4" />
                Delete them from this browser
              </Button>
            </>
          ) : (
            <p className="flex items-center gap-2 text-sm text-chart-3">
              <CheckCircle2 className="h-4 w-4" />
              {purged ? 'Cleared. No provider or publishing keys remain in this browser.' : 'None. This browser holds no provider or publishing keys.'}
            </p>
          )}
        </CardContent>
      </Card>

      {/* Account */}
      <Card className="bg-card border-border">
        <CardHeader>
          <CardTitle>Pilot account</CardTitle>
          <CardDescription>
            Sessions are httpOnly cookies. There is no user id in localStorage to tamper with.
          </CardDescription>
        </CardHeader>
        <CardContent className="text-sm">
          <p className="text-foreground">{user?.displayName || '—'}</p>
          <p className="font-mono text-xs text-muted-foreground">{user?.email}</p>
        </CardContent>
      </Card>

      <AccountDataPanel />

      {/* Recent calls */}
      <Card className="bg-card border-border">
        <CardHeader>
          <CardTitle>Recent model calls</CardTitle>
          <CardDescription>
            Real attempts recorded server-side, including failures. No mock output is logged here
            because none is produced.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {recentModelRuns.length === 0 ? (
            <p className="text-sm text-muted-foreground">No calls yet.</p>
          ) : (
            <div className="space-y-1 font-mono text-xs">
              {recentModelRuns.map((r) => (
                <div key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className={r.status === 'succeeded' ? 'text-chart-3' : 'text-destructive'}>
                    {r.status}
                  </span>
                  <span className="text-muted-foreground">{r.model ?? '—'}</span>
                  <span className="text-muted-foreground">
                    {r.latencyMs != null ? `${r.latencyMs}ms` : '—'}
                  </span>
                  {r.errorCode && <span className="text-destructive">{r.errorCode}</span>}
                  <span className="text-muted-foreground">
                    {new Date(r.createdAt).toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
