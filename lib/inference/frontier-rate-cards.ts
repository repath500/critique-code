export const FRONTIER_RATE_CARDS = {
  'openai/gpt-6-astra': { inputUsdPerMtok: 5, outputUsdPerMtok: 50 },
  'anthropic/claude-fable-5.1': { inputUsdPerMtok: 10, outputUsdPerMtok: 50 },
} as const

export function getFrontierRateCard(modelId: string | null | undefined) {
  if (!modelId) return null
  return FRONTIER_RATE_CARDS[modelId as keyof typeof FRONTIER_RATE_CARDS] ?? null
}
