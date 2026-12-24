/** Pause, resume or delete one schedule. Ownership is part of every query. */
import { NextResponse } from 'next/server'
import { getDb } from '@/lib/pilot/db/client.ts'
import { changeSchedule } from '@/lib/pilot/automation/schedules.ts'
import { publishingEnabled } from '@/lib/pilot/publishing.ts'
import { requireUser } from '@/lib/pilot/web/session.ts'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Context = { params: Promise<{ id: string }> }

async function change(context: Context, action: 'pause' | 'resume' | 'delete') {
  const auth = await requireUser(getDb())
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 })
  // Stopping is always allowed. Starting again needs publishing to be on.
  if (action === 'resume' && !publishingEnabled()) {
    return NextResponse.json(
      { ok: false, code: 'publishing_disabled', error: 'Publishing is switched off on this server.' },
      { status: 403 }
    )
  }
  const { id } = await context.params
  const result = await changeSchedule(auth.db, auth.userId, id, action)
  return result.ok
    ? NextResponse.json(result)
    : NextResponse.json({ ok: false, error: result.error }, { status: result.status })
}

export async function PATCH(request: Request, context: Context) {
  const body = await request.json().catch(() => null)
  if (body?.action !== 'pause' && body?.action !== 'resume') {
    return NextResponse.json({ ok: false, error: 'Action must be pause or resume.' }, { status: 400 })
  }
  return change(context, body.action)
}

export async function DELETE(_request: Request, context: Context) {
  return change(context, 'delete')
}
