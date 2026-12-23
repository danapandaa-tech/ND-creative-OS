/**
 * Password reset tokens for the pilot.
 *
 * Mirrors the Telegram link-code design: the plaintext token (32 random bytes,
 * hex) exists only in the emailed link; the database stores only its SHA-256
 * hash. Tokens expire after 30 minutes and are single-use, enforced by an
 * atomic conditional UPDATE so concurrent redemptions cannot both succeed.
 *
 * The forgot endpoint is rate-limited naively per user: at most
 * RESET_MAX_PER_HOUR reset emails per account per rolling hour.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { Db } from '../db/client.ts'
import * as repo from '../db/repo.ts'

export const RESET_TOKEN_TTL_MS = 30 * 60 * 1000
export const RESET_MAX_PER_HOUR = 3

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export interface IssuedResetToken {
  token: string
  expiresAt: string
}

/**
 * Issue a reset token for a user. Any previous unused tokens for that user are
 * invalidated first, so at most one reset link is live per account.
 */
export async function issuePasswordResetToken(
  db: Db,
  userId: string,
  staged = false
): Promise<IssuedResetToken> {
  if (!staged) await db
    .prepare('UPDATE pilot_password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL')
    .run(repo.nowIso(), userId)

  const token = randomBytes(32).toString('hex')
  const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS).toISOString()
  await db
    .prepare(
      `INSERT INTO pilot_password_resets (id, user_id, token_hash, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?)`
    )
    .run(randomUUID(), userId, (staged ? 'pending:' : '') + sha256(token), repo.nowIso(), expiresAt)
  await repo.audit(db, {
    userId,
    action: 'password_reset.requested',
    detail: `expires ${expiresAt}`,
  })
  return { token, expiresAt }
}

/** A staged hash cannot redeem until the provider accepts the email. */
export async function finishDelivery(db: Db, userId: string, token: string, sent: boolean) {
  const hash = sha256(token)
  const pending = 'pending:' + hash
  await db.transaction(async tx => {
    await tx.prepare('UPDATE users SET id = id WHERE id = ?').run(userId)
    if (!sent) {
      await tx.prepare('DELETE FROM pilot_password_resets WHERE user_id = ? AND token_hash = ?')
        .run(userId, pending)
      return
    }
    const changed = await tx.prepare(
      'UPDATE pilot_password_resets SET token_hash = ? WHERE user_id = ? AND token_hash = ? AND used_at IS NULL'
    ).run(hash, userId, pending)
    if (changed.changes) {
      await tx.prepare(
        'UPDATE pilot_password_resets SET used_at = ? WHERE user_id = ? AND token_hash <> ? AND used_at IS NULL'
      ).run(repo.nowIso(), userId, hash)
    }
  })
}

/** Count reset tokens issued for a user in the last hour (rate limit input). */
export async function countRecentResets(db: Db, userId: string): Promise<number> {
  const since = new Date(Date.now() - 60 * 60 * 1000).toISOString()
  const row = (await db
    .prepare(
      'SELECT COUNT(*) AS n FROM pilot_password_resets WHERE user_id = ? AND created_at >= ?'
    )
    .get(userId, since)) as any
  return Number(row?.n ?? 0)
}

export type ResetTokenFailure = 'invalid_token' | 'expired' | 'already_used'

export type ResetTokenResult =
  | { ok: true; userId: string }
  | { ok: false; reason: ResetTokenFailure }

/**
 * Redeem a reset token. Single-use and time-bounded; the consume is a single
 * conditional UPDATE whose change-count is atomic on both SQLite and Postgres
 * (same reasoning as consumeTelegramLinkCode in lib/pilot/auth/index.ts).
 */
export async function consumePasswordResetToken(
  db: Db,
  token: string
): Promise<ResetTokenResult> {
  const cleaned = token.trim()
  if (!/^[0-9a-f]{64}$/i.test(cleaned)) return { ok: false, reason: 'invalid_token' }

  const row = (await db
    .prepare('SELECT * FROM pilot_password_resets WHERE token_hash = ?')
    .get(sha256(cleaned))) as any

  if (!row) return { ok: false, reason: 'invalid_token' }
  if (row.used_at) return { ok: false, reason: 'already_used' }
  if (new Date(row.expires_at).getTime() <= Date.now()) return { ok: false, reason: 'expired' }

  const res = await db
    .prepare('UPDATE pilot_password_resets SET used_at = ? WHERE id = ? AND used_at IS NULL')
    .run(repo.nowIso(), row.id)
  if (Number(res.changes) === 0) return { ok: false, reason: 'already_used' }

  return { ok: true, userId: row.user_id }
}
