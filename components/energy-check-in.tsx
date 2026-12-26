'use client'

import { useState } from 'react'
import { usePilotStore } from '@/lib/stores'
import { cn } from '@/lib/utils'
import type { EnergyLevel } from '@/lib/pilot/types.ts'

const OPTIONS: { level: EnergyLevel; label: string; step: string }[] = [
  { level: 'empty', label: 'Almost none', step: 'Your next step will take two minutes or less.' },
  { level: 'low', label: 'Low', step: 'Your next step will take ten minutes or less.' },
  { level: 'okay', label: 'Okay', step: 'Your next step will take up to half an hour.' },
  { level: 'high', label: 'Plenty', step: 'Your next step can be a real piece of your main project.' },
]

/** One optional tap. The answer sets the size of the next step. */
export function EnergyCheckIn() {
  const energy = usePilotStore((s) => s.energy)
  const setEnergy = usePilotStore((s) => s.setEnergy)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const chosen = OPTIONS.find((o) => o.level === energy?.level)

  const pick = async (level: EnergyLevel) => {
    setSaving(true)
    const result = await setEnergy(level)
    setSaving(false)
    setError(result.ok ? null : (result.error ?? 'That did not save. Please tap again.'))
  }

  return (
    <div className="space-y-2" role="group" aria-label="Energy today">
      <p className="text-sm font-medium text-foreground">How much energy do you have today?</p>
      <div className="grid grid-cols-2 gap-2">
        {OPTIONS.map((o) => (
          <button
            key={o.level}
            type="button"
            disabled={saving}
            aria-pressed={o.level === energy?.level}
            onClick={() => void pick(o.level)}
            className={cn(
              'min-h-11 rounded-lg border px-3 py-2 text-sm font-medium transition-colors',
              o.level === energy?.level
                ? 'border-primary bg-primary/15 text-foreground'
                : 'border-border text-muted-foreground hover:bg-secondary hover:text-foreground'
            )}
          >
            {o.label}
          </button>
        ))}
      </div>
      <p className="text-xs text-muted-foreground" aria-live="polite">
        {chosen
          ? `${energy?.source === 'words' ? 'Picked from what you wrote. Tap to change it. ' : ''}${chosen.step}`
          : 'Optional. It sets how big your next step is.'}
      </p>
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  )
}
