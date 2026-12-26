/**
 * Stripe webhook fulfilment.
 *
 * Maps checkout.session.completed events to entitlements:
 *   credit_pack -> +30 generation credits
 *   premium     -> lifetime premium flag
 *
 * A purchase counts only when it came through one of our two payment links
 * (STRIPE_CREDITS_PLINK, STRIPE_PREMIUM_PLINK). Other products are sold on the
 * same Stripe account, so a matching price proves nothing: those are stored in
 * stripe_unmatched for a person to check. A full refund takes the grant back.
 * Every processed event id is recorded; duplicates are acknowledged without
 * double-granting. Purchases from an email with no account are stored in
 * stripe_unmatched for manual fulfilment instead of retrying forever.
 */
import { randomUUID } from 'node:crypto'
import type { Db } from '../db/client.ts'
import { audit, getUserByEmail } from '../db/repo.ts'
import { grantCredits, grantPremium, removeCredits, revokePremium } from './entitlements.ts'

export const CREDITS_PER_PACK = 30
export const CREDITS_PACK_PENCE = 300 // £3.00
export const PREMIUM_PENCE = 2900 // £29.00

export type Product = 'credit_pack' | 'premium' | 'unknown'

interface CheckoutSessionLike {
  payment_link?: string | null
  payment_intent?: string | null
  payment_status?: string | null
  amount_total?: number | null
  currency?: string | null
  customer_details?: { email?: string | null } | null
  customer_email?: string | null
}

export function resolveProduct(session: CheckoutSessionLike): Product {
  const plink = session.payment_link ?? null
  const creditsPlink = process.env.STRIPE_CREDITS_PLINK || null
  const premiumPlink = process.env.STRIPE_PREMIUM_PLINK || null
  if (plink && creditsPlink && plink === creditsPlink) return 'credit_pack'
  if (plink && premiumPlink && plink === premiumPlink) return 'premium'
  return 'unknown'
}

/** What the price suggests. A hint for whoever checks the purchase, never a grant. */
function productByPrice(session: CheckoutSessionLike): Product {
  if ((session.currency ?? '').toLowerCase() !== 'gbp') return 'unknown'
  if (session.amount_total === CREDITS_PACK_PENCE) return 'credit_pack'
  if (session.amount_total === PREMIUM_PENCE) return 'premium'
  return 'unknown'
}

export interface HandleOutcome {
  outcome:
    | 'credit_pack_granted'
    | 'premium_granted'
    | 'duplicate'
    | 'unmatched_email'
    | 'unknown_product'
    | 'needs_review'
    | 'not_paid'
    | 'refunded'
    | 'refund_ignored'
  userId?: string
}

/** False when this event id was already handled. */
async function recordEvent(db: Db, id: string, outcome: string, now: string, type = 'checkout.session.completed') {
  const res = await db
    .prepare(
      'INSERT INTO stripe_events (event_id, type, outcome, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (event_id) DO NOTHING'
    )
    .run(id, type, outcome, now)
  return res.changes > 0
}

/** Take back what a fully refunded payment granted. Partial refunds change nothing. */
export async function handleChargeRefunded(
  db: Db,
  event: { id: string; data?: { object?: { payment_intent?: string | null; refunded?: boolean } } }
): Promise<HandleOutcome> {
  const charge = event.data?.object ?? {}
  const now = new Date().toISOString()
  return db.transaction(async (tx): Promise<HandleOutcome> => {
    const grant =
      charge.refunded && charge.payment_intent
        ? ((await tx
            .prepare('SELECT user_id, product FROM stripe_grants WHERE payment_intent = ? AND revoked_at IS NULL')
            .get(charge.payment_intent)) as { user_id: string; product: string } | undefined)
        : undefined
    const outcome = grant ? 'refunded' : 'refund_ignored'
    if (!(await recordEvent(tx, event.id, outcome, now, 'charge.refunded'))) return { outcome: 'duplicate' }
    if (!grant) return { outcome }
    await tx
      .prepare('UPDATE stripe_grants SET revoked_at = ? WHERE payment_intent = ?')
      .run(now, charge.payment_intent!)
    if (grant.product === 'credit_pack') {
      await removeCredits(tx, grant.user_id, CREDITS_PER_PACK)
    } else {
      // Someone who paid twice and got one payment back keeps premium.
      const other = await tx
        .prepare("SELECT 1 AS n FROM stripe_grants WHERE user_id = ? AND product = 'premium' AND revoked_at IS NULL")
        .get(grant.user_id)
      if (!other) await revokePremium(tx, grant.user_id)
    }
    await audit(tx, { userId: grant.user_id, action: 'stripe_refund', detail: `event ${event.id} ${grant.product}` })
    return { outcome, userId: grant.user_id }
  })
}

