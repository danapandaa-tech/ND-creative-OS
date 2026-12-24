'use client'

/**
 * Scheduled posting. Posts drafts the user picked, one per slot, through their
 * own connected account. Failures are shown here with the reason, because the
 * run happens when nobody is watching.
 */
import { useCallback, useEffect, useState } from 'react'
import { AlertCircle, CalendarClock, CheckCircle2, Loader2, Pause, Play, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import {
  CHANNEL_LABELS,
  CHANNEL_MAX_CHARS,
  RUN_WINDOW,
  draftAsText,
  type AutomationChannel,
  type AutomationRun,
  type Cadence,
  type ConnectionInfo,
  type RunStatus,
  type Schedule,
} from '@/lib/pilot/automation/types.ts'
import { useDraftsStore } from '@/lib/stores'
import { cn } from '@/lib/utils'

interface PanelState {
  configured: boolean
  publishingEnabled: boolean
  connections: ConnectionInfo[]
  connectionError: string | null
  schedules: Schedule[]
  runs: AutomationRun[]
  takenDraftIds: string[]
}

const CADENCE_LABELS: Record<Cadence, string> = {
  once: 'Once',
  daily: 'Every day',
  weekly: 'Every week',
}

const RUN_LABELS: Record<RunStatus, string> = {
  running: 'Posting',
  succeeded: 'Posted',
  failed: 'Failed',
  unknown: 'Check account',
  missed: 'Missed',
}

const BASE = '/api/pilot/automation'

function formatDay(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  })
}

