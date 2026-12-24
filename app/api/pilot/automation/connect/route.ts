/** Connect or disconnect a social account through Composio's hosted sign-in. */
import { NextResponse } from 'next/server'
import { getDb } from '@/lib/pilot/db/client.ts'
import { getPublisher } from '@/lib/pilot/automation/composio.ts'
import { requireUser } from '@/lib/pilot/web/session.ts'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

async function handle(request: Request, action: 'connect' | 'disconnect') {
  const auth = await requireUser(getDb())
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 })
  const publisher = getPublisher()
  if (!publisher) {
    return NextResponse.json({ ok: false, error: 'Automation is not set up on this server.' }, { status: 503 })
  }
  const body = await request.json().catch(() => null)
  const channel = publisher.availableChannels().find((c) => c === body?.channel)
  if (!channel) return NextResponse.json({ ok: false, error: 'That channel is not available.' }, { status: 400 })

  try {
    if (action === 'disconnect') {
      await publisher.disconnect(auth.userId, channel)
      return NextResponse.json({ ok: true })
    }
    const origin = process.env.PILOT_APP_URL?.trim() || new URL(request.url).origin
    return NextResponse.json({ ok: true, url: await publisher.connect(auth.userId, channel, origin) })
  } catch (error) {
    console.error(`[automation] ${action} failed`, error)
    return NextResponse.json({ ok: false, error: `Could not ${action} that account. Try again.` }, { status: 502 })
  }
}

export async function POST(request: Request) {
  return handle(request, 'connect')
}

export async function DELETE(request: Request) {
  return handle(request, 'disconnect')
}
