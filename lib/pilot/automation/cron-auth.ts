import { createHash, timingSafeEqual } from 'node:crypto'

/** True only for `Bearer <CRON_SECRET>`. An unset secret authorises nobody. */
export function isAuthorizedCron(header: string | null): boolean {
  const secret = process.env.CRON_SECRET
  if (!secret || !header) return false
  const digest = (value: string) => createHash('sha256').update(value).digest()
  return timingSafeEqual(digest(header), digest(`Bearer ${secret}`))
}
