export const HY3_PUBLIC_MODEL_ID = 'tencent/hy4'
export const HY3_UPSTREAM_OPENROUTER_MODEL_ID = 'tencent/hy4'

/** Legacy Hy3 / Hy4 preview ids — alias to the GA Hy4 route in routing and billing. */
export const HY3_PREVIEW_PUBLIC_MODEL_ID = 'tencent/hy3-preview'

export const HY3_DISPLAY_NAME = 'Tencent Hy4'

export const HY3_MARKET_INPUT_USD_PER_MTOK = 0.417
export const HY3_MARKET_OUTPUT_USD_PER_MTOK = 1.2505
/** Critique Inference API is 10% below market. */
export const HY3_CRITIQUE_PRICE_MULTIPLIER = 0.9

/** Training opt-in tier: 25% of standard Critique rates (75% off). */
export const HY3_TRAINING_OPT_IN_MULTIPLIER = 0.25

export const HY3_CONTEXT_TOKENS = 1_048_576
export const HY3_PARAMS_LABEL = 'Multimodal agentic flagship · 1M context'

/** PR review catalog floor for GA Hy4 (`tencent/hy4`). */
export const HY3_REVIEW_CREDIT_FLOOR = 1

export const HY3_REVIEW_RUN_LABEL = '1 credit / PR review'

export const HY3_REVIEW_RUN_SHORT_LABEL = '1 credit / run'

export const HY3_MODEL_DESCRIPTION =
  'Hy4 is Tencent’s official flagship agentic model, with substantial gains over the preview generation in long-horizon productivity, coding, tool use, and multi-step orchestration. It accepts text and image input, returns text, and provides a 1M-token context window.'

export const HY3_SWE_BENCH_VERIFIED_LABEL = 'Official Hy4 release'

export const HY3_SWE_BENCH_COMPARABLE_LABEL = 'GLM-5.4 · Kimi K3.1 class'

export const HY3_BLIND_EVAL_NOTE = 'Tencent reports broad gains over Hy4 Preview on long-horizon real-world tasks'

export function getHy3CritiqueInputUsdPerMtok(trainingOptIn = false) {
  const base = HY3_MARKET_INPUT_USD_PER_MTOK * HY3_CRITIQUE_PRICE_MULTIPLIER
  return trainingOptIn ? base * HY3_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getHy3CritiqueOutputUsdPerMtok(trainingOptIn = false) {
  const base = HY3_MARKET_OUTPUT_USD_PER_MTOK * HY3_CRITIQUE_PRICE_MULTIPLIER
  return trainingOptIn ? base * HY3_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isHy3PublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === HY3_PUBLIC_MODEL_ID ||
    normalized === 'hy4' ||
    normalized === 'tencent/hy4-preview' ||
    normalized === 'hy4-preview' ||
    normalized === 'tencent/hy3' ||
    normalized === 'hy3' ||
    normalized === HY3_PREVIEW_PUBLIC_MODEL_ID ||
    normalized === 'hy3-preview'
  )
}

export function resolveHy3UpstreamModelId(_modelId: string | null | undefined) {
  return HY3_UPSTREAM_OPENROUTER_MODEL_ID
}
