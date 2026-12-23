/**
 * Transactional email for the pilot, sent via AgentMail.
 *
 * Uses the dedicated creator-os@agentmail.to inbox (never the outreach inboxes)
 * and plain HTTPS calls, so no extra dependency is needed. The API key comes
 * from AGENTMAIL_API_KEY in the server environment and is never logged. The
 * reset token appears only inside the email body sent to the account owner;
 * it is never logged or returned from an API response.
 */

const AGENTMAIL_API_BASE = 'https://api.agentmail.to/v0'
const DEFAULT_INBOX = 'creator-os@agentmail.to'

export interface ResetEmailInput {
  to: string
  resetUrl: string
}

export type SendResult = { ok: true } | { ok: false; error: string }

function emailText(resetUrl: string): string {
  return [
    'Hi,',
    '',
    'Someone (hopefully you) asked to reset the password on your Creator Expansion OS pilot account.',
    '',
    `Reset your password here: ${resetUrl}`,
    '',
    'The link works once and expires in 30 minutes. If you did not ask for this, you can ignore this email and your password stays the same.',
    '',
    'Warmly,',
    'The Creator Expansion OS pilot',
  ].join('\n')
}

/** Send the password reset email. Never throws; failures are returned. */
export async function sendPasswordResetEmail(input: ResetEmailInput): Promise<SendResult> {
  const apiKey = process.env.AGENTMAIL_API_KEY
  if (!apiKey || apiKey.trim().length === 0) {
    return { ok: false, error: 'AGENTMAIL_API_KEY is not configured on the server.' }
  }
  const inboxId = (process.env.AGENTMAIL_INBOX_ID || DEFAULT_INBOX).trim()

  try {
    const res = await fetch(
      `${AGENTMAIL_API_BASE}/inboxes/${encodeURIComponent(inboxId)}/messages/send`,
      {
        method: 'POST',
        signal: AbortSignal.timeout(12000),
        headers: {
          Authorization: `Bearer ${apiKey.trim()}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          to: input.to,
          subject: 'Your Creator Expansion OS password reset',
          text: emailText(input.resetUrl),
        }),
      }
    )
    if (!res.ok) {
      return { ok: false, error: `AgentMail responded ${res.status}.` }
    }
    return { ok: true }
  } catch {
    return { ok: false, error: 'Could not reach AgentMail.' }
  }
}
