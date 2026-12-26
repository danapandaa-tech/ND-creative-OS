/**
 * Today's energy, and how big a next step it allows.
 *
 * Rule-based: no model call and no cost. The person taps a level, or says it
 * plainly in a brain dump ("I'm exhausted"). Whichever came last wins, and the
 * screen shows which it was so a wrong guess can be corrected with one tap.
 *
 * A reading describes one day. After ENERGY_FRESH_MS it is ignored, so last
 * week's bad day never shrinks today's work.
 */
import type { Db } from '../db/client.ts'
import * as repo from '../db/repo.ts'
import { ENERGY_LEVELS, type EnergyLevel, type EnergyReading } from '../types.ts'

export const ENERGY_FRESH_MS = 16 * 60 * 60_000

export function isEnergyLevel(value: unknown): value is EnergyLevel {
  return typeof value === 'string' && (ENERGY_LEVELS as readonly string[]).includes(value)
}

/** What the model is told. Limits are concrete so the step really changes size. */
const STEP_SIZE: Record<EnergyLevel, string> = {
  empty:
    'almost none. The next action must take two minutes or less, need no decisions, and be fine to skip. Ask no question.',
  low: 'low. The next action must take ten minutes or less and involve one easy, already-decided thing.',
  okay: 'ordinary. The next action can take up to about thirty minutes.',
  high: 'high. The next action can be a real piece of the main project, up to about ninety minutes, still only one.',
}

const SIGNALS: [EnergyLevel, string[]][] = [
  ['empty', ['exhausted', 'drained', 'running on empty', 'no energy', 'burnt out', 'burned out', 'worn out', 'wiped out']],
  ['low', ['tired', 'low energy', 'low on energy', 'foggy', 'brain fog', 'sluggish', 'overwhelmed']],
  ['high', ['energised', 'energized', 'full of energy', 'lots of energy', 'fired up', 'on a roll']],
]

/**
 * Read an energy level from someone's own words, or null when they did not say.
 * It needs "I am / I'm / I feel / feeling" (or "I have") just before the phrase,
 * so "my clients are exhausted" and "not tired" change nothing.
 */
export function energyFromWords(text: string): EnergyLevel | null {
  const plain = text.toLowerCase().replace(/[\u2018\u2019]/g, "'")
  for (const [level, phrases] of SIGNALS) {
    const spoken = new RegExp(
      `\\b(?:i am|i'm|im|i feel|i'm feeling|feeling|i have|i've got)\\s+` +
        `(?:(?:so|very|really|totally|completely|a bit|pretty|just|too|still|quite|feeling)\\s+){0,3}` +
        `(?:${phrases.join('|')})\\b`
    )
    if (spoken.test(plain)) return level
  }
  return null
}

/** Today's reading, or null when there is none or it is out of date. */
export async function currentEnergy(db: Db, userId: string, now = new Date()): Promise<EnergyReading | null> {
  const reading = await repo.getEnergy(db, userId)
  if (!reading || !isEnergyLevel(reading.level)) return null
  const age = now.getTime() - Date.parse(reading.updatedAt)
  return age <= ENERGY_FRESH_MS ? reading : null
}

export function energyNote(reading: EnergyReading | null): string | null {
  return reading ? STEP_SIZE[reading.level] : null
}
