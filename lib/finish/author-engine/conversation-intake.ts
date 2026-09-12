/** Only complete social messages bypass task intake. Mixed requests still
 * enter the author controller, including “hi, fix the tests”. */
export function conversationalReply(message: string): string | undefined {
  const text = message.trim().toLowerCase().replace(/[!?.\s]+$/g, '')
  if (/^(hi|hello|hey|hiya|howdy|good morning|good afternoon|good evening)( there)?$/.test(text)) {
    return 'Hi! What would you like to build, fix, or explore?'
  }
  if (/^(thanks|thank you|cheers|thanks a lot|thank you very much)$/.test(text)) return 'You’re welcome.'
  return undefined
}

/** Conservative routing for questions; mixed implementation requests stay in Build. */
export function isReadOnlyQuestion(message: string): boolean {
  const text = message.trim()
  if (/\b(?:then|and|also)\s+(?:please\s+)?(?:fix|implement|change|edit|create|remove|delete|add|update|rewrite|refactor)\b/i.test(text)) return false
  if (/\bdo not (?:change|edit|modify)(?: any)? files\b/i.test(text)) return true
  return /^(?:explain|describe|summarize|what (?:is|are|does)|how (?:does|do|is)|where (?:is|are)|why (?:does|is|are))\b/i.test(text)
}
