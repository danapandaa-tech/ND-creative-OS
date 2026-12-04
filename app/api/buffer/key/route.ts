/**
 * Per-user Buffer API key management (BYOK).
 *
 * GET    → { connected, keyHint }   — never the key itself, at most "…last4"
 * POST   → { apiKey } — validates, encrypts (AES-256-GCM, key derived from
 *          PILOT_ADMIN_SECRET), upserts into pilot_user_buffer_keys, then
 *          live-tests the key against Buffer getChannels and returns the
 *          channel list so the UI can confirm what just connected.
 * DELETE → removes the user's stored key.
 *
 * Identity comes from the session cookie only (requireUser); no route here
 * accepts a user id from the request. Keys are never logged and never appear
 * in a response body.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getDb } from '@/lib/pilot/db/client.ts'
import { requireUser } from '@/lib/pilot/web/session.ts'
import {
  deleteUserBufferKey,
  getUserBufferKey,
  keyHint,
  setUserBufferKey,
} from '@/lib/pilot/buffer/keys.ts'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const BUFFER_API_URL = 'https://api.buffer.com'

const ORGANIZATIONS_QUERY = `query GetOrganizations { account { organizations { id name } } }`

async function bufferGraphQL(query: string, apiKey: string) {
  const response = await fetch(BUFFER_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({ query }),
  })
  if (!response.ok) {
    throw new Error(`Buffer API error: ${response.status}`)
  }
  return response.json()
}

// Buffer's API requires channels(input: { organizationId }), so resolve the
// key's organization first, then query that organization's channels.
async function bufferGetChannels(apiKey: string) {
  const orgs = await bufferGraphQL(ORGANIZATIONS_QUERY, apiKey)
  if (orgs.errors) throw new Error(orgs.errors[0].message)
  const orgId = orgs.data?.account?.organizations?.[0]?.id
  if (!orgId) throw new Error('No Buffer organization found for this API key.')
  const result = await bufferGraphQL(
    `query GetChannels { channels(input: { organizationId: ${JSON.stringify(orgId)} }) { id name service avatar } }`,
    apiKey
  )
  if (result.errors) throw new Error(result.errors[0].message)
  return result
}

export async function GET() {
  const auth = await requireUser(getDb())
  if (!auth.ok) {
    return NextResponse.json({ code: 'unauthenticated', error: auth.error }, { status: 401 })
  }

  try {
    const key = await getUserBufferKey(auth.db, auth.userId)
    return NextResponse.json({
      connected: key !== null,
      keyHint: key ? keyHint(key) : null,
    })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireUser(getDb())
  if (!auth.ok) {
    return NextResponse.json({ code: 'unauthenticated', error: auth.error }, { status: 401 })
  }

  try {
    const body = await request.json().catch(() => ({}))
    const apiKey = typeof body?.apiKey === 'string' ? body.apiKey.trim() : ''
    if (!apiKey) {
      return NextResponse.json(
        { code: 'key_required', error: 'Paste a Buffer API key first.' },
        { status: 400 }
      )
    }

    // Live-test the key before storing it, so a typo never ends up "connected".
    let channels: unknown[] = []
    try {
      const result = await bufferGetChannels(apiKey)
      if (result.errors?.length) {
        return NextResponse.json(
          {
            code: 'buffer_rejected_key',
            error: `Buffer rejected this key: ${result.errors[0].message}`,
          },
          { status: 400 }
        )
      }
      channels = result.data?.channels || []
    } catch (err) {
      return NextResponse.json(
        {
          code: 'buffer_unreachable',
          error:
            err instanceof Error
              ? `Could not verify the key with Buffer: ${err.message}`
              : 'Could not verify the key with Buffer.',
        },
        { status: 502 }
      )
    }

    await setUserBufferKey(auth.db, auth.userId, apiKey)

    return NextResponse.json({
      connected: true,
      keyHint: keyHint(apiKey),
      channels,
    })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

export async function DELETE() {
  const auth = await requireUser(getDb())
  if (!auth.ok) {
    return NextResponse.json({ code: 'unauthenticated', error: auth.error }, { status: 401 })
  }

  try {
    const removed = await deleteUserBufferKey(auth.db, auth.userId)
    return NextResponse.json({ connected: false, removed })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}