export function AutomationPanel() {
  const drafts = useDraftsStore((s) => s.drafts)
  const loadDrafts = useDraftsStore((s) => s.load)

  const [state, setState] = useState<PanelState | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [channel, setChannel] = useState<AutomationChannel | null>(null)
  const [cadence, setCadence] = useState<Cadence>('daily')
  const [startOn, setStartOn] = useState('')
  const [picked, setPicked] = useState<string[]>([])

  const load = useCallback(async () => {
    try {
      const res = await fetch(BASE, { cache: 'no-store' })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error)
      setState(data)
    } catch (err) {
      setError((err instanceof Error && err.message) || 'Could not load your schedules.')
    }
  }, [])

  useEffect(() => {
    void load()
    void loadDrafts()
    // Tomorrow, because today's run may already have been.
    setStartOn(new Date(Date.now() + 86_400_000).toISOString().slice(0, 10))
  }, [load, loadDrafts])

  async function send(method: string, path: string, body?: unknown): Promise<any | null> {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`${BASE}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      })
      const data = await res.json()
      if (!res.ok || !data.ok) {
        setError(data?.error || 'That did not work. Try again.')
        return null
      }
      return data
    } catch {
      setError('Could not reach the server.')
      return null
    } finally {
      setBusy(false)
    }
  }

  async function sendAndReload(method: string, path: string, body?: unknown): Promise<boolean> {
    const data = await send(method, path, body)
    if (data) await load()
    return data !== null
  }

  const connected = state?.connections.filter((c) => c.connected).map((c) => c.channel) ?? []
  const active = channel && connected.includes(channel) ? channel : (connected[0] ?? null)
  const taken = new Set(state?.takenDraftIds)
  const choices = active ? drafts.filter((d) => d.channel === active && !taken.has(d.id)) : []

  function toggle(id: string) {
    if (cadence === 'once') setPicked(picked.includes(id) ? [] : [id])
    else setPicked(picked.includes(id) ? picked.filter((p) => p !== id) : [...picked, id])
  }

  async function create() {
    if (await sendAndReload('POST', '', { channel: active, cadence, startOn, draftIds: picked })) setPicked([])
  }

  return (
    <Card className="bg-card border-border">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <CalendarClock className="h-5 w-5 text-primary" />
          Automation
        </CardTitle>
        <CardDescription>
          Pick drafts you are happy with and they post themselves, one at a time, {RUN_WINDOW}. Only
          drafts you choose are ever posted.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {!state ? (
          !error && <p className="text-sm text-muted-foreground">Loading…</p>
        ) : (
          <>
            {!state.publishingEnabled && (
              <p className="text-sm text-muted-foreground">
                Publishing is switched off on this server. Nothing will be posted, and new schedules
                cannot be created.
              </p>
            )}
            {!state.configured && (
              <p className="text-sm text-muted-foreground">Automation is not set up on this server yet.</p>
            )}
            {state.connectionError && <p className="text-sm text-destructive">{state.connectionError}</p>}

            {state.connections.length > 0 && (
              <section className="space-y-2" aria-label="Connected accounts">
                {state.connections.map((c) => (
                  <div key={c.channel} className="flex items-center justify-between gap-3 text-sm">
                    <span className="flex items-center gap-2">
                      {CHANNEL_LABELS[c.channel]}
                      {c.connected && (
                        <span className="flex items-center gap-1 text-chart-3">
                          <CheckCircle2 className="h-4 w-4" />
                          Connected
                        </span>
                      )}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={async () => {
                        if (c.connected) {
                          await sendAndReload('DELETE', '/connect', { channel: c.channel })
                        } else {
                          const data = await send('POST', '/connect', { channel: c.channel })
                          if (data?.url) window.location.assign(data.url)
                        }
                      }}
                    >
                      {c.connected ? 'Disconnect' : 'Connect'}
                    </Button>
                  </div>
                ))}
              </section>
            )}

            {state.publishingEnabled && active && (
              <section className="space-y-3" aria-label="New schedule">
                <h3 className="text-sm font-medium">New schedule</h3>
                <div className="flex flex-wrap items-end gap-3">
                  {connected.length > 1 && (
                    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                      Account
                      <select
                        value={active}
                        onChange={(e) => {
                          setChannel(e.target.value as AutomationChannel)
                          setPicked([])
                        }}
                        className="h-9 rounded-md border border-border bg-input px-3 text-sm text-foreground"
                      >
                        {connected.map((c) => (
                          <option key={c} value={c}>
                            {CHANNEL_LABELS[c]}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                    How often
                    <select
                      value={cadence}
                      onChange={(e) => {
                        const next = e.target.value as Cadence
                        setCadence(next)
                        if (next === 'once') setPicked(picked.slice(0, 1))
                      }}
                      className="h-9 rounded-md border border-border bg-input px-3 text-sm text-foreground"
                    >
                      {(Object.keys(CADENCE_LABELS) as Cadence[]).map((c) => (
                        <option key={c} value={c}>
                          {CADENCE_LABELS[c]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                    First post
                    <Input
                      type="date"
                      value={startOn}
                      min={new Date().toISOString().slice(0, 10)}
                      onChange={(e) => setStartOn(e.target.value)}
                      className="w-auto bg-input border-border"
                    />
                  </label>
                </div>

                {choices.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No {CHANNEL_LABELS[active]} drafts waiting. Write some in Social Studio first.
                  </p>
                ) : (
                  <ul className="max-h-72 space-y-1 overflow-y-auto">
                    {choices.map((d) => {
                      const text = draftAsText(d)
                      const tooLong = [...text].length > CHANNEL_MAX_CHARS[active]
                      const position = picked.indexOf(d.id)
                      return (
                        <li key={d.id}>
                          <label
                            className={cn(
                              'flex items-start gap-3 rounded-md p-2 text-sm hover:bg-secondary/50',
                              tooLong && 'opacity-60'
                            )}
                          >
                            <input
                              type="checkbox"
                              className="mt-1"
                              checked={position >= 0}
                              disabled={tooLong}
                              onChange={() => toggle(d.id)}
                            />
                            <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                              {position >= 0 ? text : `${text.slice(0, 120)}${text.length > 120 ? '…' : ''}`}
                              {tooLong && (
                                <span className="block text-xs text-destructive">
                                  Too long for {CHANNEL_LABELS[active]} ({CHANNEL_MAX_CHARS[active]} characters)
                                </span>
                              )}
                            </span>
                            {position >= 0 && cadence !== 'once' && (
                              <span className="text-xs text-muted-foreground">#{position + 1}</span>
                            )}
                          </label>
                        </li>
                      )
                    })}
                  </ul>
                )}
                <Button onClick={create} disabled={busy || picked.length === 0 || !startOn} className="gap-2">
                  {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                  Schedule {picked.length || ''} {picked.length === 1 ? 'post' : 'posts'}
                </Button>
              </section>
            )}

            {state.schedules.length > 0 && (
              <section className="space-y-3" aria-label="Your schedules">
                <h3 className="text-sm font-medium">Your schedules</h3>
                {state.schedules.map((s) => (
                  <div key={s.id} className="space-y-1 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        {CHANNEL_LABELS[s.channel]} · {CADENCE_LABELS[s.cadence].toLowerCase()} ·{' '}
                        <span className="text-muted-foreground">
                          {s.status === 'active'
                            ? `next ${formatDay(s.nextRunOn)}, ${s.remaining} of ${s.total} left`
                            : s.status === 'paused'
                              ? `paused, ${s.remaining} of ${s.total} left`
                              : 'finished'}
                        </span>
                      </span>
                      <span className="flex gap-2">
                        {s.status !== 'completed' && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busy || (s.status === 'paused' && !state.publishingEnabled)}
                            onClick={() =>
                              sendAndReload('PATCH', `/${s.id}`, { action: s.status === 'active' ? 'pause' : 'resume' })
                            }
                          >
                            {s.status === 'active' ? <Pause /> : <Play />}
                            {s.status === 'active' ? 'Pause' : 'Resume'}
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          aria-label={`Delete this ${CHANNEL_LABELS[s.channel]} schedule`}
                          onClick={() => sendAndReload('DELETE', `/${s.id}`)}
                        >
                          <Trash2 />
                        </Button>
                      </span>
                    </div>
                    {s.lastError && <p className="text-xs text-destructive">{s.lastError}</p>}
                  </div>
                ))}
              </section>
            )}

            {state.runs.length > 0 && (
              <section className="space-y-2" aria-label="History">
                <h3 className="text-sm font-medium">History</h3>
                {state.runs.map((r) => (
                  <div key={r.id} className="text-xs">
                    <span
                      className={cn(
                        r.status === 'succeeded'
                          ? 'text-chart-3'
                          : r.status === 'running'
                            ? 'text-muted-foreground'
                            : 'text-destructive'
                      )}
                    >
                      {RUN_LABELS[r.status]}
                    </span>{' '}
                    <span className="text-muted-foreground">
                      {formatDay(r.runOn)} · {CHANNEL_LABELS[r.channel]}
                      {r.preview ? ` · ${r.preview}` : ''}
                    </span>
                    {r.error && <p className="text-muted-foreground">{r.error}</p>}
                  </div>
                ))}
              </section>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="flex items-center gap-2 text-sm text-destructive">
            <AlertCircle className="h-4 w-4 shrink-0" />
            {error}
          </p>
        )}
      </CardContent>
    </Card>
  )
}
