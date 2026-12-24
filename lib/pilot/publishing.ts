/**
 * The operator's publishing switch. OFF unless PILOT_PUBLISHING_ENABLED is
 * exactly 'true', and it governs every route that can create a real post:
 * Buffer and scheduled automation alike.
 */
export function publishingEnabled(): boolean {
  return (process.env.PILOT_PUBLISHING_ENABLED || '').trim().toLowerCase() === 'true'
}
