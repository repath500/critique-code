export const DEEPSEEK_V4_FLASH_PUBLIC_MODEL_ID = 'deepseek/deepseek-v4-flash-0731'
export const DEEPSEEK_V4_FLASH_UPSTREAM_OPENROUTER_MODEL_ID = 'deepseek/deepseek-v4-flash-0731'

export const DEEPSEEK_V4_FLASH_DISPLAY_NAME = 'DeepSeek V4 Flash 0731'

export const DEEPSEEK_V4_FLASH_MARKET_INPUT_USD_PER_MTOK = 0.065
export const DEEPSEEK_V4_FLASH_MARKET_OUTPUT_USD_PER_MTOK = 0.18

/** Training opt-in tier: 25% of standard rates (75% off). */
export const DEEPSEEK_V4_FLASH_TRAINING_OPT_IN_MULTIPLIER = 0.25

export const DEEPSEEK_V4_FLASH_CONTEXT_TOKENS = 1_310_720
export const DEEPSEEK_V4_FLASH_PARAMS_LABEL = '284B MoE (13B active) · 1.31M context'

export const DEEPSEEK_V4_FLASH_MODEL_DESCRIPTION =
  'DeepSeek V4 Flash 0731 is an efficiency-optimized Mixture-of-Experts model from DeepSeek with 284B total parameters and 13B activated parameters, supporting a 1.31M-token context window. It is designed for fast inference and high-throughput workloads, while maintaining strong reasoning and coding performance.'

export function isDeepSeekV4FlashPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === DEEPSEEK_V4_FLASH_PUBLIC_MODEL_ID ||
    normalized === 'deepseek-v4-flash' ||
    normalized === 'deepseek/deepseek-v4-flash' ||
    normalized === 'deepseek-v4-flash-0731' ||
    normalized === 'deepseek/deepseek-v4-flash-latest' ||
    normalized === 'deepseek/deepseek-v4-flash-20260423'
  )
}

export function getDeepSeekV4FlashInputUsdPerMtok(trainingOptIn: boolean) {
  const multiplier = trainingOptIn ? DEEPSEEK_V4_FLASH_TRAINING_OPT_IN_MULTIPLIER : 1
  return DEEPSEEK_V4_FLASH_MARKET_INPUT_USD_PER_MTOK * multiplier
}

export function getDeepSeekV4FlashOutputUsdPerMtok(trainingOptIn: boolean) {
  const multiplier = trainingOptIn ? DEEPSEEK_V4_FLASH_TRAINING_OPT_IN_MULTIPLIER : 1
  return DEEPSEEK_V4_FLASH_MARKET_OUTPUT_USD_PER_MTOK * multiplier
}
