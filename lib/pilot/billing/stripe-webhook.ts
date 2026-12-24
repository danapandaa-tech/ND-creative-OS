/**
 * Stripe webhook fulfilment.
 *
 * Maps checkout.session.completed events to entitlements:
 *   credit_pack -> +30 generation credits
 *   premium     -> lifetime premium flag
 *
 * Matching order: payment_link id (env) first, then amount+currency fallback.
 * Every processed event id is recorded; duplicates are acknowledged without
 * double-granting. Purchases from an email with no account are stored in
 * stripe_unmatched for manual fulfilment instead of retrying forever.
 */
import { randomUUID } from 'node:crypto'
import type { Db } from '../db/client.ts'
import { getUserByEmail } from '../db/repo.ts'
import { grantCredits, grantPremium } from './entitlements.ts'

export const CREDITS_PER_PACK = 30
export const CREDITS_PACK_PENCE = 300 // £3.00
export const PREMIUM_PENCE = 2900 // £29.00

export type Product = 'credit_pack' | 'premium' | 'unknown'

interface CheckoutSessionLike {
  payment_link?: string | null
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
  const amount = session.amount_total ?? 0
  const currency = (session.currency ?? '').toLowerCase()
  if (currency === 'gbp') {
    if (amount === CREDITS_PACK_PENCE) return 'credit_pack'
    if (amount === PREMIUM_PENCE) return 'premium'
  }
  return 'unknown'
}

export interface HandleOutcome {
  outcome:
    | 'credit_pack_granted'
    | 'premium_granted'
    | 'duplicate'
    | 'unmatched_email'
    | 'unknown_product'
  userId?: string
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

  if (product === 'unknown') {
    await db
      .prepare(
        'INSERT INTO stripe_events (event_id, type, outcome, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (event_id) DO NOTHING'
      )
      .run(event.id, 'checkout.session.completed', 'unknown_product', now)
    return { outcome: 'unknown_product' }
  }

  const user = email ? await getUserByEmail(db, email) : null
  if (!user) {
    await db
      .prepare(
        `INSERT INTO stripe_unmatched (id, event_id, email, product, amount, currency, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        randomUUID(),
        event.id,
        email || null,
        product,
        session.amount_total ?? null,
        session.currency ?? null,
        now
      )
    await db
      .prepare(
        'INSERT INTO stripe_events (event_id, type, outcome, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (event_id) DO NOTHING'
      )
      .run(event.id, 'checkout.session.completed', 'unmatched_email', now)
    return { outcome: 'unmatched_email' }
  }

  return db.transaction(async (tx): Promise<HandleOutcome> => {
    const inserted = await tx
      .prepare(
        'INSERT INTO stripe_events (event_id, type, outcome, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (event_id) DO NOTHING'
      )
      .run(event.id, 'checkout.session.completed', 'pending', now)
    if (inserted.changes === 0) return { outcome: 'duplicate', userId: user.id }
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
