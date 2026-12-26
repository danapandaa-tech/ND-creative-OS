/**
 * "Export my data" and "Delete my account" (GDPR Articles 15 and 17).
 *
 * One table list drives both, so what a person can download and what gets erased
 * cannot drift apart. tests/account-data.test.ts reads the live schema and fails
 * when a table with a user_id is missing here.
 */
import { verifyPassword } from '../auth/index.ts'
import type { Publisher } from '../automation/composio.ts'
import type { Db } from '../db/client.ts'
import * as repo from '../db/repo.ts'

/**
 * Children before parents, so rows can be deleted in this order. `secret` columns
 * are credentials or their hashes: they are erased, but never exported.
 */
export const ACCOUNT_TABLES: { name: string; secret?: string[] }[] = [
  { name: 'audit_log' },
  { name: 'telegram_outbox' },
  { name: 'telegram_choices' },
  { name: 'telegram_link_codes', secret: ['code_hash'] },
  { name: 'telegram_links' },
  { name: 'pilot_automation_runs' },
  { name: 'pilot_automation_schedules' },
  { name: 'pilot_generation_charges' },
  { name: 'stripe_grants' },
  { name: 'pilot_owner_codes', secret: ['code_hash'] },
  { name: 'user_entitlements' },
  { name: 'pilot_user_buffer_keys', secret: ['key_ciphertext'] },
  { name: 'pilot_password_resets', secret: ['token_hash'] },
  { name: 'mcp_tokens', secret: ['token_hash'] },
  // A session id is the cookie value itself.
  { name: 'sessions', secret: ['id'] },
  { name: 'content_drafts' },
  { name: 'facts' },
  { name: 'pilot_energy' },
  { name: 'spark_results' },
  { name: 'next_actions' },
  { name: 'model_runs' },
  { name: 'messages' },
  { name: 'conversations' },
  { name: 'projects' },
]

/** Messages sent to a linked chat before it was matched to an account carry no user id. */
const UNOWNED_OUTBOX = `user_id IS NULL AND chat_id IN (SELECT telegram_chat_id FROM telegram_links WHERE user_id = ?)`

/** Everything stored about one account, soft-deleted rows included. Null if it is gone. */
export async function exportAccount(db: Db, userId: string) {
  return db.transaction(async (tx) => {
    const user = await repo.getUserById(tx, userId)
    if (!user) return null

    const records: Record<string, Record<string, unknown>[]> = {}
    for (const { name, secret = [] } of ACCOUNT_TABLES) {
      const rows = await tx.prepare(`SELECT * FROM ${name} WHERE user_id = ?`).all(userId)
      records[name] = rows.map((row) =>
        Object.fromEntries(Object.entries(row).filter(([column]) => !secret.includes(column)))
      )
    }
    records.telegram_outbox.push(
      ...(await tx.prepare(`SELECT * FROM telegram_outbox WHERE ${UNOWNED_OUTBOX}`).all(userId))
    )
    records.stripe_unmatched = await tx
      .prepare('SELECT * FROM stripe_unmatched WHERE LOWER(email) = ?')
      .all(user.email)

    return {
      format: 'creator-os-account-export',
      version: 1,
      exportedAt: repo.nowIso(),
      account: repo.toPublicUser(user),
      records,
    }
  })
}

export type DeleteResult = { ok: true } | { ok: false; reason: 'wrong_password' | 'connections' }

/**
 * Permanently erase an account. The social logins held by Composio go first: once
 * the user id is gone nothing could find them again, so if that fails the account
 * is left in place for another try.
 */
export async function deleteAccount(
  db: Db,
  userId: string,
  password: string,
  publisher: Publisher | null
): Promise<DeleteResult> {
  const user = await repo.getUserById(db, userId)
  if (!user || !verifyPassword(password, user.passwordHash)) return { ok: false, reason: 'wrong_password' }

  try {
    await publisher?.removeUser(userId)
  } catch (error) {
    console.error('[account] could not remove connected accounts', error)
    return { ok: false, reason: 'connections' }
  }

  await db.transaction(async (tx) => {
    // The account lock waits for a scheduled post or purchase that is mid-write.
    await tx.prepare('UPDATE users SET id = id WHERE id = ?').run(userId)
    await tx.prepare(`DELETE FROM telegram_outbox WHERE ${UNOWNED_OUTBOX}`).run(userId)
    for (const { name } of ACCOUNT_TABLES) {
      await tx.prepare(`DELETE FROM ${name} WHERE user_id = ?`).run(userId)
    }
    // An unclaimed payment stays on record for the accounts, but no longer names anyone.
    await tx.prepare('UPDATE stripe_unmatched SET email = NULL WHERE LOWER(email) = ?').run(user.email)
    await tx.prepare('DELETE FROM users WHERE id = ?').run(userId)
  })
  return { ok: true }
}
