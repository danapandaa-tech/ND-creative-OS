'use client'

/** The one next action, with the ways to be finished with it. */
import { useRef, useState } from 'react'
import { Check, Loader2, Scissors, Target, Undo2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { usePilotStore } from '@/lib/stores'
import type { NextAction } from '@/lib/pilot/types.ts'
import { TrialEndedCard } from './screens/upgrade'

export function smallerRequest(action: NextAction): string {
  return `This step is too big for me right now: "${action.title}" Give me a much smaller first step.`
}

export function NextActionPanel({
  action,
  source,
  onSmaller,
  children,
}: {
  action: NextAction | null
  /** Project title, where the screen does not already say it. */
  source?: string | null
  /** For a screen that shows turn results itself. Otherwise handled here. */
  onSmaller?: (action: NextAction) => void
  children?: React.ReactNode
}) {
  const setActionStatus = usePilotStore((s) => s.setActionStatus)
  const lastFinished = usePilotStore((s) => s.lastFinished)
  const submitTurn = usePilotStore((s) => s.submitTurn)
  const submitting = usePilotStore((s) => s.submitting)
  const premium = usePilotStore((s) => s.access?.premium)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<{ text: string; trialEnded: boolean } | null>(null)
  /** Kept after a failure, so trying again resumes instead of duplicating. */
  const retryKey = useRef<{ actionId: string; key: string } | null>(null)
  const busy = saving || submitting

  async function mark(target: NextAction, status: 'done' | 'discarded' | 'proposed') {
    setSaving(true)
    setError(null)
    const failed = await setActionStatus(target, status)
    if (failed) setError({ text: failed, trialEnded: false })
    setSaving(false)
  }

  async function makeSmaller(target: NextAction) {
    if (onSmaller) return onSmaller(target)
    setError(null)
    if (retryKey.current?.actionId !== target.id) {
      retryKey.current = { actionId: target.id, key: `web-${crypto.randomUUID()}` }
    }
    const result = await submitTurn({
      text: smallerRequest(target),
      conversationId: target.conversationId,
      idempotencyKey: retryKey.current.key,
    })
    if (result.ok) retryKey.current = null
    else setError({ text: result.error, trialEnded: result.kind === 'trial_ended' })
  }

  if (!action && !lastFinished && !children) return null

  return (
    <Card className="border-chart-3/40 bg-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <Target className="h-5 w-5 text-chart-3" />
          Your one next action
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {lastFinished && (
          <div
            role="status"
            className="flex items-center justify-between gap-3 rounded-lg bg-chart-3/10 px-3 py-2 text-sm"
          >
            <span className="flex min-w-0 items-start gap-2">
              <Check className="mt-0.5 h-4 w-4 shrink-0 text-chart-3" />
              <span className="min-w-0 break-words">
                {lastFinished.status === 'done' ? 'Done. Nice one: ' : 'Dropped, no harm done: '}
                <span className="text-muted-foreground">{lastFinished.action.title}</span>
              </span>
            </span>
            <Button
              variant="ghost"
              className="h-11 shrink-0 gap-2 md:h-9"
              disabled={busy}
              onClick={() => mark(lastFinished.action, 'proposed')}
            >
              <Undo2 className="h-4 w-4" />
              Undo
            </Button>
          </div>
        )}

        {action && (
          <>
            <div>
              <p className="break-words text-lg font-medium text-foreground">{action.title}</p>
              {action.detail && <p className="mt-1 text-sm text-muted-foreground">{action.detail}</p>}
              {source && <p className="mt-1 truncate text-xs text-muted-foreground">From: {source}</p>}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button className="h-11 gap-2 md:h-9" disabled={busy} onClick={() => mark(action, 'done')}>
                <Check className="h-4 w-4" />
                Done
              </Button>
              <Button
                variant="outline"
                className="h-11 gap-2 md:h-9"
                disabled={busy || !action.conversationId}
                onClick={() => void makeSmaller(action)}
              >
                {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Scissors className="h-4 w-4" />}
                Too big, make it smaller
              </Button>
              <Button
                variant="ghost"
                className="h-11 gap-2 text-muted-foreground md:h-9"
                disabled={busy}
                onClick={() => mark(action, 'discarded')}
              >
                <X className="h-4 w-4" />
                Not this one
              </Button>
            </div>
            {premium === false && (
              <p className="text-xs text-muted-foreground">A smaller step counts as one AI reply.</p>
            )}
          </>
        )}

        {error?.trialEnded && <TrialEndedCard message={error.text} />}
        {error && !error.trialEnded && (
          <p role="alert" className="text-sm text-destructive">
            {error.text}
          </p>
        )}
        {children}
      </CardContent>
    </Card>
  )
}
