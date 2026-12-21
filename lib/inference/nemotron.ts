import { INFERENCE_PRICING } from '../pricing/catalog.ts'
import { INFERENCE_TRAINING_OPT_IN_MULTIPLIER } from './training-opt-in.ts'

export const NEMOTRON_PUBLIC_MODEL_ID = 'nvidia/nemotron-3-ultra-550b-a55b'
export const NEMOTRON_UPSTREAM_OPENROUTER_MODEL_ID = 'nvidia/nemotron-3-ultra-550b-a55b'

export const NEMOTRON_DISPLAY_NAME = 'NVIDIA Nemotron 3 Ultra'

export const NEMOTRON_CONTEXT_TOKENS = 262_144

export const NEMOTRON_MARKET_INPUT_USD_PER_MTOK = 0.3
export const NEMOTRON_MARKET_OUTPUT_USD_PER_MTOK = 1.2

/** @deprecated Use getNemotronCritiqueInputUsdPerMtok() for time-aware pricing. */
export const NEMOTRON_CRITIQUE_DISCOUNT = 1

/** @deprecated Use getNemotronCritiqueInputUsdPerMtok() for time-aware pricing. */
export const NEMOTRON_CRITIQUE_INPUT_USD_PER_MTOK =
  NEMOTRON_MARKET_INPUT_USD_PER_MTOK

/** @deprecated Use getNemotronCritiqueOutputUsdPerMtok() for time-aware pricing. */
export const NEMOTRON_CRITIQUE_OUTPUT_USD_PER_MTOK =
  NEMOTRON_MARKET_OUTPUT_USD_PER_MTOK

/** Historical ledger unit; independent of current subscription and dollar-balance pricing. */
export const INFERENCE_CREDIT_USD_VALUE =
  INFERENCE_PRICING.legacyCreditUsd

export const NEMOTRON_MODEL_DESCRIPTION =
  'NVIDIA Nemotron 3 Ultra is an open frontier-reasoning and orchestration model from NVIDIA, with 55B active parameters out of 550B total (MoE). Built on a hybrid Transformer-Mamba mixture-of-experts architecture, it supports text input and output with a 256K-token context window on the current paid OpenRouter route. It is suited for long-running agentic workflows, including agent orchestration, coding agents, deep research, and complex enterprise tasks. It is particularly strong at multi-step reasoning and planning, with high-throughput inference designed for high-volume agent pipelines. It is part of the NVIDIA Nemotron family of open models for agentic AI.'

export function getNemotronCritiqueInputUsdPerMtok(trainingOptIn = false) {
  return NEMOTRON_MARKET_INPUT_USD_PER_MTOK * (trainingOptIn ? INFERENCE_TRAINING_OPT_IN_MULTIPLIER : 1)
}

export function getNemotronCritiqueOutputUsdPerMtok(trainingOptIn = false) {
  return NEMOTRON_MARKET_OUTPUT_USD_PER_MTOK * (trainingOptIn ? INFERENCE_TRAINING_OPT_IN_MULTIPLIER : 1)
}

export function isNemotronPublicModelId(modelId: string | null | undefined) {
  const normalized = modelId?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized === NEMOTRON_PUBLIC_MODEL_ID ||
    normalized === NEMOTRON_UPSTREAM_OPENROUTER_MODEL_ID ||
    normalized === 'nemotron-3-ultra' ||
    normalized === 'critique/nemotron-3-ultra'
  )
}

export function estimateNemotronUsageUsd(args: {
  promptTokens: number
  completionTokens: number
  reasoningTokens?: number
  at?: Date
  trainingOptIn?: boolean
}) {
  const promptTokens = Math.max(0, args.promptTokens)
  const completionTokens = Math.max(0, args.completionTokens + (args.reasoningTokens ?? 0))
  const inputUsd = (promptTokens / 1_000_000) * getNemotronCritiqueInputUsdPerMtok(args.trainingOptIn)
  const outputUsd = (completionTokens / 1_000_000) * getNemotronCritiqueOutputUsdPerMtok(args.trainingOptIn)
  return {
    inputUsd,
    outputUsd,
    totalUsd: inputUsd + outputUsd,
    introPromoActive: false,
    trainingOptIn: args.trainingOptIn === true,
  }
}

export function estimateNemotronCredits(args: {
  promptTokens: number
  completionTokens: number
  reasoningTokens?: number
  at?: Date
  trainingOptIn?: boolean
}) {
  const { totalUsd } = estimateNemotronUsageUsd(args)
  if (totalUsd <= 0) return 0
  return Math.max(1, Math.ceil(totalUsd / INFERENCE_CREDIT_USD_VALUE))
}

export { formatUsdPerMtok } from './pricing-format.ts'
