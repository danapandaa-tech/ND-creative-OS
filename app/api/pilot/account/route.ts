/**
 * The signed-in person's own data.
 *
 * GET    → everything stored about the account, as a JSON download
 * DELETE → { password } erases the account for good and signs this browser out
 *
 * The account comes from the session cookie only.
 */
import { NextResponse } from 'next/server'
import { deleteAccount, exportAccount } from '@/lib/pilot/account/data.ts'
import { reserveAttempt } from '@/lib/pilot/auth/limits.ts'
import { getPublisher } from '@/lib/pilot/automation/composio.ts'
import { getDb } from '@/lib/pilot/db/client.ts'
import { clearedSessionCookie, requireUser } from '@/lib/pilot/web/session.ts'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const fail = (error: string, status: number) => NextResponse.json({ ok: false, error }, { status })

export async function GET() {
  const auth = await requireUser(getDb())
  if (!auth.ok) return fail(auth.error, 401)
  if (!(await reserveAttempt(auth.db, 'export', auth.userId, 10, 60))) {
    return fail('Too many downloads. Please try again in an hour.', 429)
  }
  const data = await exportAccount(auth.db, auth.userId)
  if (!data) return fail('This account no longer exists.', 404)

  // Streamed, because Vercel refuses a buffered response over 4.5 MB.
  return new Response(new Blob([JSON.stringify(data, null, 2)]).stream(), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="creator-os-export-${data.exportedAt.slice(0, 10)}.json"`,
      'Cache-Control': 'no-store',
    },
  })
}

export async function DELETE(request: Request) {
  const auth = await requireUser(getDb())
  if (!auth.ok) return fail(auth.error, 401)

  const body = await request.json().catch(() => null)
  const password = typeof body?.password === 'string' ? body.password : ''
  if (!password) return fail('Enter your password to delete your account.', 400)
  if (!(await reserveAttempt(auth.db, 'delete-account', auth.userId, 6, 15))) {
    return fail('Too many attempts. Please try again in 15 minutes.', 429)
  }

  try {
    const result = await deleteAccount(auth.db, auth.userId, password, getPublisher())
    if (!result.ok) {
      return result.reason === 'wrong_password'
        ? fail('That password is not right. Nothing was deleted.', 403)
        : fail('We could not disconnect your social accounts, so your account was not deleted. Please try again in a few minutes.', 502)
    }
  } catch (error) {
    console.error('[account] deletion failed', (error as { code?: string })?.code ?? 'unknown')
    return fail('Something went wrong and your account was not deleted. Please try again.', 503)
  }

  const response = NextResponse.json({ ok: true })
  response.cookies.set(clearedSessionCookie())
  return response
}
