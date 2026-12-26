/**
 * Splits a stored assistant message into what it says and the step it suggests.
 *
 * The stored text carries labels that Telegram and "where was I?" rely on. On
 * the web the step has its own card, so showing it in the message as well would
 * repeat it. The inverse of `composeAssistantText`.
 */
export function splitAssistantText(content: string): { body: string; step: string | null } {
  const at = content.lastIndexOf('\n\nNext action: ')
  const body = at === -1 ? content : content.slice(0, at)
  return {
    body: body.replace(/(^|\n\n)One thing worth clarifying: /, '$1').trim(),
    step: at === -1 ? null : content.slice(at + '\n\nNext action: '.length).trim(),
  }
}
