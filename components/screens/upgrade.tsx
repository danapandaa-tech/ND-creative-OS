'use client'

/** What the plan still covers, and how to carry on. Shared by every screen that generates. */
import { useEffect, useRef } from 'react'
import { Bookmark, Loader2, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { usePilotStore } from '@/lib/stores'
import type { Access } from '@/lib/pilot/billing/access.ts'

const PREMIUM_URL = 'https://buy.stripe.com/cNi00c9po21YbwGgaq7N604'
const CREDITS_URL = 'https://buy.stripe.com/eVqcMYbxweOKeIS3nE7N602'

export function planSummary(access: Access): string {
  const credits = `${access.credits} credit${access.credits === 1 ? '' : 's'}`
  if (access.premium) return 'Premium: unlimited AI replies.'
  const { used, limit, endsAt } = access.trial
  if (!access.reason) {
    const until = endsAt ? `, until ${new Date(endsAt).toLocaleString()}` : ', for 5 days from your first one'
    const after = access.credits > 0 ? ` Then ${credits}.` : ''
    return `Free trial: ${limit - used} of ${limit} AI replies left${until}.${after}`
  }
  if (access.credits > 0) return `${credits} left. Each AI reply uses one.`
  return 'Your free trial has ended. Everything you saved is still here to read.'
}

/** One line beside a generate button, so the limit never comes as a surprise. */
export function PlanStatus() {
  const access = usePilotStore((s) => s.access)
  if (!access || access.premium) return null
  return <p className="text-xs text-muted-foreground">{planSummary(access)}</p>
}

/** Checkout is matched to the account by email, so the email to use is spelled out. */
export function UpgradeOptions() {
  const email = usePilotStore((s) => s.user?.email)
  const premium = usePilotStore((s) => s.access?.premium)
  // Nobody with unlimited replies should be offered them again.
  if (premium) return null
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-3">
        <Button asChild>
          <a href={PREMIUM_URL} target="_blank" rel="noopener noreferrer">
            Get premium · £29 one-time
          </a>
        </Button>
        <Button asChild variant="outline">
          <a href={CREDITS_URL} target="_blank" rel="noopener noreferrer">
            30 AI replies · £3
          </a>
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        At checkout, use the email on this account
        {email && (
          <>
            : <strong className="break-all text-foreground">{email}</strong>
          </>
        )}
        . Access then switches on automatically. If it does not, write to{' '}
        <a href="mailto:contact@indigos.uk" className="underline hover:text-primary">
          contact@indigos.uk
        </a>
        .
      </p>
    </div>
  )
}

/** Shown in place of a result once nothing covers another generation. */
export function TrialEndedCard({
  message,
  onRetry,
  busy = false,
}: {
  message: string
  /** Given when the refused text was saved and can still be answered. */
  onRetry?: () => void
  busy?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  // On a phone this renders below the fold, where it looks like nothing happened.
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'nearest' })
  }, [])

  return (
    <div ref={ref} role="status">
      <Card className="border-primary/40 bg-card">
        <CardContent className="space-y-4">
          <p className="flex items-start gap-2 text-sm text-foreground">
            <Bookmark className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            <span>{message}</span>
          </p>
          <UpgradeOptions />
          {onRetry && (
            <Button variant="ghost" size="sm" onClick={onRetry} disabled={busy} className="gap-2">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}
              I’ve paid, answer it now
            </Button>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
