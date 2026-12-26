/**
 * The owner code: unlimited AI replies for the person running the app.
 *
 * It lives in the server environment, works for one account only, and is off
 * when unset or too short to resist guessing.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { reserveAttempt } from '../auth/limits.ts'
import type { Db } from '../db/client.ts'
import { grantPremium } from './entitlements.ts'

const MIN_LENGTH = 20

const hash = (text: string) => createHash('sha256').update(text).digest()

export async function redeemOwnerCode(
  db: Db,
  userId: string,
  code: string,
  expected = process.env.PILOT_OWNER_CODE
): Promise<'ok' | 'wrong' | 'used' | 'too_many'> {
  if (!(await reserveAttempt(db, 'owner-code', userId, 5, 60))) return 'too_many'
  const secret = expected?.trim() ?? ''
  const given = hash(code.trim())
  if (secret.length < MIN_LENGTH || !timingSafeEqual(given, hash(secret))) return 'wrong'

  return db.transaction(async (tx) => {
    const key = given.toString('hex')
    await tx
      .prepare(
        `INSERT INTO pilot_owner_codes (code_hash, user_id, created_at) VALUES (?, ?, ?)
         ON CONFLICT (code_hash) DO NOTHING`
      )
      .run(key, userId, new Date().toISOString())
    const row = await tx.prepare('SELECT user_id FROM pilot_owner_codes WHERE code_hash = ?').get(key)
    if (row?.user_id !== userId) return 'used'
    await grantPremium(tx, userId)
    return 'ok'
  })
}
