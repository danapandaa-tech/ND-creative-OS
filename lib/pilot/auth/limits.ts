import { createHash } from 'node:crypto'
import type { Db } from '../db/client.ts'

/** Per-account attempt budget shared by all application instances. */
export async function reserveAttempt(db: Db, action: string, subject: string, limit: number, minutes: number) {
  const bucket = createHash('sha256').update(action + ':' + subject.trim().toLowerCase()).digest('hex')
  const now = new Date()
  const expiry = new Date(now.getTime() + minutes * 60000).toISOString()
  await db.prepare('DELETE FROM pilot_request_limits WHERE expires_at <= ?').run(now.toISOString())
  const row = await db.prepare(
    `INSERT INTO pilot_request_limits (bucket, expires_at, attempts) VALUES (?, ?, 1)
     ON CONFLICT (bucket) DO UPDATE SET attempts = pilot_request_limits.attempts + 1
     RETURNING attempts`
  ).get(bucket, expiry)
  return row.attempts <= limit
}
