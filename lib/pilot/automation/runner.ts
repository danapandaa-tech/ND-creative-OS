/**
 * The scheduled runner, called by the cron route.
 *
 * Cron delivery can be duplicated, overlap or be missed altogether, so:
 *  - A run is claimed in the database before anything is sent. One claim per
 *    schedule per day, and one per draft for good, both enforced by unique
 *    indexes. A second invocation finds nothing left to claim.
 *  - A claim that never reported back becomes 'unknown', and its draft is never
 *    sent again. A missing post can be fixed by hand; a duplicate cannot.
 *  - A day that passed without a run is recorded as 'missed', not posted late.
 *  - A clean failure keeps the draft in the queue for the next slot. After
 *    MAX_FAILURES in a row the schedule pauses until its owner resumes it.
 */
import { randomUUID } from 'node:crypto'
import type { Db } from '../db/client.ts'
import * as repo from '../db/repo.ts'
import { publishingEnabled } from '../publishing.ts'
import type { Publisher, PublishOutcome } from './composio.ts'
import { addDays, pendingDraftIds, utcDay, type ScheduleRow } from './schedules.ts'
import { draftAsText, type Cadence, type RunStatus } from './types.ts'

export const MAX_FAILURES = 3
/** Well past the function's own time limit, so a live run is never written off. */
const ABANDONED_MS = 15 * 60_000
const PARALLEL = 5

export type RunSummary =
  | { skipped: 'publishing_disabled' | 'not_configured' }
  | ({ skipped: null; deferred: number } & Record<Exclude<RunStatus, 'running'>, number>)

/** The first slot on or after `from`, keeping a weekly schedule on its weekday. */
function nextSlot(current: string, cadence: Cadence, from: string): string {
  const step = cadence === 'weekly' ? 7 : 1
  let day = current
  while (day < from) day = addDays(day, step)
  return day
}

interface Claim {
  runId: string
  schedule: ScheduleRow
  text: string
}

/** Take today's slot for one schedule. Null when there is nothing to send. */
async function claim(
  db: Db,
  due: { id: string; user_id: string },
  today: string,
  now: Date,
  onMissed: () => void
): Promise<Claim | null> {
  let missed = false
  const claimed = await db.transaction(async (tx): Promise<Claim | null> => {
    // The account lock serialises overlapping runners and edits from Settings.
    await tx.prepare('UPDATE users SET id = id WHERE id = ?').run(due.user_id)
    const schedule = (await tx
      .prepare(`SELECT * FROM pilot_automation_schedules WHERE id = ? AND status = 'active' AND next_run_on <= ?`)
      .get(due.id, today)) as ScheduleRow | undefined
    if (!schedule) return null

    const ts = now.toISOString()
    const record = (runOn: string, draftId: string | null, status: RunStatus, error: string | null) => {
      const runId = randomUUID()
      return tx
        .prepare(
          `INSERT INTO pilot_automation_runs
           (id, schedule_id, user_id, run_on, draft_id, status, error, started_at, finished_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (schedule_id, run_on) DO NOTHING`
        )
        .run(runId, schedule.id, schedule.user_id, runOn, draftId, status, error, ts, status === 'running' ? null : ts)
        .then((r) => (r.changes > 0 ? runId : null))
    }
    const setSchedule = (status: string, nextRunOn: string, lastError: string | null) =>
      tx
        .prepare(
          'UPDATE pilot_automation_schedules SET status = ?, next_run_on = ?, last_error = ?, updated_at = ? WHERE id = ?'
        )
        .run(status, nextRunOn, lastError, ts, schedule.id)

    const pending = await pendingDraftIds(tx, schedule)
    if (pending.length === 0) {
      await setSchedule('completed', schedule.next_run_on, schedule.last_error)
      return null
    }

    let slot = schedule.next_run_on
    let lastError = schedule.last_error
    if (slot < today) {
      lastError = `The post due on ${slot} was missed because the scheduler did not run that day.`
      missed = (await record(slot, null, 'missed', lastError)) !== null
      if (schedule.cadence === 'once') {
        await setSchedule('paused', slot, `${lastError} Resume to post it at the next run.`)
        return null
      }
      slot = nextSlot(slot, schedule.cadence, today)
      if (slot > today) {
        await setSchedule('active', slot, lastError)
        return null
      }
    }

    const draft = await repo.getContentDraft(tx, schedule.user_id, pending[0])
    if (!draft) return null
    const runId = await record(slot, draft.id, 'running', null)
    // A one-off stays put: finish() completes or pauses it.
    const next = schedule.cadence === 'once' ? slot : nextSlot(slot, schedule.cadence, addDays(slot, 1))
    await setSchedule('active', next, lastError)
    return runId ? { runId, schedule, text: draftAsText(draft) } : null
  })
  if (missed) onMissed()
  return claimed
}

