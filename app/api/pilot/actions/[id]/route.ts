/** Finish, drop or reopen one next action. Free: no model call. */
import { NextResponse } from 'next/server'
import { getDb } from '@/lib/pilot/db/client.ts'
import { markActionStatus } from '@/lib/pilot/core/conversation.ts'
import { requireUser } from '@/lib/pilot/web/session.ts'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** 'proposed' is the undo. */
const STATUSES = ['done', 'discarded', 'proposed'] as const

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireUser(getDb())
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 })

  const body = await request.json().catch(() => null)
  const status = STATUSES.find((s) => s === body?.status)
  if (!status) {
    return NextResponse.json({ ok: false, error: `Status must be one of: ${STATUSES.join(', ')}.` }, { status: 400 })
  }
  const { id } = await params
  const result = await markActionStatus(getDb(), { userId: auth.userId, actionId: id, status })
  return result.ok
    ? NextResponse.json({ ok: true })
    : NextResponse.json({ ok: false, error: 'That next action could not be found.' }, { status: 404 })
}
