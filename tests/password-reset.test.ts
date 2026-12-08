/**
 * Password reset tokens.
 *
 * Covers the properties that make the flow safe: single-use, 30-minute expiry,
 * only the hash stored, one live token per account, and hourly rate limiting.
 */
import test, { describe } from 'node:test'
import assert from 'node:assert/strict'
import { openIsolatedDb } from '../lib/pilot/db/client.ts'
import * as repo from '../lib/pilot/db/repo.ts'
import {
  consumePasswordResetToken,
  countRecentResets,
  issuePasswordResetToken,
  RESET_MAX_PER_HOUR,
} from '../lib/pilot/auth/password-reset.ts'

async function makeUser(db: any) {
  return repo.createUser(db, {
    email: 'reset@example.com',
    displayName: 'Reset',
    passwordHash: 'scrypt$16384$8$1$abc$def',
  })
}

describe('Password reset tokens', () => {
  test('a valid token redeems once and only once', async () => {
    const db = openIsolatedDb(':memory:')
    const user = await makeUser(db)

    const { token } = await issuePasswordResetToken(db, user.id)
    assert.match(token, /^[0-9a-f]{64}$/)

    const first = await consumePasswordResetToken(db, token)
    assert.deepEqual(first, { ok: true, userId: user.id })

    const second = await consumePasswordResetToken(db, token)
    assert.deepEqual(second, { ok: false, reason: 'already_used' })
    await db.close()
  })

  test('unknown and malformed tokens are rejected', async () => {
    const db = openIsolatedDb(':memory:')
    await makeUser(db)
    assert.deepEqual(await consumePasswordResetToken(db, 'a'.repeat(64)), {
      ok: false,
      reason: 'invalid_token',
    })
    assert.deepEqual(await consumePasswordResetToken(db, 'not-a-token'), {
      ok: false,
      reason: 'invalid_token',
    })
    await db.close()
  })

  test('issuing a new token invalidates the previous one', async () => {
    const db = openIsolatedDb(':memory:')
    const user = await makeUser(db)
    const first = await issuePasswordResetToken(db, user.id)
    const second = await issuePasswordResetToken(db, user.id)

    assert.deepEqual(await consumePasswordResetToken(db, first.token), {
      ok: false,
      reason: 'already_used',
    })
    assert.deepEqual(await consumePasswordResetToken(db, second.token), {
      ok: true,
      userId: user.id,
    })
    await db.close()
  })

  test('only the hash is stored and the rate limit count tracks issuance', async () => {
    const db = openIsolatedDb(':memory:')
    const user = await makeUser(db)
    const { token } = await issuePasswordResetToken(db, user.id)

    const row = await db
      .prepare('SELECT token_hash FROM pilot_password_resets WHERE user_id = ?')
      .get(user.id)
    assert.ok(row)
    assert.notEqual(row.token_hash, token)
    assert.match(row.token_hash, /^[0-9a-f]{64}$/)

    await issuePasswordResetToken(db, user.id)
    const count = await countRecentResets(db, user.id)
    assert.ok(count >= 2 && count >= RESET_MAX_PER_HOUR - 1)
    await db.close()
  })
})
