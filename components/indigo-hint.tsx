'use client'

import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { parseIndigoHint, type IndigoHint } from '@/lib/indigo-hint'
import { useUIStore, type ActiveTab } from '@/lib/stores'

const KEY = 'indigo-hint'

const CARDS: Record<IndigoHint, { text: string; button: string; tab: ActiveTab }> = {
  brain_dump: {
    text: 'Put it all down in a Brain Dump. The AI reads what you write here and suggests one next step.',
    button: 'Open Brain Dump',
    tab: 'brain-dump',
  },
  focus_block: {
    text: 'A good moment to protect. Here is your one next action, and nothing else.',
    button: 'Show my next action',
    tab: 'dashboard',
  },
}

/** Take the hint out of the address bar and hold it for this tab, so it survives signing in. */
export function useIndigoHint() {
  const [hint, setHint] = useState<IndigoHint | null>(null)
  useEffect(() => {
    const arrived = parseIndigoHint(window.location.hash)
    if (window.location.hash.startsWith('#indigo=')) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search)
    }
    try {
      if (arrived) sessionStorage.setItem(KEY, arrived)
      setHint(arrived ?? parseIndigoHint(`#indigo=1&hint=${sessionStorage.getItem(KEY)}`))
    } catch {
      setHint(arrived) // Storage can be blocked. The card then lasts until a reload.
    }
  }, [])
  const clear = () => {
    try {
      sessionStorage.removeItem(KEY)
    } catch {}
    setHint(null)
  }
  return { hint, clear }
}

export function IndigoHintCard({ hint, onClose }: { hint: IndigoHint; onClose: () => void }) {
  const setActiveTab = useUIStore((s) => s.setActiveTab)
  const card = CARDS[hint]
  return (
    <div className="flex items-start gap-3 border-b border-primary/30 bg-primary/10 px-4 py-3">
      <div className="flex-1 space-y-2">
        <p className="text-sm text-foreground">{card.text}</p>
        <Button
          size="sm"
          className="min-h-11"
          onClick={() => {
            setActiveTab(card.tab)
            onClose()
          }}
        >
          {card.button}
        </Button>
      </div>
      <button type="button" aria-label="Dismiss suggestion" onClick={onClose} className="flex h-11 w-11 items-center justify-center text-muted-foreground hover:text-foreground">
        <X className="h-4 w-4" />
      </button>
    </div>
  )
}
