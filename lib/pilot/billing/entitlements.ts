/**
 * Entitlements: premium flag and generation credit balance per user.
 *
 * Granting is idempotent at the call site (webhook dedupes by event id
 * before calling), and grants are additive so a user who buys both the
 * credit pack and premium keeps everything they paid for.
 */
import type { Db } from '../db/client.ts'

export interface Entitlement {
  userId: string
  premium: boolean
  credits: number
}

export async function getEntitlement(db: Db, userId: string): Promise<Entitlement> {
  const row = (await db
    .prepare('SELECT premium, credits FROM user_entitlements WHERE user_id = ?')
    .get(userId)) as { premium: number; credits: number } | undefined
  return { userId, premium: !!row?.premium, credits: row?.credits ?? 0 }
}

export async function grantPremium(db: Db, userId: string): Promise<void> {
  const now = new Date().toISOString()
  await db.prepare(
    `INSERT INTO user_entitlements (user_id, premium, credits, updated_at)
     VALUES (?, 1, 0, ?)
     ON CONFLICT(user_id) DO UPDATE SET premium = 1, updated_at = excluded.updated_at`
  ).run(userId, now)
}

export async function grantCredits(db: Db, userId: string, amount: number): Promise<void> {
  if (amount <= 0) return
  const now = new Date().toISOString()
  // `credits` alone is ambiguous in Postgres here, so the column is qualified.
  await db.prepare(
    `INSERT INTO user_entitlements (user_id, premium, credits, updated_at)
     VALUES (?, 0, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET credits = user_entitlements.credits + excluded.credits, updated_at = excluded.updated_at`
  ).run(userId, amount, now)
}

export async function revokePremium(db: Db, userId: string): Promise<void> {
  await db
    .prepare('UPDATE user_entitlements SET premium = 0, updated_at = ? WHERE user_id = ?')
    .run(new Date().toISOString(), userId)
}

/** Take credits back after a refund. Never below zero: used credits stay used. */
export async function removeCredits(db: Db, userId: string, amount: number): Promise<void> {
  await db
    .prepare(
      `UPDATE user_entitlements SET credits = CASE WHEN credits > ? THEN credits - ? ELSE 0 END, updated_at = ?
       WHERE user_id = ?`
    )
    .run(amount, amount, new Date().toISOString(), userId)
}

/** Spend one credit. Returns false when the balance is insufficient. */
export async function consumeCredit(db: Db, userId: string): Promise<boolean> {
  const now = new Date().toISOString()
  const res = await db
    .prepare(
      `UPDATE user_entitlements SET credits = credits - 1, updated_at = ?
       WHERE user_id = ? AND credits > 0`
    )
    .run(now, userId)
  return res.changes > 0
}
