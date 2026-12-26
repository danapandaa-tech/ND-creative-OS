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
  handleChargeRefunded,
  handleCheckoutCompleted,
  resolveProduct,
} from '../lib/pilot/billing/stripe-webhook.ts'
import { getEntitlement } from '../lib/pilot/billing/entitlements.ts'

function session(overrides: Record<string, unknown> = {}) {
  return {
    id: 'cs_test_123',
    payment_link: 'plink_credits',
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
    process.env.STRIPE_CREDITS_PLINK = 'plink_credits'
    process.env.STRIPE_PREMIUM_PLINK = 'plink_premium'
    db = openIsolatedDb(':memory:')
    await makeBuyer(db)
  })
  after(async () => {
    delete process.env.STRIPE_CREDITS_PLINK
    delete process.env.STRIPE_PREMIUM_PLINK
    await closeDb()
  })

  test('only our own payment links count, whatever the price', () => {
    assert.equal(resolveProduct(session()), 'credit_pack')
    assert.equal(resolveProduct(session({ payment_link: 'plink_premium', amount_total: 300 })), 'premium')
    for (const payment_link of [null, 'plink_something_else']) {
      assert.equal(resolveProduct(session({ payment_link, amount_total: 2900 })), 'unknown')
    }
  })

  test('another £29 sale grants nothing and is listed once for a person to check', async () => {
    const buyer = await repo.getUserByEmail(db, 'buyer@example.com')
    const e = event('evt_other_29', session({ payment_link: 'plink_other', amount_total: 2900 }))
    assert.equal((await handleCheckoutCompleted(db, e)).outcome, 'needs_review')
    assert.equal((await handleCheckoutCompleted(db, e)).outcome, 'duplicate')
    assert.equal((await getEntitlement(db, buyer!.id)).premium, false)
    const rows = await db.prepare('SELECT product FROM stripe_unmatched WHERE event_id = ?').all('evt_other_29')
    assert.deepEqual(rows.map((r: any) => r.product), ['premium'])
  })

  test('nothing is granted until the money has arrived', async () => {
    const e = event('evt_unpaid', session({ payment_status: 'unpaid' }))
    assert.equal((await handleCheckoutCompleted(db, e)).outcome, 'not_paid')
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
      event('evt_premium_1', session({ payment_link: 'plink_premium', amount_total: 2900 }))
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
      event('evt_unknown_1', session({ payment_link: null, amount_total: 5000, currency: 'gbp' }))
    )
    assert.equal(res.outcome, 'unknown_product')
  })

  test('a full refund takes back what that payment granted, once', async () => {
    const user = await repo.createUser(db, { email: 'refund@example.com', displayName: 'R', passwordHash: 'x' })
    const mine = { customer_details: { email: 'refund@example.com' } }
    const buy = (id: string, over: Record<string, unknown>) =>
      handleCheckoutCompleted(db, event(id, session({ ...mine, payment_intent: 'pi_' + id, ...over })))
    const refund = (id: string, pi: string, refunded = true) =>
      handleChargeRefunded(db, { id, data: { object: { payment_intent: pi, refunded } } })
    await buy('p1', { payment_link: 'plink_premium' })
    await buy('p2', { payment_link: 'plink_premium' })
    await buy('c1', {})

    assert.equal((await refund('r0', 'pi_p1', false)).outcome, 'refund_ignored')
    assert.equal((await refund('r1', 'pi_p1')).outcome, 'refunded')
    assert.equal((await getEntitlement(db, user.id)).premium, true) // still paid once
    assert.equal((await refund('r2', 'pi_p2')).outcome, 'refunded')
    assert.equal((await refund('r3', 'pi_c1')).outcome, 'refunded')
    assert.deepEqual(await getEntitlement(db, user.id), { userId: user.id, premium: false, credits: 0 })
    assert.equal((await refund('r4', 'pi_c1')).outcome, 'refund_ignored')
    assert.equal((await refund('r5', 'pi_unrelated')).outcome, 'refund_ignored')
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
