/** Redeem the owner code for the signed-in account. */
import { NextResponse } from 'next/server'
import { redeemOwnerCode } from '@/lib/pilot/billing/owner-code.ts'
import { getDb } from '@/lib/pilot/db/client.ts'
import { requireUser } from '@/lib/pilot/web/session.ts'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const REFUSALS = {
  wrong: { status: 400, error: 'That code does not match. Check it and try again.' },
  used: { status: 409, error: 'That code is already in use on another account.' },
  too_many: { status: 429, error: 'Too many tries. Wait an hour and try again.' },
}

export async function POST(request: Request) {
  const auth = await requireUser(getDb())
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 })

  const body = await request.json().catch(() => null)
  const code = typeof body?.code === 'string' ? body.code.slice(0, 200) : ''
  const result = await redeemOwnerCode(auth.db, auth.userId, code)
  if (result === 'ok') return NextResponse.json({ ok: true })
  const { status, error } = REFUSALS[result]
  return NextResponse.json({ ok: false, error }, { status })
}
