'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { usePilotStore } from '@/lib/stores'

/** For the person running the app. Hidden once the account is unlimited. */
export function OwnerCode() {
  const premium = usePilotStore((s) => s.access?.premium)
  const refresh = usePilotStore((s) => s.refresh)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (premium !== false) return null

  async function redeem(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/pilot/owner-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      })
      const data = await res.json()
      if (data.ok) await refresh(usePilotStore.getState().activeConversationId)
      else setError(data.error)
    } catch {
      setError('Could not reach the server. Try again.')
    }
    setBusy(false)
  }

  return (
    <details className="mt-4 text-sm">
      <summary className="cursor-pointer py-2 text-muted-foreground hover:text-foreground">I have an owner code</summary>
      <form onSubmit={redeem} className="mt-2 flex flex-wrap gap-2">
        <Input
          aria-label="Owner code"
          autoComplete="off"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          className="h-11 min-w-0 flex-1 md:h-9"
        />
        <Button type="submit" disabled={busy || !code.trim()} className="h-11 md:h-9">
          Use code
        </Button>
      </form>
      {error && <p role="alert" className="mt-2 text-destructive">{error}</p>}
    </details>
  )
}
