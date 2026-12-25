/**
 * The only file that talks to Composio. Server-side only.
 *
 * Everything else depends on the small `Publisher` interface, so tests inject a
 * fake and never touch the network. Composio is told our opaque user id and
 * nothing else about the person.
 *
 * `publish` never throws. It separates "failed" (certainly not posted, safe to
 * try again) from "unknown" (it may have been posted, so never retried).
 */
import type { Composio } from '@composio/core'
import type { AutomationChannel, ConnectionInfo } from './types.ts'

export type PublishOutcome =
  | { status: 'succeeded' }
  | { status: 'failed' | 'unknown'; error: string }

export interface Publisher {
  /** Channels the operator has set up, whether or not a user has connected. */
  availableChannels(): AutomationChannel[]
  connections(userId: string): Promise<ConnectionInfo[]>
  /** Returns the URL where the user grants access. */
  connect(userId: string, channel: AutomationChannel, callbackUrl: string): Promise<string>
  disconnect(userId: string, channel: AutomationChannel): Promise<void>
  /** Erase every login held for this user, whatever its channel or state. */
  removeUser(userId: string): Promise<void>
  publish(input: { userId: string; channel: AutomationChannel; text: string }): Promise<PublishOutcome>
}

const CALL_TIMEOUT_MS = 30_000

/**
 * Pinned toolkit versions, because Composio refuses to execute an unpinned tool.
 * Composio retires versions about 15 months after release; override without a
 * code change through COMPOSIO_TOOLKIT_VERSION_LINKEDIN / _TWITTER.
 */
const TOOLKIT_VERSIONS: Record<AutomationChannel, string> = {
  linkedin: '20261210_00',
  twitter: '20261125_00',
}

function toolkitVersion(channel: AutomationChannel): string {
  return process.env[`COMPOSIO_TOOLKIT_VERSION_${channel.toUpperCase()}`]?.trim() || TOOLKIT_VERSIONS[channel]
}

function authConfigId(channel: AutomationChannel): string | null {
  return process.env[`COMPOSIO_${channel.toUpperCase()}_AUTH_CONFIG_ID`]?.trim() || null
}

/**
 * LinkedIn reads post text as markup, so reserved characters need a backslash
 * to appear as typed. A `#` that starts a word is left alone: that is a hashtag.
 */
export function escapeLinkedInText(text: string): string {
  return text.replace(/[|{}@[\]()<>\\*_~]|#(?![\p{L}\p{N}])/gu, '\\$&')
}

/** Composio does not document which field holds the member id, so look for each. */
export function linkedInAuthorUrn(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null
  const record = data as Record<string, unknown>
  for (const key of ['author_id', 'person_urn', 'urn', 'id', 'sub']) {
    const value = record[key]
    if (typeof value !== 'string' || !value.trim()) continue
    return value.startsWith('urn:li:') ? value : `urn:li:person:${value}`
  }
  return linkedInAuthorUrn(record.response_dict) ?? linkedInAuthorUrn(record.data)
}

function describe(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300)
}

/** A 4xx was refused before anything happened. Anything else is ambiguous. */
function certainlyNotPosted(error: unknown): boolean {
  const status = (error as { statusCode?: unknown } | null)?.statusCode
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 408
}

class ComposioPublisher implements Publisher {
  private client: Promise<Composio> | null = null
  private readonly apiKey: string

  constructor(apiKey: string) {
    this.apiKey = apiKey
  }

  private sdk(): Promise<Composio> {
    this.client ??= import('@composio/core').then(
      ({ Composio }) =>
        new Composio({ apiKey: this.apiKey, allowTracking: false, disableVersionCheck: true })
    )
    return this.client
  }

  availableChannels(): AutomationChannel[] {
    return (Object.keys(TOOLKIT_VERSIONS) as AutomationChannel[]).filter(authConfigId)
  }

  private async activeAccounts(userId: string, channels: AutomationChannel[]) {
    const authConfigIds = channels.map(authConfigId).filter((id): id is string => id !== null)
    if (authConfigIds.length === 0) return []
    const composio = await this.sdk()
    const { items } = await composio.connectedAccounts.list(
      { userIds: [userId], authConfigIds, statuses: ['ACTIVE'] },
      { signal: AbortSignal.timeout(CALL_TIMEOUT_MS) }
    )
    return items
  }

