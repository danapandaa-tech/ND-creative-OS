/**
 * Vercel Cron entry point for scheduled posts (see `crons` in vercel.json).
 *
 * Vercel sends CRON_SECRET as a bearer token. With no secret configured the
 * route refuses everyone rather than running open.
 */
import { NextResponse } from 'next/server'
import { getDb } from '@/lib/pilot/db/client.ts'
import { isAuthorizedCron } from '@/lib/pilot/automation/cron-auth.ts'
import { getPublisher } from '@/lib/pilot/automation/composio.ts'
import { runDueSchedules } from '@/lib/pilot/automation/runner.ts'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function GET(request: Request) {
  if (!process.env.CRON_SECRET) {
    return NextResponse.json({ ok: false, error: 'Cron is not configured.' }, { status: 503 })
  }
  if (!isAuthorizedCron(request.headers.get('authorization'))) {
    return NextResponse.json({ ok: false }, { status: 401 })
  }
  try {
    const summary = await runDueSchedules(getDb(), getPublisher())
    console.log('[automation]', JSON.stringify(summary))
    return NextResponse.json({ ok: true, ...summary })
  } catch (error) {
    console.error('[automation] runner failed', error)
    return NextResponse.json({ ok: false, error: 'runner_failed' }, { status: 500 })
  }
}
