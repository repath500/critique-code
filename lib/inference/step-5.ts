import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const STEP_5_PUBLIC_MODEL_ID = 'stepfun/step-5'
export const STEP_5_UPSTREAM_OPENROUTER_MODEL_ID = 'stepfun/step-5'

export const STEP_5_DISPLAY_NAME = 'Step 5'

export const STEP_5_MARKET_INPUT_USD_PER_MTOK = 1.0
export const STEP_5_MARKET_OUTPUT_USD_PER_MTOK = 2.7

export const STEP_5_CONTEXT_TOKENS = 1_048_576
export const STEP_5_PARAMS_LABEL = '600B MoE (27B active) · multimodal · 1M context'

export const STEP_5_MODEL_DESCRIPTION =
  'Step 5 is StepFun’s latest flagship model for agentic work, built on a sparse mixture-of-experts architecture with 27B active and 600B total parameters. It accepts text, image, and video input and is tuned for long-horizon coding, tool use, and multimodal reasoning.'

export function getStep5InputUsdPerMtok(trainingOptIn = false) {
  const base = STEP_5_MARKET_INPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function getStep5OutputUsdPerMtok(trainingOptIn = false) {
  const base = STEP_5_MARKET_OUTPUT_USD_PER_MTOK
  return trainingOptIn ? base * INFERENCE_TRAINING_OPT_IN_MULTIPLIER : base
}

export function isStep5PublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === STEP_5_PUBLIC_MODEL_ID ||
    normalized === 'step-5' ||
    normalized === 'stepfun/step-5:nitro' ||
    normalized === 'stepfun/step-5:floor' ||
    normalized === 'arcee-ai/trinity-large-thinking' ||
    normalized === 'trinity-large-thinking' ||
    normalized === 'trinity-large'
  )
}
