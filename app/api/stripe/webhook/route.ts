/**
 * Stripe webhook endpoint.
 *
 * Verifies the signature locally (STRIPE_WEBHOOK_SECRET only — no API key
 * needed to receive events), then fulfils checkout.session.completed via
 * lib/pilot/billing/stripe-webhook.ts. Always answers Stripe quickly:
 * 400 only for invalid signatures, 200 for everything accepted or ignored.
 */
import { NextResponse } from 'next/server'
import Stripe from 'stripe'
import { getDb } from '@/lib/pilot/db/client.ts'
import { handleChargeRefunded, handleCheckoutCompleted } from '@/lib/pilot/billing/stripe-webhook.ts'

export const dynamic = 'force-dynamic'

export async function POST(req: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET
  if (!secret) {
    return NextResponse.json(
      { ok: false, error: 'Webhook is not configured.' },
      { status: 503 }
    )
  }
  const signature = req.headers.get('stripe-signature')
  if (!signature) {
    return NextResponse.json({ ok: false, error: 'Missing signature.' }, { status: 400 })
  }
  const payload = await req.text()
  let event: Stripe.Event
  try {
    event = Stripe.webhooks.constructEvent(payload, signature, secret)
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid signature.' }, { status: 400 })
  }

  if (event.type === 'charge.refunded') {
    const result = await handleChargeRefunded(getDb(), event as unknown as { id: string })
    return NextResponse.json({ received: true, ...result })
  }
  if (event.type !== 'checkout.session.completed' && event.type !== 'checkout.session.async_payment_succeeded') {
    return NextResponse.json({ received: true, outcome: 'ignored_type' })
  }
  const result = await handleCheckoutCompleted(
    getDb(),
    event as unknown as { id: string; data?: { object?: never } }
  )
  return NextResponse.json({ received: true, ...result })
}
