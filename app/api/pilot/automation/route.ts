/** Scheduled posting: read the whole panel's state, or create a schedule. */
import { NextResponse } from 'next/server'
import { getDb } from '@/lib/pilot/db/client.ts'
import { getPublisher } from '@/lib/pilot/automation/composio.ts'
import { createSchedule, listRuns, listSchedules, takenDraftIds } from '@/lib/pilot/automation/schedules.ts'
import type { ConnectionInfo } from '@/lib/pilot/automation/types.ts'
import { publishingEnabled } from '@/lib/pilot/publishing.ts'
import { requireUser } from '@/lib/pilot/web/session.ts'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET() {
  const auth = await requireUser(getDb())
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 })

  const publisher = getPublisher()
  let connections: ConnectionInfo[] = []
  let connectionError: string | null = null
  if (publisher) {
    try {
      connections = await publisher.connections(auth.userId)
    } catch (error) {
      // Schedules and history are ours, so they still load while Composio is down.
      console.error('[automation] could not read connections', error)
      connectionError = 'Could not check your connected accounts. Try again in a moment.'
    }
  }
  return NextResponse.json({
    ok: true,
    configured: publisher !== null,
    publishingEnabled: publishingEnabled(),
    connections,
    connectionError,
    schedules: await listSchedules(auth.db, auth.userId),
    runs: await listRuns(auth.db, auth.userId),
    takenDraftIds: await takenDraftIds(auth.db, auth.userId),
  })
}

export async function POST(request: Request) {
  const auth = await requireUser(getDb())
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 })
  if (!publishingEnabled()) {
    return NextResponse.json(
      { ok: false, code: 'publishing_disabled', error: 'Publishing is switched off on this server, so nothing can be scheduled.' },
      { status: 403 }
    )
  }
  const publisher = getPublisher()
  if (!publisher) {
    return NextResponse.json({ ok: false, error: 'Automation is not set up on this server.' }, { status: 503 })
  }

  const body = await request.json().catch(() => null)
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ ok: false, error: 'Send JSON.' }, { status: 400 })
  }
  try {
    const connections = await publisher.connections(auth.userId)
    if (!connections.some((c) => c.channel === body.channel && c.connected)) {
      return NextResponse.json({ ok: false, error: 'Connect that account first.' }, { status: 409 })
    }
  } catch (error) {
    console.error('[automation] could not read connections', error)
    return NextResponse.json({ ok: false, error: 'Could not check your connected account. Try again.' }, { status: 502 })
  }
  const result = await createSchedule(auth.db, auth.userId, body)
  return result.ok
    ? NextResponse.json(result)
    : NextResponse.json({ ok: false, error: result.error }, { status: result.status })
}
