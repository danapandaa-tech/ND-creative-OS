/**
 * Password reset request endpoint.
 *
 * Always returns the same generic success, whether or not the email belongs to
 * an account, so the endpoint cannot be used to enumerate users. When the
 * account exists, a single-use 30-minute token is created and emailed via
 * AgentMail. Rate limit: at most RESET_MAX_PER_HOUR emails per account per
 * rolling hour (enforced server-side; excess requests silently succeed without
 * sending another email).
 */
import { NextResponse } from 'next/server'
import { getDb } from '@/lib/pilot/db/client.ts'
import * as repo from '@/lib/pilot/db/repo.ts'
import {
  countRecentResets,
  finishDelivery,
  issuePasswordResetToken,
  RESET_MAX_PER_HOUR,
} from '@/lib/pilot/auth/password-reset.ts'
import { reserveAttempt } from '@/lib/pilot/auth/limits.ts'
import { sendPasswordResetEmail } from '@/lib/pilot/email/agentmail.ts'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const GENERIC_RESPONSE = {
  ok: true,
  message: 'If that email has an account, a reset link is on its way.',
}

function appOrigin(request: Request): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL
  if (configured && configured.trim().length > 0) return configured.trim().replace(/\/$/, '')
  try {
    return new URL(request.url).origin
  } catch {
    return ''
  }
}

export async function POST(request: Request) {
  let body: any
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ ok: false, error: 'Send JSON.' }, { status: 400 })
  }

  const email = String(body?.email || '').trim().toLowerCase()
  if (!email) {
    return NextResponse.json({ ok: false, error: 'Enter your email address.' }, { status: 400 })
  }

  const db = getDb()
  const user = await repo.getUserByEmail(db, email)
  if (!user) {
    // Unknown email: same response, no token, no email. The log says why nothing
    // was sent, without the address, so a missing email can be explained.
    console.warn('Password reset not sent: no account with that email')
    return NextResponse.json(GENERIC_RESPONSE)
  }

  if (!await reserveAttempt(db, 'forgot', email, 6, 60)) {
    console.warn('Password reset not sent: too many requests')
    return NextResponse.json(GENERIC_RESPONSE)
  }
  const issued = await db.transaction(async tx => {
    await tx.prepare('UPDATE users SET id = id WHERE id = ?').run(user.id)
    if (await countRecentResets(tx, user.id) >= RESET_MAX_PER_HOUR) return null
    return issuePasswordResetToken(tx, user.id, true)
  })
  if (!issued) {
    console.warn('Password reset not sent: hourly email limit reached')
    return NextResponse.json(GENERIC_RESPONSE)
  }
  const { token } = issued
  const origin = appOrigin(request)
  const resetUrl = `${origin}/reset?token=${token}`

  const sent = await sendPasswordResetEmail({ to: user.email, resetUrl })
  await finishDelivery(db, user.id, token, sent.ok)
  if (!sent.ok) console.warn('Password reset delivery failed:', sent.error)
  return NextResponse.json(GENERIC_RESPONSE)
}
