/**
 * Schedules: what a user can create, pause, resume, delete and read back.
 *
 * A schedule only ever holds drafts its owner picked. Nothing is generated at
 * run time, so nothing goes out that nobody has read.
 */
import { randomUUID } from 'node:crypto'
import type { Db } from '../db/client.ts'
import * as repo from '../db/repo.ts'
import {
  AUTOMATION_CHANNELS,
  CADENCES,
  CHANNEL_LABELS,
  CHANNEL_MAX_CHARS,
  MAX_QUEUE,
  draftAsText,
  type AutomationChannel,
  type AutomationRun,
  type Cadence,
  type Schedule,
} from './types.ts'

export interface ScheduleRow {
  id: string
  user_id: string
  channel: AutomationChannel
  cadence: Cadence
  draft_ids_json: string
  next_run_on: string
  status: string
  failure_streak: number
  last_error: string | null
}

export type ScheduleResult = { ok: true; id: string } | { ok: false; status: 400 | 404; error: string }

const bad = (error: string): ScheduleResult => ({ ok: false, status: 400, error })
const missing: ScheduleResult = { ok: false, status: 404, error: 'That schedule is not yours or no longer exists.' }

export function utcDay(now = new Date()): string {
  return now.toISOString().slice(0, 10)
}

export function addDays(day: string, days: number): string {
  return utcDay(new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000))
}

function isDay(value: string): boolean {
  const time = Date.parse(`${value}T00:00:00Z`)
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(time) && utcDay(new Date(time)) === value
}

/** Drafts in the queue that still exist and have not been, or may have been, posted. */
export async function pendingDraftIds(db: Db, schedule: ScheduleRow): Promise<string[]> {
  const ids = JSON.parse(schedule.draft_ids_json) as string[]
  if (ids.length === 0) return []
  const marks = ids.map(() => '?').join(', ')
  const rows = await db
    .prepare(
      `SELECT id FROM content_drafts
       WHERE user_id = ? AND deleted_at IS NULL AND id IN (${marks})
         AND NOT EXISTS (
           SELECT 1 FROM pilot_automation_runs r
           WHERE r.draft_id = content_drafts.id AND r.status IN ('running', 'succeeded', 'unknown')
         )`
    )
    .all(schedule.user_id, ...ids)
  const pending = new Set(rows.map((r) => r.id as string))
  return ids.filter((id) => pending.has(id))
}

/** Drafts that cannot be queued: posted, possibly posted, or already in an open schedule. */
export async function takenDraftIds(db: Db, userId: string): Promise<string[]> {
  const open = await db
    .prepare(
      `SELECT draft_ids_json FROM pilot_automation_schedules
       WHERE user_id = ? AND status IN ('active', 'paused')`
    )
    .all(userId)
  const ran = await db
    .prepare(
      `SELECT draft_id FROM pilot_automation_runs
       WHERE user_id = ? AND draft_id IS NOT NULL AND status IN ('running', 'succeeded', 'unknown')`
    )
    .all(userId)
  return [
    ...new Set([
      ...open.flatMap((s) => JSON.parse(s.draft_ids_json) as string[]),
      ...ran.map((r) => r.draft_id as string),
    ]),
  ]
}

export async function createSchedule(
  db: Db,
  userId: string,
  input: { channel?: unknown; cadence?: unknown; startOn?: unknown; draftIds?: unknown },
  now = new Date()
): Promise<ScheduleResult> {
  const channel = AUTOMATION_CHANNELS.find((c) => c === input.channel)
  if (!channel) return bad(`Pick a channel: ${AUTOMATION_CHANNELS.map((c) => CHANNEL_LABELS[c]).join(' or ')}.`)
  const cadence = CADENCES.find((c) => c === input.cadence)
  if (!cadence) return bad(`Pick how often: ${CADENCES.join(', ')}.`)
  const startOn = typeof input.startOn === 'string' ? input.startOn : ''
  if (!isDay(startOn)) return bad('Pick a start date.')
  if (startOn < utcDay(now)) return bad('That start date has already passed.')

  const draftIds = Array.isArray(input.draftIds)
    ? [...new Set(input.draftIds.filter((id): id is string => typeof id === 'string'))]
    : []
  if (draftIds.length === 0) return bad('Pick at least one draft to post.')
  if (draftIds.length > MAX_QUEUE) return bad(`Pick up to ${MAX_QUEUE} drafts.`)
  if (cadence === 'once' && draftIds.length > 1) return bad('A one-off schedule posts a single draft. Pick just one.')

  for (const id of draftIds) {
    const draft = await repo.getContentDraft(db, userId, id)
    if (!draft || draft.channel !== channel) {
      return bad(`One of those drafts no longer exists or was not written for ${CHANNEL_LABELS[channel]}.`)
    }
    const length = [...draftAsText(draft)].length
    if (length > CHANNEL_MAX_CHARS[channel]) {
      return bad(
        `"${draft.body.slice(0, 40)}…" is ${length} characters. ${CHANNEL_LABELS[channel]} allows ${CHANNEL_MAX_CHARS[channel]}.`
      )
    }
  }

  return db.transaction(async (tx): Promise<ScheduleResult> => {
    // Locks the account, so two submits cannot queue the same draft twice.
    await tx.prepare('UPDATE users SET id = id WHERE id = ?').run(userId)
    const taken = new Set(await takenDraftIds(tx, userId))
    if (draftIds.some((id) => taken.has(id))) {
      return bad('One of those drafts has already been posted or is in another schedule.')
    }

    const id = randomUUID()
    const ts = now.toISOString()
    await tx
      .prepare(
        `INSERT INTO pilot_automation_schedules
         (id, user_id, channel, cadence, draft_ids_json, next_run_on, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)`
      )
      .run(id, userId, channel, cadence, JSON.stringify(draftIds), startOn, ts, ts)
    await repo.audit(tx, {
      userId,
      action: 'automation_scheduled',
      detail: JSON.stringify({ scheduleId: id, channel, cadence, drafts: draftIds.length }),
    })
    return { ok: true, id }
  })
}

