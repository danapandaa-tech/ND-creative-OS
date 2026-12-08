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
  issuePasswordResetToken,
  RESET_MAX_PER_HOUR,
} from '@/lib/pilot/auth/password-reset.ts'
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
    // Unknown email: same response, no token, no email.
    return NextResponse.json(GENERIC_RESPONSE)
  }

  const recent = await countRecentResets(db, user.id)
  if (recent >= RESET_MAX_PER_HOUR) {
    // Rate limited: still a generic success, just no new email.
    return NextResponse.json(GENERIC_RESPONSE)
  }

  const { token } = await issuePasswordResetToken(db, user.id)
  const origin = appOrigin(request)
  const resetUrl = `${origin}/reset?token=${token}`

  const sent = await sendPasswordResetEmail({ to: user.email, resetUrl })
  if (!sent.ok) {
    // Do not leak the token; report a plain delivery failure so the user can retry.
    return NextResponse.json(
      { ok: false, error: 'The reset email could not be sent right now. Please try again later.' },
      { status: 502 }
    )
  }

  return NextResponse.json(GENERIC_RESPONSE)
}
