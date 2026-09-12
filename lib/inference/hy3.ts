export const HY3_PUBLIC_MODEL_ID = 'tencent/hy3'
export const HY3_UPSTREAM_OPENROUTER_MODEL_ID = 'tencent/hy3'

/** Legacy preview id — aliases to GA in routing and billing. */
export const HY3_PREVIEW_PUBLIC_MODEL_ID = 'tencent/hy3-preview'

export const HY3_DISPLAY_NAME = 'Tencent Hy3'

export const HY3_MARKET_INPUT_USD_PER_MTOK = 0.14
export const HY3_MARKET_OUTPUT_USD_PER_MTOK = 0.58
/** Critique Inference API is 10% below market. */
export const HY3_CRITIQUE_PRICE_MULTIPLIER = 0.9

/** Training opt-in tier: 25% of standard Critique rates (75% off). */
export const HY3_TRAINING_OPT_IN_MULTIPLIER = 0.25

export const HY3_CONTEXT_TOKENS = 262_144
export const HY3_PARAMS_LABEL = '295B MoE (21B active)'

/** PR review catalog floor for GA Hy3 (`tencent/hy3`). */
export const HY3_REVIEW_CREDIT_FLOOR = 1

export const HY3_REVIEW_RUN_LABEL = '1 credit / PR review'

export const HY3_REVIEW_RUN_SHORT_LABEL = '1 credit / run'

export const HY3_MODEL_DESCRIPTION =
  'Hy3 is a 295B-parameter Mixture-of-Experts model from Tencent (21B active) built for reasoning, agentic workflows, and production use. Configurable reasoning effort — direct no-think by default, plus low and high chain-of-thought for complex math, coding, and multi-step problems. Strong tool-calling across agent scaffoldings with grounded, anti-hallucination behavior.'

/** Tencent-reported SWE-bench Verified (Hy3 preview, Apr 2026). */
export const HY3_SWE_BENCH_VERIFIED_LABEL = '74.4% SWE-bench Verified'

/** Comparable open agent models in the same SWE-bench band (vendor tables, Apr 2026). */
export const HY3_SWE_BENCH_COMPARABLE_LABEL = 'Kimi K2.5 · GLM-5 class'

/** Tencent expert blind eval on real workflows (Hy3 GA README, Jul 2026). */
export const HY3_BLIND_EVAL_NOTE = '2.67/4 expert score — ahead of GLM-5.1 (2.51/4)'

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
    normalized === 'hy3' ||
    normalized === HY3_PREVIEW_PUBLIC_MODEL_ID ||
    normalized === 'hy3-preview'
  )
}

export function resolveHy3UpstreamModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (normalized === HY3_PREVIEW_PUBLIC_MODEL_ID || normalized === 'hy3-preview') {
    return HY3_PREVIEW_PUBLIC_MODEL_ID
  }
  return HY3_UPSTREAM_OPENROUTER_MODEL_ID
}