export async function handleCheckoutCompleted(
  db: Db,
  event: { id: string; data?: { object?: CheckoutSessionLike } }
): Promise<HandleOutcome> {
  const session = event.data?.object ?? {}
  const product = resolveProduct(session)
  const email = (
    session.customer_details?.email ??
    session.customer_email ??
    ''
  ).trim().toLowerCase()
  const now = new Date().toISOString()

  // Bank-style payments complete checkout before the money arrives.
  if (session.payment_status === 'unpaid') return { outcome: 'not_paid' }

  const guess = product === 'unknown' ? productByPrice(session) : product
  if (guess === 'unknown') {
    await recordEvent(db, event.id, 'unknown_product', now)
    return { outcome: 'unknown_product' }
  }

  const user = product !== 'unknown' && email ? await getUserByEmail(db, email) : null
  if (!user) {
    const outcome = product === 'unknown' ? 'needs_review' : 'unmatched_email'
    return db.transaction(async (tx): Promise<HandleOutcome> => {
      // Stripe resends events, and a resend must not list the purchase twice.
      if (!(await recordEvent(tx, event.id, outcome, now))) return { outcome: 'duplicate' }
      await tx
        .prepare(
          `INSERT INTO stripe_unmatched (id, event_id, email, product, amount, currency, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(randomUUID(), event.id, email || null, guess, session.amount_total ?? null, session.currency ?? null, now)
      return { outcome }
    })
  }

  return db.transaction(async (tx): Promise<HandleOutcome> => {
    const inserted = await tx
      .prepare(
        'INSERT INTO stripe_events (event_id, type, outcome, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (event_id) DO NOTHING'
      )
      .run(event.id, 'checkout.session.completed', 'pending', now)
    if (inserted.changes === 0) return { outcome: 'duplicate', userId: user.id }
    if (session.payment_intent) {
      await tx
        .prepare(
          `INSERT INTO stripe_grants (payment_intent, user_id, product, created_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (payment_intent) DO NOTHING`
        )
        .run(session.payment_intent, user.id, product, now)
    }
    if (product === 'credit_pack') {
      await grantCredits(tx as Db, user.id, CREDITS_PER_PACK)
      await tx
        .prepare('UPDATE stripe_events SET outcome = ? WHERE event_id = ?')
        .run('credit_pack_granted', event.id)
      await tx
        .prepare(
          `INSERT INTO audit_log (id, user_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?)`
        )
        .run(randomUUID(), user.id, 'stripe_credit_pack', `event ${event.id}`, now)
      return { outcome: 'credit_pack_granted', userId: user.id }
    }
    await grantPremium(tx as Db, user.id)
    await tx.prepare('UPDATE stripe_events SET outcome = ? WHERE event_id = ?').run(
      'premium_granted',
      event.id
    )
    await tx
      .prepare(
        `INSERT INTO audit_log (id, user_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?)`
      )
      .run(randomUUID(), user.id, 'stripe_premium', `event ${event.id}`, now)
    return { outcome: 'premium_granted', userId: user.id }
  })
}
