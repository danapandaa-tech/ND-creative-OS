import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getAccess } from '../lib/pilot/billing/access.ts'
import { redeemOwnerCode } from '../lib/pilot/billing/owner-code.ts'
import { makeUser, tempStore } from './helpers.ts'

const CODE = 'test-only-owner-code-0001'

test('the owner code makes one account unlimited, and only one', async () => {
  const store = tempStore()
  try {
    const owner = await makeUser(store.db, 'owner@pilot.test')
    const other = await makeUser(store.db, 'other@pilot.test')
    assert.equal(await redeemOwnerCode(store.db, owner.id, ` ${CODE} `, CODE), 'ok')
    assert.equal(await redeemOwnerCode(store.db, owner.id, CODE, CODE), 'ok')
    assert.equal((await getAccess(store.db, owner.id)).source, 'premium')
    assert.equal(await redeemOwnerCode(store.db, other.id, CODE, CODE), 'used')
    assert.equal((await getAccess(store.db, other.id)).premium, false)
  } finally {
    store.dispose()
  }
})

test('a wrong, missing or short code grants nothing, and guessing is limited', async () => {
  const store = tempStore()
  try {
    const user = await makeUser(store.db, 'guess@pilot.test')
    assert.equal(await redeemOwnerCode(store.db, user.id, 'nope', CODE), 'wrong')
    assert.equal(await redeemOwnerCode(store.db, user.id, '', ''), 'wrong')
    assert.equal(await redeemOwnerCode(store.db, user.id, 'short', 'short'), 'wrong')
    for (let i = 0; i < 2; i++) await redeemOwnerCode(store.db, user.id, 'nope', CODE)
    assert.equal(await redeemOwnerCode(store.db, user.id, CODE, CODE), 'too_many')
    assert.equal((await getAccess(store.db, user.id)).premium, false)
  } finally {
    store.dispose()
  }
})
