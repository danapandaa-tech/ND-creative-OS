/**
 * Per-user Buffer API keys (BYOK) — server-side only.
 *
 * The old design read one shared BUFFER_API_KEY from the server environment
 * for every pilot user. Now each user brings their own Buffer key, and it is
 * stored encrypted in the shared pilot database:
 *
 *  - AES-256-GCM, key derived with scrypt from PILOT_ADMIN_SECRET (32+ chars,
 *    already required in the server environment for admin operations).
 *  - Ciphertext stored as base64 "iv.tag.ciphertext" in pilot_user_buffer_keys.
 *  - Plaintext keys never leave the server: no API response includes one (at
 *    most the last 4 chars as a display hint), they are never logged, and they
 *    are never persisted to the browser (the zustand store excludes them from
 *    localStorage persistence).
 *
 * The table is additive (CREATE TABLE IF NOT EXISTS in schema.ts), so it is
 * safe against the shared production Neon database.
 */
import crypto from 'node:crypto'
import type { Db } from '../db/client.ts'

const SCRYPT_SALT = 'pilot-buffer-keys-v1'
const KEY_LENGTH = 32
const IV_LENGTH = 12

function encryptionKey(): Buffer {
  const secret = process.env.PILOT_ADMIN_SECRET
  if (!secret || secret.trim().length < 32) {
    throw new Error(
      'PILOT_ADMIN_SECRET (32+ chars) is required on the server to encrypt Buffer keys.'
    )
  }
  return crypto.scryptSync(secret.trim(), SCRYPT_SALT, KEY_LENGTH)
}

/** Encrypt a Buffer API key. Output format: base64 "iv.tag.ciphertext". */
export function encryptBufferKey(plaintext: string): string {
  const iv = crypto.randomBytes(IV_LENGTH)
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv)
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return [iv, tag, encrypted].map((b) => b.toString('base64')).join('.')
}

/** Decrypt a stored Buffer API key. Returns null if the ciphertext is invalid. */
export function decryptBufferKey(stored: string): string | null {
  try {
    const [ivB64, tagB64, ctB64] = stored.split('.')
    if (!ivB64 || !tagB64 || !ctB64) return null
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      encryptionKey(),
      Buffer.from(ivB64, 'base64')
    )
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'))
    return Buffer.concat([
      decipher.update(Buffer.from(ctB64, 'base64')),
      decipher.final(),
    ]).toString('utf8')
  } catch {
    return null
  }
}

/** Last-4 hint for display. Never returns more than the tail of the key. */
export function keyHint(plaintext: string): string {
  return `…${plaintext.slice(-4)}`
}

interface KeyRow {
  key_ciphertext: string
}

/** Look up the decrypted Buffer key for a user, or null if not connected. */
export async function getUserBufferKey(db: Db, userId: string): Promise<string | null> {
  const row = (await db
    .prepare('SELECT key_ciphertext FROM pilot_user_buffer_keys WHERE user_id = ?')
    .get(userId)) as KeyRow | undefined
  if (!row) return null
  return decryptBufferKey(row.key_ciphertext)
}

/** Encrypt and upsert the Buffer key for a user. */
export async function setUserBufferKey(
  db: Db,
  userId: string,
  apiKey: string
): Promise<void> {
  const ciphertext = encryptBufferKey(apiKey)
  const now = new Date().toISOString()
  const updated = await db
    .prepare(
      'UPDATE pilot_user_buffer_keys SET key_ciphertext = ?, updated_at = ? WHERE user_id = ?'
    )
    .run(ciphertext, now, userId)
  if (updated.changes === 0) {
    await db
      .prepare(
        'INSERT INTO pilot_user_buffer_keys (user_id, key_ciphertext, created_at, updated_at) VALUES (?, ?, ?, ?)'
      )
      .run(userId, ciphertext, now, now)
  }
}

/** Remove the stored key for a user. Returns true if a row was deleted. */
export async function deleteUserBufferKey(db: Db, userId: string): Promise<boolean> {
  const r = await db
    .prepare('DELETE FROM pilot_user_buffer_keys WHERE user_id = ?')
    .run(userId)
  return r.changes > 0
}
