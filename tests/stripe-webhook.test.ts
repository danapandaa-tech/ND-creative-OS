/**
 * Stripe webhook fulfilment.
 *
 * Covers the properties that make checkout safe to automate: idempotent
 * grants (duplicate event ids never double-credit), email matching to the
 * app account, unmatched purchases stored for manual fulfilment, and
 * signature verification at the route boundary.
 */
import test, { describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import Stripe from 'stripe'
import { openIsolatedDb, closeDb } from '../lib/pilot/db/client.ts'
import * as repo from '../lib/pilot/db/repo.ts'
import {
  CREDITS_PER_PACK,
  handleCheckoutCompleted,
  resolveProduct,
} from '../lib/pilot/billing/stripe-webhook.ts'
import { getEntitlement } from '../lib/pilot/billing/entitlements.ts'

function session(overrides: Record<string, unknown> = {}) {
  return {
    id: 'cs_test_123',
    payment_link: null,
    amount_total: 300,
    currency: 'gbp',
    customer_details: { email: 'Buyer@Example.com' },
    customer_email: null,
    ...overrides,
  }
}

function event(id: string, object: Record<string, unknown>) {
  return { id, type: 'checkout.session.completed', data: { object } }
}

async function makeBuyer(db: any) {
  return repo.createUser(db, {
    email: 'buyer@example.com',
    displayName: 'Buyer',
    passwordHash: 'scrypt$16384$8$1$abc$def',
  })
}

describe('stripe webhook', () => {
  let db: any
  before(async () => {
    db = openIsolatedDb(':memory:')
    await makeBuyer(db)
  })
  after(async () => {
    await closeDb()
  })

  test('amount fallback resolves the £3 pack and £29 premium', () => {
    assert.equal(resolveProduct(session()), 'credit_pack')
    assert.equal(resolveProduct(session({ amount_total: 2900 })), 'premium')
    assert.equal(resolveProduct(session({ amount_total: 999, currency: 'usd' })), 'unknown')
  })

  test('plink env mapping wins over amounts', () => {
    process.env.STRIPE_CREDITS_PLINK = 'plink_credits'
    process.env.STRIPE_PREMIUM_PLINK = 'plink_premium'
    assert.equal(resolveProduct(session({ payment_link: 'plink_premium', amount_total: 300 })), 'premium')
    assert.equal(resolveProduct(session({ payment_link: 'plink_credits' })), 'credit_pack')
    delete process.env.STRIPE_CREDITS_PLINK
    delete process.env.STRIPE_PREMIUM_PLINK
  })

  test('credit pack grants 30 credits once; duplicate event is a no-op', async () => {
    const e = event('evt_credits_1', session())
    const first = await handleCheckoutCompleted(db, e)
    assert.equal(first.outcome, 'credit_pack_granted')
    let ent = await getEntitlement(db, first.userId!)
    assert.equal(ent.credits, CREDITS_PER_PACK)

    const again = await handleCheckoutCompleted(db, e)
    assert.equal(again.outcome, 'duplicate')
    ent = await getEntitlement(db, first.userId!)
    assert.equal(ent.credits, CREDITS_PER_PACK)
  })

  test('premium grants the flag and keeps existing credits', async () => {
    const buyer = await repo.getUserByEmail(db, 'buyer@example.com')
    const res = await handleCheckoutCompleted(
      db,
      event('evt_premium_1', session({ amount_total: 2900 }))
    )
    assert.equal(res.outcome, 'premium_granted')
    const ent = await getEntitlement(db, buyer!.id)
    assert.equal(ent.premium, true)
    assert.equal(ent.credits, CREDITS_PER_PACK) // untouched
  })

  test('unmatched email is stored, not retried forever', async () => {
    const res = await handleCheckoutCompleted(
      db,
      event('evt_stranger_1', session({ customer_details: { email: 'stranger@example.com' } }))
    )
    assert.equal(res.outcome, 'unmatched_email')
    const row = (await db
      .prepare('SELECT email, product FROM stripe_unmatched WHERE event_id = ?')
      .get('evt_stranger_1')) as { email: string; product: string }
    assert.equal(row.email, 'stranger@example.com')
    assert.equal(row.product, 'credit_pack')
  })

  test('unknown products are recorded and ignored', async () => {
    const res = await handleCheckoutCompleted(
      db,
      event('evt_unknown_1', session({ amount_total: 5000, currency: 'gbp' }))
    )
    assert.equal(res.outcome, 'unknown_product')
  })
})

describe('stripe signature verification', () => {
  test('constructEvent accepts a well-signed payload and rejects tampering', () => {
    const secret = 'whsec_testsecret_0123456789abcdef'
    const payload = JSON.stringify({ id: 'evt_sig', type: 'checkout.session.completed' })
    const header = Stripe.webhooks.generateTestHeaderString({
      payload,
      secret,
    })
    const ok = Stripe.webhooks.constructEvent(payload, header, secret)
    assert.equal(ok.id, 'evt_sig')
    assert.throws(() =>
      Stripe.webhooks.constructEvent(payload + ' ', header, secret)
    )
  })
})
