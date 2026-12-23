/**
 * Password reset completion endpoint.
 *
 * Validates the emailed token (hash lookup, expiry, single-use via atomic
 * consume), rehashes the new password with the same scrypt scheme used at
 * registration (lib/pilot/auth/index.ts), and revokes all existing sessions so
 * a reset also signs out every other device.
 */
import { NextResponse } from 'next/server'
import { getDb } from '@/lib/pilot/db/client.ts'
import * as repo from '@/lib/pilot/db/repo.ts'
import { hashPassword } from '@/lib/pilot/auth/index.ts'
import { consumePasswordResetToken } from '@/lib/pilot/auth/password-reset.ts'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const ERROR_TEXT: Record<string, string> = {
  invalid_token: 'That reset link is not valid. Request a fresh one from the sign-in page.',
  expired: 'That reset link has expired. Request a fresh one from the sign-in page.',
  already_used: 'That reset link has already been used. Request a fresh one from the sign-in page.',
  weak_password: 'Use at least 10 characters for your password.',
}

export async function POST(request: Request) {
  let body: any
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ ok: false, error: 'Send JSON.' }, { status: 400 })
  }

  const token = String(body?.token || '')
  const password = String(body?.password || '')
  if (!token) {
    return NextResponse.json({ ok: false, error: ERROR_TEXT.invalid_token }, { status: 400 })
  }
  if (password.length < 10) {
    return NextResponse.json({ ok: false, error: ERROR_TEXT.weak_password }, { status: 400 })
  }

  const db = getDb()
  return db.transaction(async db => {
    const result = await consumePasswordResetToken(db, token)
    if (!result.ok) {
      return NextResponse.json(
        { ok: false, error: ERROR_TEXT[result.reason] ?? ERROR_TEXT.invalid_token },
        { status: 400 }
      )
    }

    const updated = await repo.updateUserPasswordHash(db, result.userId, hashPassword(password))
    if (!updated) {
      throw new Error('Reset account unavailable')
    }

    await db.prepare('UPDATE pilot_password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL')
      .run(repo.nowIso(), result.userId)
    await repo.revokeAllSessionsForUser(db, result.userId)
    await repo.audit(db, { userId: result.userId, action: 'password_reset.completed' })

    return NextResponse.json({ ok: true })
  }).catch(() => NextResponse.json(
    { ok: false, error: 'Could not confirm the reset. Try signing in or request a new link.' },
    { status: 503 }
  ))
}
