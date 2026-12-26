/**
 * Durable state for the signed-in pilot user.
 *
 * The Brain Dump result survives a page refresh because it is read back from
 * SQLite here, not from localStorage. localStorage may still cache the draft
 * the user is typing, but the authoritative history is this response.
 */
import { NextResponse } from 'next/server'
import { getDb } from '@/lib/pilot/db/client.ts'
import { getAccess } from '@/lib/pilot/billing/access.ts'
import { isOpen } from '@/lib/pilot/core/directives.ts'
import * as repo from '@/lib/pilot/db/repo.ts'
import { currentEnergy } from '@/lib/pilot/cognitive/energy.ts'
import { translateSparkProfile } from '@/lib/pilot/cognitive/spark.ts'
import { describeReadiness, readModelConfig } from '@/lib/pilot/model/index.ts'
import { optionalUser } from '@/lib/pilot/web/session.ts'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const db = getDb()
  const { userId } = await optionalUser(db)
  const config = readModelConfig()
  const readiness = describeReadiness(config)

  if (!userId) {
    return NextResponse.json({ signedIn: false, model: null })
  }

  const url = new URL(request.url)
  const conversationId = url.searchParams.get('conversationId')

  const projects = await repo.listProjects(db, userId)
  const conversations = await repo.listConversations(db, userId, 100)
  const activeConversationId =
    conversationId ?? conversations.find((c) => c.status === 'active')?.id ?? conversations[0]?.id ?? null

  const user = await repo.getUserById(db, userId)
  const messages = activeConversationId ? await repo.listMessages(db, userId, activeConversationId, 100) : []
  const latest = activeConversationId
    ? await repo.latestActionForConversation(db, userId, activeConversationId)
    : null
  const latestAction = latest && isOpen(latest) ? latest : null
  const openActions = await repo.listOpenActions(db, userId, null, 25)
  const facts = await repo.listFacts(db, userId, undefined, 60)
  const recentModelRuns = (await repo.recentModelRuns(db, userId, 5)).map((r) => ({
    id: r.id,
    status: r.status,
    provider: r.provider,
    model: r.model,
    errorCode: r.errorCode,
    latencyMs: r.latencyMs,
    createdAt: r.createdAt,
  }))

  return NextResponse.json({
    signedIn: true,
    user: user ? { id: user.id, email: user.email, displayName: user.displayName } : null,
    model: publicModelStatus(readiness),
    projects,
    conversations,
    activeConversationId,
    messages,
    latestAction,
    openActions,
    facts,
    recentModelRuns,
    access: await getAccess(db, userId),
    energy: await currentEnergy(db, userId),
    spark: translateSparkProfile(await repo.getSparkResult(db, userId)),
  })
}

/** Never leaks the key: only whether one is present and what is configured. */
function publicModelStatus(readiness: ReturnType<typeof describeReadiness>) {
  const config = readModelConfig()
  if (readiness.ready) {
    return {
      configured: true,
      provider: readiness.provider,
      modelId: readiness.modelId,
      baseUrl: readiness.baseUrl,
      local: readiness.local,
      // Reported accurately: a loopback endpoint is ready without a key, so
      // claiming one is present would be a lie the UI would repeat.
      apiKeyPresent: Boolean(config.apiKey),
    }
  }
  return {
    configured: false,
    code: readiness.code,
    message: readiness.message,
    apiKeyPresent: Boolean(config.apiKey),
  }
}
