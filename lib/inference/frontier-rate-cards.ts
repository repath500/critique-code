export const FRONTIER_RATE_CARDS = {
  'anthropic/claude-fable-5.2': { inputUsdPerMtok: 8, outputUsdPerMtok: 40 },
} as const

export function getFrontierRateCard(modelId: string | null | undefined) {
  if (!modelId) return null
  return FRONTIER_RATE_CARDS[modelId as keyof typeof FRONTIER_RATE_CARDS] ?? null
}
