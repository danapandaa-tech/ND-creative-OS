/** Shared between the server and the Settings panel. No server imports here. */
import type { ContentDraft } from '../types.ts'

/** Text-only networks. Instagram, TikTok and Pinterest all require media. */
export type AutomationChannel = 'linkedin' | 'twitter'
export const AUTOMATION_CHANNELS: AutomationChannel[] = ['linkedin', 'twitter']
export const CHANNEL_LABELS: Record<AutomationChannel, string> = { linkedin: 'LinkedIn', twitter: 'X' }

/** Longest post each network accepts. */
export const CHANNEL_MAX_CHARS: Record<AutomationChannel, number> = { linkedin: 3000, twitter: 280 }

export type Cadence = 'once' | 'daily' | 'weekly'
export const CADENCES: Cadence[] = ['once', 'daily', 'weekly']

export type ScheduleStatus = 'active' | 'paused' | 'completed'
export type RunStatus = 'running' | 'succeeded' | 'failed' | 'unknown' | 'missed'

/** Matches `crons` in vercel.json. */
export const RUN_WINDOW = 'between 09:00 and 10:00 UTC'
export const MAX_QUEUE = 30

export interface ConnectionInfo {
  channel: AutomationChannel
  connected: boolean
}

export interface Schedule {
  id: string
  channel: AutomationChannel
  cadence: Cadence
  status: ScheduleStatus
  /** UTC calendar date, YYYY-MM-DD. */
  nextRunOn: string
  /** Drafts still waiting, in order. */
  remaining: number
  total: number
  lastError: string | null
}

export interface AutomationRun {
  id: string
  scheduleId: string
  channel: AutomationChannel
  runOn: string
  status: RunStatus
  error: string | null
  /** Opening words of the draft, so a history line is recognisable. */
  preview: string | null
}

/** Exactly what gets posted: the same text Social Studio copies out. */
export function draftAsText(draft: Pick<ContentDraft, 'body' | 'payload'>): string {
  const tags = draft.payload.hashtags ?? []
  if (tags.length === 0) return draft.body
  return `${draft.body}\n\n${tags.map((t) => `#${t.replace(/^#/, '')}`).join(' ')}`
}
