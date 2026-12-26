/**
 * Who may generate, and what a generation costs.
 *
 * Policy:
 *  - Premium: unlimited, never charged.
 *  - Trial: TRIAL_GENERATIONS successful generations shared by every surface
 *    (brain dump, drafts, Telegram, MCP), within TRIAL_DAYS of the first one.
 *  - Credits: carry on past either trial limit, one credit per success. The free
 *    allowance is spent first, so nobody pays for a generation they had free.
 *  - Failed calls are free. Reads are never gated, so saved work stays readable.
 *
 * Mechanism: a slot is reserved in `pilot_generation_charges` before the model
 * call and settled only when it succeeds. In-flight reservations count against
 * the allowance, so parallel requests cannot overrun it, and no credit moves
 * until there is something to show for it. If the process dies mid-call the
 * reservation simply expires.
 *
 * `reserveGeneration` and `settleGeneration` must run inside a transaction:
 * both take the per-user row lock that makes the read-then-write safe.
 */
import type { Db } from '../db/client.ts'
import { consumeCredit, getEntitlement } from './entitlements.ts'

export const TRIAL_DAYS = 5
export const TRIAL_GENERATIONS = 15

export type ChargeSource = 'premium' | 'trial' | 'credit'
export type TrialEndReason = 'trial_expired' | 'trial_used'

export interface Access {
  premium: boolean
  credits: number
  trial: {
    limit: number
    used: number
    /** Null until the first successful generation starts the clock. */
    startedAt: string | null
    endsAt: string | null
  }
  /** What the next generation would be paid with. Null when it is refused. */
  source: ChargeSource | null
  /** Why the trial no longer covers a generation. Null while it still does. */
  reason: TrialEndReason | null
}

export interface TrialEnded {
  ok: false
  kind: 'trial_ended'
  reason: TrialEndReason
  message: string
  /** Where a refused brain dump was saved. Absent for drafts, which store nothing. */
  conversationId?: string
  projectId?: string | null
}

export async function getAccess(db: Db, userId: string, now = new Date()): Promise<Access> {
  const { premium, credits } = await getEntitlement(db, userId)
  const row = await db
    .prepare(
      `SELECT
         MIN(CASE WHEN status = 'settled' THEN settled_at END) AS started_at,
         SUM(CASE WHEN source = 'trial' AND status = 'settled' THEN 1 ELSE 0 END) AS used,
         SUM(CASE WHEN source = 'trial' AND status = 'reserved' AND expires_at > ? THEN 1 ELSE 0 END) AS trial_held,
         SUM(CASE WHEN source = 'credit' AND status = 'reserved' AND expires_at > ? THEN 1 ELSE 0 END) AS credit_held
       FROM pilot_generation_charges WHERE user_id = ?`
    )
    .get(now.toISOString(), now.toISOString(), userId)

  // Postgres returns SUM as a string, and as null when there are no rows.
  const used = Number(row?.used ?? 0)
  const startedAt: string | null = row?.started_at ?? null
  const endsAt = startedAt
    ? new Date(Date.parse(startedAt) + TRIAL_DAYS * 86_400_000).toISOString()
    : null

  const reason: TrialEndReason | null =
    endsAt && now.toISOString() >= endsAt
      ? 'trial_expired'
      : used + Number(row?.trial_held ?? 0) >= TRIAL_GENERATIONS
        ? 'trial_used'
        : null

  const source: ChargeSource | null = premium
    ? 'premium'
    : !reason
      ? 'trial'
      : credits - Number(row?.credit_held ?? 0) > 0
        ? 'credit'
        : null

  return {
    premium,
    credits,
    trial: { limit: TRIAL_GENERATIONS, used, startedAt, endsAt },
    source,
    reason,
  }
}

async function lockUser(tx: Db, userId: string): Promise<void> {
  await tx.prepare('UPDATE users SET id = id WHERE id = ?').run(userId)
}

/** Decide whether a generation may start. Returns the source, or a refusal. */
export async function authorizeGeneration(
  tx: Db,
  userId: string,
  now = new Date()
): Promise<{ ok: true; source: ChargeSource } | TrialEnded> {
  await lockUser(tx, userId)
  const access = await getAccess(tx, userId, now)
  if (access.source) return { ok: true, source: access.source }
  const reason = access.reason ?? 'trial_used'
  const why =
    reason === 'trial_expired'
      ? `Your ${TRIAL_DAYS}-day free trial has ended`
      : `You have used all ${TRIAL_GENERATIONS} free generations`
  return {
    ok: false,
    kind: 'trial_ended',
    reason,
    message: `${why}. Everything you saved is still here to read. To keep generating, get premium or a credit pack in Settings.`,
  }
}

/** Hold a slot for this run. Call in the same transaction as the authorisation. */
export async function reserveGeneration(
  tx: Db,
  input: { userId: string; runId: string; source: ChargeSource; holdMs: number },
  now = new Date()
): Promise<void> {
  // A retried run reuses its id, so its released slot is taken up again.
  await tx
    .prepare(
      `INSERT INTO pilot_generation_charges (run_id, user_id, source, status, created_at, expires_at)
       VALUES (?, ?, ?, 'reserved', ?, ?)
       ON CONFLICT (run_id) DO UPDATE SET source = excluded.source, status = 'reserved',
         created_at = excluded.created_at, expires_at = excluded.expires_at
       WHERE pilot_generation_charges.status <> 'settled'`
    )
    .run(
      input.runId,
      input.userId,
      input.source,
      now.toISOString(),
      new Date(now.getTime() + input.holdMs).toISOString()
    )
}

/** Charge for a success. Settling the same run twice charges once. */
export async function settleGeneration(
  tx: Db,
  userId: string,
  runId: string,
  now = new Date()
): Promise<void> {
  await lockUser(tx, userId)
  const charge = await tx
    .prepare(
      `UPDATE pilot_generation_charges SET status = 'settled', settled_at = ?
       WHERE run_id = ? AND user_id = ? AND status = 'reserved' RETURNING source`
    )
    .get(now.toISOString(), runId, userId)
  if (charge?.source === 'credit') await consumeCredit(tx, userId)
}

/** Give the slot back after a failed call. */
export async function releaseGeneration(db: Db, runId: string): Promise<void> {
  await db
    .prepare(
      `UPDATE pilot_generation_charges SET status = 'released' WHERE run_id = ? AND status = 'reserved'`
    )
    .run(runId)
}

/** How long a run may hold its slot. Longer than any call that can still answer. */
export function holdMsFor(timeoutMs: number): number {
  return Math.max(180_000, timeoutMs + 60_000)
}
