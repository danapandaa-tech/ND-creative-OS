import { reserveAttempt } from '@/lib/pilot/auth/limits.ts'
import { NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import { getDb } from '@/lib/pilot/db/client.ts'
import * as repo from '@/lib/pilot/db/repo.ts'
import { registerAccount, signIn, SESSION_TTL_MS } from '@/lib/pilot/auth/index.ts'
import { clearedSessionCookie, sessionCookie } from '@/lib/pilot/web/session.ts'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const ERROR_TEXT: Record<string, string> = {
  invalid_email: 'That does not look like an email address.',
  weak_password: 'Use at least 10 characters for your password.',
  email_taken: 'That email already has a pilot account. Sign in instead.',
  invalid_credentials: 'Email and password do not match.',
}

export async function POST(request: Request) {
  try {
    return await processAuth(request)
  } catch (error) {
    if ((error as { code?: string })?.code === '23505' &&
        (error as { constraint?: string }).constraint === 'users_email_key') {
      return NextResponse.json({ ok: false, error: ERROR_TEXT.email_taken }, { status: 409 })
    }
    console.error('Account operation failed', (error as { code?: string })?.code ?? 'unknown')
    return NextResponse.json({ ok: false, error: 'We could not confirm your session. Please try signing in again.' }, { status: 503 })
  }
}

async function processAuth(request: Request) {
  let body: any
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ ok: false, error: 'Send JSON.' }, { status: 400 })
  }

  const action = String(body?.action || 'signin')
  const db = getDb()
  const store = await cookies()

  if (action === 'signout') {
    const sessionId = store.get('cop_session')?.value
    if (sessionId) await repo.revokeSession(db, sessionId)
    store.set(clearedSessionCookie())
    return NextResponse.json({ ok: true })
  }

  if (action !== 'signin' && action !== 'register') {
    return NextResponse.json({ ok: false, error: 'Unknown action.' }, { status: 400 })
  }

  const email = String(body?.email || '')
  const password = String(body?.password || '')
  const displayName = body?.displayName ? String(body.displayName) : undefined

  if (!await reserveAttempt(db, action, email, 12, 15)) {
    return NextResponse.json({ ok: false, error: 'Too many attempts. Please try again in 15 minutes.' }, { status: 429 })
  }
  const result = await db.transaction(async tx => {
    if (action === 'register') {
      const created = await registerAccount(tx, { email, password, displayName })
      if (!created.ok || !created.userId) return { error: created.error }
      const session = await repo.createSession(tx, created.userId, SESSION_TTL_MS)
      const user = await repo.getUserById(tx, created.userId)
      if (!user) throw new Error('Incomplete registration')
      return { sessionId: session.id, user }
    }
    // Serialize session creation against password changes on Postgres.
    await tx.prepare('UPDATE users SET id = id WHERE email = ?').run(email.trim().toLowerCase())
    const signed = await signIn(tx, { email, password })
    if (!signed.ok || !signed.sessionId) return { error: signed.error }
    const user = await repo.getUserById(tx, signed.userId!)
    if (!user) throw new Error('Incomplete sign-in')
    return { sessionId: signed.sessionId, user }
  })
  if (!result.sessionId) {
    return NextResponse.json(
      { ok: false, error: ERROR_TEXT[result.error ?? ''] ?? 'Could not confirm the account.' },
      { status: result.error === 'invalid_credentials' ? 401 : 400 }
    )
  }
  const { user } = result
  store.set(sessionCookie(result.sessionId, Math.floor(SESSION_TTL_MS / 1000)))

  return NextResponse.json({
    ok: true,
    user: user ? { id: user.id, email: user.email, displayName: user.displayName } : null,
  })
}
