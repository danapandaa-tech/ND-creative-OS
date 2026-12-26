/** Record how much energy the signed-in person has today. No model call. */
import { NextResponse } from 'next/server'
import { getDb } from '@/lib/pilot/db/client.ts'
import * as repo from '@/lib/pilot/db/repo.ts'
import { isEnergyLevel } from '@/lib/pilot/cognitive/energy.ts'
import { requireUser } from '@/lib/pilot/web/session.ts'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  const auth = await requireUser(getDb())
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 })

  const body = await request.json().catch(() => null)
  if (!isEnergyLevel(body?.level)) {
    return NextResponse.json({ ok: false, error: 'Pick one of the four energy levels.' }, { status: 400 })
  }
  const energy = await repo.saveEnergy(auth.db, auth.userId, body.level, 'tap')
  return NextResponse.json({ ok: true, energy })
}
