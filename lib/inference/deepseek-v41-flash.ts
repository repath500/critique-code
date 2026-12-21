import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const DEEPSEEK_V41_FLASH_PUBLIC_MODEL_ID = 'deepseek/deepseek-v4.1-flash-1214'
export const DEEPSEEK_V41_FLASH_UPSTREAM_OPENROUTER_MODEL_ID = 'deepseek/deepseek-v4.1-flash-1214'

export const DEEPSEEK_V41_FLASH_DISPLAY_NAME = 'DeepSeek V4.1 Flash 1214'

/** Off-peak OpenRouter list. Weekday peaks are 01:00–04:00 and 06:00–10:00 UTC. */
export const DEEPSEEK_V41_FLASH_MARKET_INPUT_USD_PER_MTOK = 0.15
export const DEEPSEEK_V41_FLASH_MARKET_OUTPUT_USD_PER_MTOK = 0.6
export const DEEPSEEK_V41_FLASH_PEAK_INPUT_USD_PER_MTOK = 0.3
export const DEEPSEEK_V41_FLASH_PEAK_OUTPUT_USD_PER_MTOK = 1.2

/** Training opt-in tier: 25% of standard rates (75% off). */
export const DEEPSEEK_V41_FLASH_TRAINING_OPT_IN_MULTIPLIER = INFERENCE_TRAINING_OPT_IN_MULTIPLIER

export const DEEPSEEK_V41_FLASH_CONTEXT_TOKENS = 1_048_576
export const DEEPSEEK_V41_FLASH_PARAMS_LABEL = '552B CED MoE (8B/16B active) · 1M context'

export const DEEPSEEK_V41_FLASH_MODEL_DESCRIPTION =
  'DeepSeek V4.1 Flash 1214 is the December 14 snapshot of DeepSeek’s sparse multimodal mixture-of-experts model for coding agents and computer use, including parallel tool calls. It accepts text and image input with a 1M-token context window. Weekday peaks (01:00–04:00 and 06:00–10:00 UTC) are $0.30 / $1.20 per million tokens; other hours and weekends are $0.15 / $0.60.'

const WEEKDAY_PEAK_WINDOWS = [
  [100, 400],
  [600, 1000],
] as const

export function isDeepSeekV41FlashPeakUtc(at: Date) {
  const day = at.getUTCDay()
  if (day === 0 || day === 6) return false
  const hhmm = at.getUTCHours() * 100 + at.getUTCMinutes()
  return WEEKDAY_PEAK_WINDOWS.some(([start, end]) => hhmm >= start && hhmm < end)
}

export function isDeepSeekV41FlashPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === DEEPSEEK_V41_FLASH_PUBLIC_MODEL_ID ||
    normalized === 'deepseek-v4.1-flash-1214' ||
    normalized === 'deepseek/deepseek-v4.1-flash-1017' ||
    normalized === 'deepseek-v4.1-flash-1017' ||
    normalized === 'deepseek-v4.1-flash' ||
    normalized === 'deepseek-v41-flash' ||
    normalized === 'deepseek/deepseek-v4.1-flash' ||
    normalized === 'deepseek/deepseek-v41-flash' ||
    normalized === 'deepseek/deepseek-v4.1-flash:nitro' ||
    normalized === 'deepseek/deepseek-v4.1-flash:floor'
  )
}

export function getDeepSeekV41FlashInputUsdPerMtok(trainingOptIn = false, at = new Date()) {
  const base = isDeepSeekV41FlashPeakUtc(at)
    ? DEEPSEEK_V41_FLASH_PEAK_INPUT_USD_PER_MTOK
    : DEEPSEEK_V41_FLASH_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * DEEPSEEK_V41_FLASH_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getDeepSeekV41FlashOutputUsdPerMtok(trainingOptIn = false, at = new Date()) {
  const base = isDeepSeekV41FlashPeakUtc(at)
    ? DEEPSEEK_V41_FLASH_PEAK_OUTPUT_USD_PER_MTOK
    : DEEPSEEK_V41_FLASH_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * DEEPSEEK_V41_FLASH_TRAINING_OPT_IN_MULTIPLIER : base
}