export async function changeSchedule(
  db: Db,
  userId: string,
  scheduleId: string,
  action: 'pause' | 'resume' | 'delete',
  now = new Date()
): Promise<ScheduleResult> {
  return db.transaction(async (tx): Promise<ScheduleResult> => {
    await tx.prepare('UPDATE users SET id = id WHERE id = ?').run(userId)
    const row = (await tx
      .prepare(
        `SELECT * FROM pilot_automation_schedules WHERE id = ? AND user_id = ? AND status <> 'deleted'`
      )
      .get(scheduleId, userId)) as ScheduleRow | undefined
    if (!row) return missing

    const update = tx.prepare(
      `UPDATE pilot_automation_schedules
       SET status = ?, next_run_on = ?, failure_streak = ?, last_error = ?, updated_at = ? WHERE id = ?`
    )
    const ts = now.toISOString()

    if (action === 'delete') {
      await update.run('deleted', row.next_run_on, row.failure_streak, row.last_error, ts, row.id)
    } else if (action === 'pause') {
      if (row.status !== 'active') return bad('Only an active schedule can be paused.')
      await update.run('paused', row.next_run_on, row.failure_streak, row.last_error, ts, row.id)
    } else {
      if (row.status !== 'paused') return bad('Only a paused schedule can be resumed.')
      const today = utcDay(now)
      const ranToday = await tx
        .prepare('SELECT 1 AS hit FROM pilot_automation_runs WHERE schedule_id = ? AND run_on = ?')
        .get(row.id, today)
      const earliest = ranToday ? addDays(today, 1) : today
      const next = row.next_run_on > earliest ? row.next_run_on : earliest
      await update.run('active', next, 0, null, ts, row.id)
    }
    await repo.audit(tx, {
      userId,
      action: `automation_${action}`,
      detail: JSON.stringify({ scheduleId: row.id }),
    })
    return { ok: true, id: row.id }
  })
}

export async function listSchedules(db: Db, userId: string): Promise<Schedule[]> {
  const rows = (await db
    .prepare(
      `SELECT * FROM pilot_automation_schedules
       WHERE user_id = ? AND status <> 'deleted' ORDER BY created_at DESC LIMIT 50`
    )
    .all(userId)) as ScheduleRow[]
  const schedules: Schedule[] = []
  for (const row of rows) {
    schedules.push({
      id: row.id,
      channel: row.channel,
      cadence: row.cadence,
      status: row.status as Schedule['status'],
      nextRunOn: row.next_run_on,
      remaining: (await pendingDraftIds(db, row)).length,
      total: (JSON.parse(row.draft_ids_json) as string[]).length,
      lastError: row.last_error,
    })
  }
  return schedules
}

export async function listRuns(db: Db, userId: string, limit = 20): Promise<AutomationRun[]> {
  const rows = await db
    .prepare(
      `SELECT r.id, r.schedule_id, r.run_on, r.status, r.error, s.channel, d.body
       FROM pilot_automation_runs r
       JOIN pilot_automation_schedules s ON s.id = r.schedule_id
       LEFT JOIN content_drafts d ON d.id = r.draft_id
       WHERE r.user_id = ? ORDER BY r.started_at DESC LIMIT ?`
    )
    .all(userId, limit)
  return rows.map((r) => ({
    id: r.id,
    scheduleId: r.schedule_id,
    channel: r.channel,
    runOn: r.run_on,
    status: r.status,
    error: r.error ?? null,
    preview: r.body ? String(r.body).slice(0, 80) : null,
  }))
}