/** Write the outcome back, once, and decide what the schedule does next. */
async function finish(
  db: Db,
  run: { runId: string; scheduleId: string; userId: string },
  outcome: PublishOutcome,
  now: Date
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.prepare('UPDATE users SET id = id WHERE id = ?').run(run.userId)
    const ts = now.toISOString()
    const error =
      outcome.status === 'succeeded'
        ? null
        : outcome.status === 'unknown'
          ? `No confirmation came back, so this may or may not have been posted. Check the account; it will not be sent again. (${outcome.error})`
          : outcome.error
    const updated = await tx
      .prepare(`UPDATE pilot_automation_runs SET status = ?, error = ?, finished_at = ? WHERE id = ? AND status = 'running'`)
      .run(outcome.status, error, ts, run.runId)
    if (updated.changes === 0) return

    const schedule = (await tx
      .prepare('SELECT * FROM pilot_automation_schedules WHERE id = ?')
      .get(run.scheduleId)) as ScheduleRow | undefined
    if (!schedule) return
    const streak = outcome.status === 'succeeded' ? 0 : Number(schedule.failure_streak) + 1
    const done = (await pendingDraftIds(tx, schedule)).length === 0
    // Paused or deleted while the post was in flight: leave that decision alone.
    const status =
      schedule.status !== 'active'
        ? schedule.status
        : done
          ? 'completed'
          : schedule.cadence === 'once' || streak >= MAX_FAILURES
            ? 'paused'
            : 'active'
    await tx
      .prepare(
        'UPDATE pilot_automation_schedules SET status = ?, failure_streak = ?, last_error = ?, updated_at = ? WHERE id = ?'
      )
      .run(status, streak, error, ts, schedule.id)
    await repo.audit(tx, {
      userId: run.userId,
      action: `automation_run_${outcome.status}`,
      detail: JSON.stringify({ scheduleId: run.scheduleId, runId: run.runId }),
    })
  })
}

export async function runDueSchedules(
  db: Db,
  publisher: Publisher | null,
  opts: { now?: Date; budgetMs?: number } = {}
): Promise<RunSummary> {
  if (!publishingEnabled()) return { skipped: 'publishing_disabled' }
  if (!publisher) return { skipped: 'not_configured' }

  const now = opts.now ?? new Date()
  const today = utcDay(now)
  const deadline = Date.now() + (opts.budgetMs ?? 180_000)
  const summary = { skipped: null, deferred: 0, succeeded: 0, failed: 0, unknown: 0, missed: 0 }

  const abandoned = await db
    .prepare(`SELECT id, schedule_id, user_id FROM pilot_automation_runs WHERE status = 'running' AND started_at < ?`)
    .all(new Date(now.getTime() - ABANDONED_MS).toISOString())
  for (const run of abandoned) {
    await finish(
      db,
      { runId: run.id, scheduleId: run.schedule_id, userId: run.user_id },
      { status: 'unknown', error: 'the run was interrupted' },
      now
    )
    summary.unknown += 1
  }

  const due = (await db
    .prepare(
      `SELECT id, user_id FROM pilot_automation_schedules
       WHERE status = 'active' AND next_run_on <= ? ORDER BY next_run_on, created_at`
    )
    .all(today)) as { id: string; user_id: string }[]

  const queue = [...due]
  async function worker(): Promise<void> {
    while (queue.length > 0 && Date.now() < deadline) {
      const next = queue.shift()!
      // One account's problem must not stop everyone else's posts.
      try {
        const run = await claim(db, next, today, now, () => (summary.missed += 1))
        if (!run) continue
        const { schedule, runId, text } = run
        const outcome = await publisher!
          .publish({ userId: schedule.user_id, channel: schedule.channel, text })
          .catch((error): PublishOutcome => ({ status: 'unknown', error: String(error).slice(0, 300) }))
        summary[outcome.status] += 1
        await finish(db, { runId, scheduleId: schedule.id, userId: schedule.user_id }, outcome, now)
      } catch (error) {
        console.error('[automation] schedule failed', next.id, error)
      }
    }
  }
  await Promise.all(Array.from({ length: PARALLEL }, worker))
  summary.deferred = queue.length
  return summary as RunSummary
}