  async connections(userId: string): Promise<ConnectionInfo[]> {
    const channels = this.availableChannels()
    const accounts = await this.activeAccounts(userId, channels)
    return channels.map((channel) => ({
      channel,
      connected: accounts.some((a) => a.toolkit.slug.toLowerCase() === channel),
    }))
  }

  async connect(userId: string, channel: AutomationChannel, callbackUrl: string): Promise<string> {
    const configId = authConfigId(channel)
    if (!configId) throw new Error(`${channel} is not set up on this server.`)
    const composio = await this.sdk()
    const request = await composio.connectedAccounts.link(
      userId,
      configId,
      { callbackUrl },
      { signal: AbortSignal.timeout(CALL_TIMEOUT_MS) }
    )
    if (!request.redirectUrl) throw new Error('Composio did not return a sign-in link.')
    return request.redirectUrl
  }

  async disconnect(userId: string, channel: AutomationChannel): Promise<void> {
    const composio = await this.sdk()
    for (const account of await this.activeAccounts(userId, [channel])) {
      await composio.connectedAccounts.delete(account.id)
    }
  }

  async removeUser(userId: string): Promise<void> {
    const composio = await this.sdk()
    const options = () => ({ signal: AbortSignal.timeout(CALL_TIMEOUT_MS) })
    const ids: string[] = []
    let cursor: string | null | undefined = null
    do {
      // No status filter: an expired or half-finished login is still the user's data.
      const page = await composio.connectedAccounts.list({ userIds: [userId], cursor }, options())
      ids.push(...page.items.map((account) => account.id))
      cursor = page.nextCursor
    } while (cursor)
    for (const id of ids) await composio.connectedAccounts.delete(id, options())
  }

  async publish(input: {
    userId: string
    channel: AutomationChannel
    text: string
  }): Promise<PublishOutcome> {
    const { userId, channel } = input
    let post: { tool: string; args: Record<string, unknown> }
    let connectedAccountId: string
    let composio: Composio

    // Nothing in this first half can create a post, so any error is a clean failure.
    try {
      composio = await this.sdk()
      const [account] = await this.activeAccounts(userId, [channel])
      if (!account) {
        return { status: 'failed', error: `${channel} is not connected. Reconnect it in Settings.` }
      }
      connectedAccountId = account.id

      if (channel === 'linkedin') {
        const me = await composio.tools.execute(
          'LINKEDIN_GET_MY_INFO',
          { userId, connectedAccountId, version: toolkitVersion(channel), arguments: {} },
          { signal: AbortSignal.timeout(CALL_TIMEOUT_MS) }
        )
        const author = me.successful ? linkedInAuthorUrn(me.data) : null
        if (!author) {
          return {
            status: 'failed',
            error: `LinkedIn did not say who you are${me.error ? `: ${me.error.slice(0, 200)}` : '.'}`,
          }
        }
        post = {
          tool: 'LINKEDIN_CREATE_LINKED_IN_POST',
          args: {
            author,
            commentary: escapeLinkedInText(input.text),
            visibility: 'PUBLIC',
            lifecycleState: 'PUBLISHED',
          },
        }
      } else {
        post = { tool: 'TWITTER_CREATION_OF_A_POST', args: { text: input.text } }
      }
    } catch (error) {
      return { status: 'failed', error: describe(error) }
    }

    try {
      const result = await composio.tools.execute(
        post.tool,
        { userId, connectedAccountId, version: toolkitVersion(channel), arguments: post.args },
        { signal: AbortSignal.timeout(CALL_TIMEOUT_MS) }
      )
      return result.successful
        ? { status: 'succeeded' }
        : { status: 'failed', error: (result.error || 'The network refused the post.').slice(0, 300) }
    } catch (error) {
      return { status: certainlyNotPosted(error) ? 'failed' : 'unknown', error: describe(error) }
    }
  }
}

let cached: { key: string; publisher: Publisher } | null = null

/** Null when COMPOSIO_API_KEY is not set, which switches the feature off. */
export function getPublisher(): Publisher | null {
  const key = process.env.COMPOSIO_API_KEY?.trim()
  if (!key) return null
  if (cached?.key !== key) cached = { key, publisher: new ComposioPublisher(key) }
  return cached!.publisher
}
