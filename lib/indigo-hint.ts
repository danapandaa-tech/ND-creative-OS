/**
 * A one-word suggestion from a sibling Indigo app, such as ND Cognitive OS:
 *   https://app.indigos.uk/#indigo=1&hint=brain_dump
 *
 * It arrives after the #, which browsers never send to a server. It is shown once
 * and never saved to the account, put in a prompt or logged. See section C of
 * docs/ecosystem-integration.md.
 */
export const INDIGO_HINTS = ['brain_dump', 'focus_block'] as const
export type IndigoHint = (typeof INDIGO_HINTS)[number]

export function parseIndigoHint(hash: string): IndigoHint | null {
  const params = new URLSearchParams(hash.replace(/^#/, ''))
  if (params.get('indigo') !== '1') return null
  return INDIGO_HINTS.find((h) => h === params.get('hint')) ?? null
}
