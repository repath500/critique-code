import {
  estimateNemotronCredits,
  estimateNemotronUsageUsd,
  getNemotronCritiqueInputUsdPerMtok,
  getNemotronCritiqueOutputUsdPerMtok,
  isNemotronPublicModelId,
  NEMOTRON_DISPLAY_NAME,
  NEMOTRON_MARKET_INPUT_USD_PER_MTOK,
  NEMOTRON_MARKET_OUTPUT_USD_PER_MTOK,
  NEMOTRON_PUBLIC_MODEL_ID,
  NEMOTRON_UPSTREAM_OPENROUTER_MODEL_ID,
} from './nemotron.ts'
import {
  DEEPSEEK_V4_FLASH_DISPLAY_NAME,
  DEEPSEEK_V4_FLASH_MARKET_INPUT_USD_PER_MTOK,
  DEEPSEEK_V4_FLASH_MARKET_OUTPUT_USD_PER_MTOK,
  DEEPSEEK_V4_FLASH_PUBLIC_MODEL_ID,
  DEEPSEEK_V4_FLASH_TRAINING_OPT_IN_MULTIPLIER,
  DEEPSEEK_V4_FLASH_UPSTREAM_OPENROUTER_MODEL_ID,
  getDeepSeekV4FlashInputUsdPerMtok,
  getDeepSeekV4FlashOutputUsdPerMtok,
  isDeepSeekV4FlashPublicModelId,
} from './deepseek-inference.ts'
import {
  DEEPSEEK_V41_FLASH_DISPLAY_NAME,
  DEEPSEEK_V41_FLASH_MARKET_INPUT_USD_PER_MTOK,
  DEEPSEEK_V41_FLASH_MARKET_OUTPUT_USD_PER_MTOK,
  DEEPSEEK_V41_FLASH_PUBLIC_MODEL_ID,
  DEEPSEEK_V41_FLASH_UPSTREAM_OPENROUTER_MODEL_ID,
  getDeepSeekV41FlashInputUsdPerMtok,
  getDeepSeekV41FlashOutputUsdPerMtok,
  isDeepSeekV41FlashPublicModelId,
} from './deepseek-v41-flash.ts'
import {
  getHy3CritiqueInputUsdPerMtok,
  getHy3CritiqueOutputUsdPerMtok,
  HY3_DISPLAY_NAME,
  HY3_MARKET_INPUT_USD_PER_MTOK,
  HY3_MARKET_OUTPUT_USD_PER_MTOK,
  HY3_PUBLIC_MODEL_ID,
  HY3_UPSTREAM_OPENROUTER_MODEL_ID,
  isHy3PublicModelId,
  resolveHy3UpstreamModelId,
} from './hy3.ts'
import {
  getKimiK26InputUsdPerMtok,
  getKimiK26OutputUsdPerMtok,
  isKimiK26PublicModelId,
  KIMI_K26_DISPLAY_NAME,
  KIMI_K26_MARKET_INPUT_USD_PER_MTOK,
  KIMI_K26_MARKET_OUTPUT_USD_PER_MTOK,
  KIMI_K26_PUBLIC_MODEL_ID,
  KIMI_K26_UPSTREAM_OPENROUTER_MODEL_ID,
} from './kimi-k26.ts'
import {
  getKimiK27CodeInputUsdPerMtok,
  getKimiK27CodeOutputUsdPerMtok,
  isKimiK27CodePublicModelId,
  KIMI_K27_CODE_DISPLAY_NAME,
  KIMI_K27_CODE_MARKET_INPUT_USD_PER_MTOK,
  KIMI_K27_CODE_MARKET_OUTPUT_USD_PER_MTOK,
  KIMI_K27_CODE_PUBLIC_MODEL_ID,
  KIMI_K27_CODE_UPSTREAM_OPENROUTER_MODEL_ID,
} from './kimi-k27-code.ts'
import {
  getGlm51InputUsdPerMtok,
  getGlm51OutputUsdPerMtok,
  GLM_51_DISPLAY_NAME,
  GLM_51_MARKET_INPUT_USD_PER_MTOK,
  GLM_51_MARKET_OUTPUT_USD_PER_MTOK,
  GLM_51_PUBLIC_MODEL_ID,
  GLM_51_UPSTREAM_OPENROUTER_MODEL_ID,
  isGlm51PublicModelId,
} from './glm-51.ts'
import {
  getTrinityLargeThinkingInputUsdPerMtok,
  getTrinityLargeThinkingOutputUsdPerMtok,
  isTrinityLargeThinkingPublicModelId,
  TRINITY_LARGE_THINKING_DISPLAY_NAME,
  TRINITY_LARGE_THINKING_MARKET_INPUT_USD_PER_MTOK,
  TRINITY_LARGE_THINKING_MARKET_OUTPUT_USD_PER_MTOK,
  TRINITY_LARGE_THINKING_PUBLIC_MODEL_ID,
  TRINITY_LARGE_THINKING_UPSTREAM_OPENROUTER_MODEL_ID,
} from './trinity-large-thinking.ts'
import {
  getQwen37FlashInputUsdPerMtok,
  getQwen37FlashOutputUsdPerMtok,
  isQwen37FlashPublicModelId,
  QWEN_37_FLASH_DISPLAY_NAME,
  QWEN_37_FLASH_MARKET_INPUT_USD_PER_MTOK,
  QWEN_37_FLASH_MARKET_OUTPUT_USD_PER_MTOK,
  QWEN_37_FLASH_PUBLIC_MODEL_ID,
  QWEN_37_FLASH_UPSTREAM_OPENROUTER_MODEL_ID,
} from './qwen-37-flash.ts'
import {
  getMinimaxM3InputUsdPerMtok,
  getMinimaxM3OutputUsdPerMtok,
  isMinimaxM3PublicModelId,
  MINIMAX_M3_DISPLAY_NAME,
  MINIMAX_M3_MARKET_INPUT_USD_PER_MTOK,
  MINIMAX_M3_MARKET_OUTPUT_USD_PER_MTOK,
  MINIMAX_M3_PUBLIC_MODEL_ID,
  MINIMAX_M3_UPSTREAM_OPENROUTER_MODEL_ID,
} from './minimax-m3.ts'
import {
  getKatCoderProInputUsdPerMtok,
  getKatCoderProOutputUsdPerMtok,
  isKatCoderProPublicModelId,
  KAT_CODER_PRO_DISPLAY_NAME,
  KAT_CODER_PRO_MARKET_INPUT_USD_PER_MTOK,
  KAT_CODER_PRO_MARKET_OUTPUT_USD_PER_MTOK,
  KAT_CODER_PRO_PUBLIC_MODEL_ID,
  KAT_CODER_PRO_UPSTREAM_OPENROUTER_MODEL_ID,
} from './kat-coder-pro.ts'
import {
  getLing30FlashInputUsdPerMtok,
  getLing30FlashOutputUsdPerMtok,
  isLing30FlashPublicModelId,
  LING_30_FLASH_DISPLAY_NAME,
  LING_30_FLASH_MARKET_INPUT_USD_PER_MTOK,
  LING_30_FLASH_MARKET_OUTPUT_USD_PER_MTOK,
  LING_30_FLASH_PUBLIC_MODEL_ID,
  LING_30_FLASH_UPSTREAM_OPENROUTER_MODEL_ID,
} from './ling-30-flash.ts'
import {
  getSeed20CodeInputUsdPerMtok,
  getSeed20CodeOutputUsdPerMtok,
  isSeed20CodePublicModelId,
  SEED_20_CODE_DISPLAY_NAME,
  SEED_20_CODE_MARKET_INPUT_USD_PER_MTOK,
  SEED_20_CODE_MARKET_OUTPUT_USD_PER_MTOK,
  SEED_20_CODE_PUBLIC_MODEL_ID,
  SEED_20_CODE_UPSTREAM_OPENROUTER_MODEL_ID,
} from './seed-20-code.ts'
import {
  getQwen3824tInputUsdPerMtok,
  getQwen3824tOutputUsdPerMtok,
  isQwen3824tPublicModelId,
  QWEN_38_24T_DISPLAY_NAME,
  QWEN_38_24T_MARKET_INPUT_USD_PER_MTOK,
  QWEN_38_24T_MARKET_OUTPUT_USD_PER_MTOK,
  QWEN_38_24T_PUBLIC_MODEL_ID,
  QWEN_38_24T_UPSTREAM_OPENROUTER_MODEL_ID,
} from './qwen-38-24t.ts'
import {
  getMuseGlimmer30bInputUsdPerMtok,
  getMuseGlimmer30bOutputUsdPerMtok,
  isMuseGlimmer30bPublicModelId,
  MUSE_GLIMMER_30B_DISPLAY_NAME,
  MUSE_GLIMMER_30B_MARKET_INPUT_USD_PER_MTOK,
  MUSE_GLIMMER_30B_MARKET_OUTPUT_USD_PER_MTOK,
  MUSE_GLIMMER_30B_PUBLIC_MODEL_ID,
  MUSE_GLIMMER_30B_UPSTREAM_OPENROUTER_MODEL_ID,
} from './muse-glimmer-30b.ts'
import {
  getMuseSpark12InputUsdPerMtok,
  getMuseSpark12OutputUsdPerMtok,
  isMuseSpark12PublicModelId,
  MUSE_SPARK_12_DISPLAY_NAME,
  MUSE_SPARK_12_MARKET_INPUT_USD_PER_MTOK,
  MUSE_SPARK_12_MARKET_OUTPUT_USD_PER_MTOK,
  MUSE_SPARK_12_PUBLIC_MODEL_ID,
  MUSE_SPARK_12_UPSTREAM_OPENROUTER_MODEL_ID,
} from './muse-spark-12.ts'
import {
  getQwen3827bInputUsdPerMtok,
  getQwen3827bOutputUsdPerMtok,
  isQwen3827bPublicModelId,
  QWEN_38_27B_DISPLAY_NAME,
  QWEN_38_27B_MARKET_INPUT_USD_PER_MTOK,
  QWEN_38_27B_MARKET_OUTPUT_USD_PER_MTOK,
  QWEN_38_27B_PUBLIC_MODEL_ID,
  QWEN_38_27B_UPSTREAM_OPENROUTER_MODEL_ID,
} from './qwen-38-27b.ts'
import {
  getLagunaS21InputUsdPerMtok,
  getLagunaS21OutputUsdPerMtok,
  isLagunaS21PublicModelId,
  LAGUNA_S_21_DISPLAY_NAME,
  LAGUNA_S_21_MARKET_INPUT_USD_PER_MTOK,
  LAGUNA_S_21_MARKET_OUTPUT_USD_PER_MTOK,
  LAGUNA_S_21_PUBLIC_MODEL_ID,
  LAGUNA_S_21_UPSTREAM_OPENROUTER_MODEL_ID,
} from './laguna-s-21.ts'
import {
  getGrok46InputUsdPerMtok,
  getGrok46OutputUsdPerMtok,
  isGrok46PublicModelId,
  GROK_46_DISPLAY_NAME,
  GROK_46_MARKET_INPUT_USD_PER_MTOK,
  GROK_46_MARKET_OUTPUT_USD_PER_MTOK,
  GROK_46_PUBLIC_MODEL_ID,
  GROK_46_UPSTREAM_OPENROUTER_MODEL_ID,
} from './grok-46.ts'
import {
  getKimiK3InputUsdPerMtok,
  getKimiK3OutputUsdPerMtok,
  isKimiK3PublicModelId,
  KIMI_K3_DISPLAY_NAME,
  KIMI_K3_MARKET_INPUT_USD_PER_MTOK,
  KIMI_K3_MARKET_OUTPUT_USD_PER_MTOK,
  KIMI_K3_PUBLIC_MODEL_ID,
  KIMI_K3_UPSTREAM_OPENROUTER_MODEL_ID,
} from './kimi-k3.ts'
import {
  getGemini37FlashInputUsdPerMtok,
  getGemini37FlashOutputUsdPerMtok,
  isGemini37FlashPublicModelId,
  GEMINI_37_FLASH_DISPLAY_NAME,
  GEMINI_37_FLASH_MARKET_INPUT_USD_PER_MTOK,
  GEMINI_37_FLASH_MARKET_OUTPUT_USD_PER_MTOK,
  GEMINI_37_FLASH_PUBLIC_MODEL_ID,
  GEMINI_37_FLASH_UPSTREAM_OPENROUTER_MODEL_ID,
} from './gemini-37-flash.ts'
import {
  getFuguUltraInputUsdPerMtok,
  getFuguUltraOutputUsdPerMtok,
  isFuguUltraPublicModelId,
  FUGU_ULTRA_DISPLAY_NAME,
  FUGU_ULTRA_MARKET_INPUT_USD_PER_MTOK,
  FUGU_ULTRA_MARKET_OUTPUT_USD_PER_MTOK,
  FUGU_ULTRA_PUBLIC_MODEL_ID,
  FUGU_ULTRA_UPSTREAM_OPENROUTER_MODEL_ID,
} from './fugu-ultra.ts'
import { INFERENCE_CREDIT_USD_VALUE } from './nemotron.ts'
import { getRuntimeModelById, normalizeRuntimeModelId, RUNTIME_MODELS } from '../models/catalog.ts'
import { getFrontierRateCard } from './frontier-rate-cards.ts'
import { toOpenRouterRequestModelId } from '../models/openrouter-routing.ts'
import { CODING_AUTO_OFFERS, isCodingAutoModelId, resolveCodingAutoPublicId } from './coding-router.ts'

export type InferenceModelOffer = {
  publicId: string
  upstreamModelId: string
  displayName: string
  isDefault?: boolean
  supportsTrainingOptIn?: boolean
  /**
   * When false, the model is accepted by the Inference proxy (same ids as /pricing)
   * but is not marketed as a Critique-resold offer on /inference-api.
   */
  listed?: boolean
}

export type InferencePricingContext = {
  at?: Date
  /** 75% off token rates on training-opt-in models when true. */
  trainingOptIn?: boolean
  /** @deprecated Use trainingOptIn */
  deepseekTrainingOptIn?: boolean
}

function isTrainingOptInEnabled(pricing?: InferencePricingContext) {
  return pricing?.trainingOptIn === true || pricing?.deepseekTrainingOptIn === true
}

const INFERENCE_MODELS: InferenceModelOffer[] = [
  ...CODING_AUTO_OFFERS.map((offer) => ({
    publicId: offer.publicId,
    upstreamModelId: offer.publicId,
    displayName: offer.displayName,
  })),
  {
    publicId: DEEPSEEK_V4_FLASH_PUBLIC_MODEL_ID,
    upstreamModelId: DEEPSEEK_V4_FLASH_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: DEEPSEEK_V4_FLASH_DISPLAY_NAME,
    isDefault: true,
    supportsTrainingOptIn: true,
  },
  {
    publicId: DEEPSEEK_V41_FLASH_PUBLIC_MODEL_ID,
    upstreamModelId: DEEPSEEK_V41_FLASH_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: DEEPSEEK_V41_FLASH_DISPLAY_NAME,
    supportsTrainingOptIn: true,
  },
  {
    publicId: QWEN_37_FLASH_PUBLIC_MODEL_ID,
    upstreamModelId: QWEN_37_FLASH_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: QWEN_37_FLASH_DISPLAY_NAME,
    supportsTrainingOptIn: true,
  },
  {
    publicId: LING_30_FLASH_PUBLIC_MODEL_ID,
    upstreamModelId: LING_30_FLASH_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: LING_30_FLASH_DISPLAY_NAME,
    supportsTrainingOptIn: true,
  },
  {
    publicId: HY3_PUBLIC_MODEL_ID,
    upstreamModelId: HY3_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: HY3_DISPLAY_NAME,
    supportsTrainingOptIn: true,
  },
  {
    publicId: NEMOTRON_PUBLIC_MODEL_ID,
    upstreamModelId: NEMOTRON_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: NEMOTRON_DISPLAY_NAME,
    supportsTrainingOptIn: true,
  },
  {
    publicId: MINIMAX_M3_PUBLIC_MODEL_ID,
    upstreamModelId: MINIMAX_M3_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: MINIMAX_M3_DISPLAY_NAME,
    supportsTrainingOptIn: true,
  },
  {
    publicId: KAT_CODER_PRO_PUBLIC_MODEL_ID,
    upstreamModelId: KAT_CODER_PRO_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: KAT_CODER_PRO_DISPLAY_NAME,
    supportsTrainingOptIn: true,
  },
  {
    publicId: KIMI_K26_PUBLIC_MODEL_ID,
    upstreamModelId: KIMI_K26_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: KIMI_K26_DISPLAY_NAME,
    supportsTrainingOptIn: true,
  },
  {
    publicId: KIMI_K27_CODE_PUBLIC_MODEL_ID,
    upstreamModelId: KIMI_K27_CODE_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: KIMI_K27_CODE_DISPLAY_NAME,
    supportsTrainingOptIn: true,
  },
  {
    publicId: GLM_51_PUBLIC_MODEL_ID,
    upstreamModelId: GLM_51_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: GLM_51_DISPLAY_NAME,
    supportsTrainingOptIn: true,
  },
  {
    publicId: TRINITY_LARGE_THINKING_PUBLIC_MODEL_ID,
    upstreamModelId: TRINITY_LARGE_THINKING_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: TRINITY_LARGE_THINKING_DISPLAY_NAME,
    supportsTrainingOptIn: true,
  },
  {
    publicId: SEED_20_CODE_PUBLIC_MODEL_ID,
    upstreamModelId: SEED_20_CODE_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: SEED_20_CODE_DISPLAY_NAME,
    supportsTrainingOptIn: true,
  },
  {
    publicId: QWEN_38_24T_PUBLIC_MODEL_ID,
    upstreamModelId: QWEN_38_24T_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: QWEN_38_24T_DISPLAY_NAME,
    supportsTrainingOptIn: true,
  },
  {
    publicId: MUSE_GLIMMER_30B_PUBLIC_MODEL_ID,
    upstreamModelId: MUSE_GLIMMER_30B_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: MUSE_GLIMMER_30B_DISPLAY_NAME,
    supportsTrainingOptIn: true,
  },
  {
    publicId: MUSE_SPARK_12_PUBLIC_MODEL_ID,
    upstreamModelId: MUSE_SPARK_12_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: MUSE_SPARK_12_DISPLAY_NAME,
    supportsTrainingOptIn: true,
  },
  {
    publicId: QWEN_38_27B_PUBLIC_MODEL_ID,
    upstreamModelId: QWEN_38_27B_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: QWEN_38_27B_DISPLAY_NAME,
    supportsTrainingOptIn: true,
  },
  {
    publicId: LAGUNA_S_21_PUBLIC_MODEL_ID,
    upstreamModelId: LAGUNA_S_21_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: LAGUNA_S_21_DISPLAY_NAME,
    supportsTrainingOptIn: true,
  },
  {
    publicId: GROK_46_PUBLIC_MODEL_ID,
    upstreamModelId: GROK_46_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: GROK_46_DISPLAY_NAME,
    supportsTrainingOptIn: false,
  },
  {
    publicId: KIMI_K3_PUBLIC_MODEL_ID,
    upstreamModelId: KIMI_K3_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: KIMI_K3_DISPLAY_NAME,
    supportsTrainingOptIn: false,
  },
  {
    publicId: GEMINI_37_FLASH_PUBLIC_MODEL_ID,
    upstreamModelId: GEMINI_37_FLASH_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: GEMINI_37_FLASH_DISPLAY_NAME,
    supportsTrainingOptIn: false,
  },
  {
    publicId: FUGU_ULTRA_PUBLIC_MODEL_ID,
    upstreamModelId: FUGU_ULTRA_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: FUGU_ULTRA_DISPLAY_NAME,
    supportsTrainingOptIn: false,
  },
]

const ADDITIONAL_LISTED_RATE_CARDS = [
  {
    match: isDeepSeekV41FlashPublicModelId,
    publicId: DEEPSEEK_V41_FLASH_PUBLIC_MODEL_ID,
    getInput: getDeepSeekV41FlashInputUsdPerMtok,
    getOutput: getDeepSeekV41FlashOutputUsdPerMtok,
    marketInputUsdPerMtok: DEEPSEEK_V41_FLASH_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: DEEPSEEK_V41_FLASH_MARKET_OUTPUT_USD_PER_MTOK,
  },
  {
    match: isSeed20CodePublicModelId,
    publicId: SEED_20_CODE_PUBLIC_MODEL_ID,
    getInput: getSeed20CodeInputUsdPerMtok,
    getOutput: getSeed20CodeOutputUsdPerMtok,
    marketInputUsdPerMtok: SEED_20_CODE_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: SEED_20_CODE_MARKET_OUTPUT_USD_PER_MTOK,
  },
  {
    match: isQwen3824tPublicModelId,
    publicId: QWEN_38_24T_PUBLIC_MODEL_ID,
    getInput: getQwen3824tInputUsdPerMtok,
    getOutput: getQwen3824tOutputUsdPerMtok,
    marketInputUsdPerMtok: QWEN_38_24T_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: QWEN_38_24T_MARKET_OUTPUT_USD_PER_MTOK,
  },
  {
    match: isMuseGlimmer30bPublicModelId,
    publicId: MUSE_GLIMMER_30B_PUBLIC_MODEL_ID,
    getInput: getMuseGlimmer30bInputUsdPerMtok,
    getOutput: getMuseGlimmer30bOutputUsdPerMtok,
    marketInputUsdPerMtok: MUSE_GLIMMER_30B_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: MUSE_GLIMMER_30B_MARKET_OUTPUT_USD_PER_MTOK,
  },
  {
    match: isMuseSpark12PublicModelId,
    publicId: MUSE_SPARK_12_PUBLIC_MODEL_ID,
    getInput: getMuseSpark12InputUsdPerMtok,
    getOutput: getMuseSpark12OutputUsdPerMtok,
    marketInputUsdPerMtok: MUSE_SPARK_12_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: MUSE_SPARK_12_MARKET_OUTPUT_USD_PER_MTOK,
  },
  {
    match: isQwen3827bPublicModelId,
    publicId: QWEN_38_27B_PUBLIC_MODEL_ID,
    getInput: getQwen3827bInputUsdPerMtok,
    getOutput: getQwen3827bOutputUsdPerMtok,
    marketInputUsdPerMtok: QWEN_38_27B_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: QWEN_38_27B_MARKET_OUTPUT_USD_PER_MTOK,
  },
  {
    match: isLagunaS21PublicModelId,
    publicId: LAGUNA_S_21_PUBLIC_MODEL_ID,
    getInput: getLagunaS21InputUsdPerMtok,
    getOutput: getLagunaS21OutputUsdPerMtok,
    marketInputUsdPerMtok: LAGUNA_S_21_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: LAGUNA_S_21_MARKET_OUTPUT_USD_PER_MTOK,
  },
  {
    match: isGrok46PublicModelId,
    publicId: GROK_46_PUBLIC_MODEL_ID,
    getInput: getGrok46InputUsdPerMtok,
    getOutput: getGrok46OutputUsdPerMtok,
    marketInputUsdPerMtok: GROK_46_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: GROK_46_MARKET_OUTPUT_USD_PER_MTOK,
    eligibleForTrainingOptIn: false,
  },
  {
    match: isKimiK3PublicModelId,
    publicId: KIMI_K3_PUBLIC_MODEL_ID,
    getInput: getKimiK3InputUsdPerMtok,
    getOutput: getKimiK3OutputUsdPerMtok,
    marketInputUsdPerMtok: KIMI_K3_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: KIMI_K3_MARKET_OUTPUT_USD_PER_MTOK,
    eligibleForTrainingOptIn: false,
  },
  {
    match: isGemini37FlashPublicModelId,
    publicId: GEMINI_37_FLASH_PUBLIC_MODEL_ID,
    getInput: getGemini37FlashInputUsdPerMtok,
    getOutput: getGemini37FlashOutputUsdPerMtok,
    marketInputUsdPerMtok: GEMINI_37_FLASH_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: GEMINI_37_FLASH_MARKET_OUTPUT_USD_PER_MTOK,
    eligibleForTrainingOptIn: false,
  },
  {
    match: isFuguUltraPublicModelId,
    publicId: FUGU_ULTRA_PUBLIC_MODEL_ID,
    getInput: getFuguUltraInputUsdPerMtok,
    getOutput: getFuguUltraOutputUsdPerMtok,
    marketInputUsdPerMtok: FUGU_ULTRA_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: FUGU_ULTRA_MARKET_OUTPUT_USD_PER_MTOK,
    eligibleForTrainingOptIn: false,
  },
] as const

function findAdditionalListedRateCard(modelId: string) {
  return ADDITIONAL_LISTED_RATE_CARDS.find((card) => card.match(modelId)) ?? null
}

export function inferenceModelSupportsTrainingOptIn(publicModelId: string | null | undefined) {
  const resolved = resolveInferenceModel(publicModelId)
  return resolved?.supportsTrainingOptIn === true
}

/** Critique-resold Inference offers shown on /inference-api and rate cards. */
export function listInferenceModelOffers() {
  return INFERENCE_MODELS
}

function runtimeModelToProxyOffer(model: (typeof RUNTIME_MODELS)[number]): InferenceModelOffer {
  return {
    publicId: model.id,
    upstreamModelId: toOpenRouterRequestModelId(model.id) ?? model.id,
    displayName: model.displayName,
    listed: false,
    supportsTrainingOptIn: false,
  }
}

/**
 * Every model the Inference proxy will accept: resell offers plus the full
 * /pricing runtime catalog (Opus, GPT, Gemini, etc.) for passthrough billing.
 */
export function listProxyableInferenceModels(): InferenceModelOffer[] {
  const listed = listInferenceModelOffers()
  const listedIds = new Set(listed.map((model) => model.publicId))
  const catalog = RUNTIME_MODELS
    .filter((model) => !listedIds.has(model.id))
    .map(runtimeModelToProxyOffer)
  return [...listed, ...catalog]
}

export function isListedInferenceOffer(offer: InferenceModelOffer | null | undefined) {
  return Boolean(offer && offer.listed !== false)
}

export function getDefaultInferenceModelId() {
  return DEEPSEEK_V4_FLASH_PUBLIC_MODEL_ID
}

export function resolveInferenceModel(modelId: string | null | undefined) {
  const normalized = modelId?.trim()
  if (!normalized) return null

  if (isCodingAutoModelId(normalized)) {
    const publicId = resolveCodingAutoPublicId(normalized)
    return INFERENCE_MODELS.find((m) => m.publicId === publicId) ?? null
  }

  if (isDeepSeekV4FlashPublicModelId(normalized)) {
    return INFERENCE_MODELS.find((m) => m.publicId === DEEPSEEK_V4_FLASH_PUBLIC_MODEL_ID) ?? null
  }
  if (isDeepSeekV41FlashPublicModelId(normalized)) {
    return INFERENCE_MODELS.find((m) => m.publicId === DEEPSEEK_V41_FLASH_PUBLIC_MODEL_ID) ?? null
  }
  if (isQwen37FlashPublicModelId(normalized)) {
    return INFERENCE_MODELS.find((m) => m.publicId === QWEN_37_FLASH_PUBLIC_MODEL_ID) ?? null
  }
  if (isLing30FlashPublicModelId(normalized)) {
    return INFERENCE_MODELS.find((m) => m.publicId === LING_30_FLASH_PUBLIC_MODEL_ID) ?? null
  }
  if (isHy3PublicModelId(normalized)) {
    return INFERENCE_MODELS.find((m) => m.publicId === HY3_PUBLIC_MODEL_ID) ?? null
  }
  if (isNemotronPublicModelId(normalized)) {
    return INFERENCE_MODELS.find((m) => m.publicId === NEMOTRON_PUBLIC_MODEL_ID) ?? null
  }
  if (isMinimaxM3PublicModelId(normalized)) {
    return INFERENCE_MODELS.find((m) => m.publicId === MINIMAX_M3_PUBLIC_MODEL_ID) ?? null
  }
  if (isKatCoderProPublicModelId(normalized)) {
    return INFERENCE_MODELS.find((m) => m.publicId === KAT_CODER_PRO_PUBLIC_MODEL_ID) ?? null
  }
  if (isKimiK26PublicModelId(normalized)) {
    return INFERENCE_MODELS.find((m) => m.publicId === KIMI_K26_PUBLIC_MODEL_ID) ?? null
  }
  if (isKimiK27CodePublicModelId(normalized)) {
    return INFERENCE_MODELS.find((m) => m.publicId === KIMI_K27_CODE_PUBLIC_MODEL_ID) ?? null
  }
  if (isGlm51PublicModelId(normalized)) {
    return INFERENCE_MODELS.find((m) => m.publicId === GLM_51_PUBLIC_MODEL_ID) ?? null
  }
  if (isTrinityLargeThinkingPublicModelId(normalized)) {
    return INFERENCE_MODELS.find((m) => m.publicId === TRINITY_LARGE_THINKING_PUBLIC_MODEL_ID) ?? null
  }
  const additional = findAdditionalListedRateCard(normalized)
  if (additional) {
    return INFERENCE_MODELS.find((m) => m.publicId === additional.publicId) ?? null
  }

  const runtime = getRuntimeModelById(normalized)
  if (runtime) return runtimeModelToProxyOffer(runtime)

  return null
}

/** Public ids for Critique-resold Inference offers (marketing / rate cards). */
export function supportedInferenceModelIds() {
  return INFERENCE_MODELS.map((m) => m.publicId)
}

export function unsupportedInferenceModelMessage() {
  return [
    `Unsupported model. Critique-resold Inference offers: ${supportedInferenceModelIds().join(', ')}.`,
    'Any model id from the Critique /pricing catalog is also accepted by the proxy (for example anthropic/claude-opus-5).',
  ].join(' ')
}

function estimateGenericCredits(totalUsd: number) {
  if (totalUsd <= 0) return 0
  return Math.max(1, Math.ceil(totalUsd / INFERENCE_CREDIT_USD_VALUE))
}

function estimateTokenUsd(args: {
  promptTokens: number
  completionTokens: number
  inputRate: number
  outputRate: number
  trainingOptIn: boolean
}) {
  const inputUsd = (args.promptTokens / 1_000_000) * args.inputRate
  const outputUsd = (args.completionTokens / 1_000_000) * args.outputRate
  return { inputUsd, outputUsd, totalUsd: inputUsd + outputUsd, introPromoActive: false, trainingOptIn: args.trainingOptIn }
}

export function estimateInferenceUsageUsd(args: {
  modelId: string
  promptTokens: number
  completionTokens: number
  reasoningTokens?: number
  pricing?: InferencePricingContext
  /** OpenRouter-reported native USD cost when Critique has no resell rate card. */
  nativeCostUsd?: number
}) {
  const at = args.pricing?.at ?? new Date()
  const promptTokens = Math.max(0, args.promptTokens)
  const completionTokens = Math.max(0, args.completionTokens + (args.reasoningTokens ?? 0))
  const trainingOptIn = isTrainingOptInEnabled(args.pricing)

  const frontierRateCard = getFrontierRateCard(normalizeRuntimeModelId(args.modelId))
  if (frontierRateCard) {
    return estimateTokenUsd({
      promptTokens,
      completionTokens,
      inputRate: frontierRateCard.inputUsdPerMtok,
      outputRate: frontierRateCard.outputUsdPerMtok,
      trainingOptIn: false,
    })
  }

  if (isNemotronPublicModelId(args.modelId)) {
    return estimateNemotronUsageUsd({
      promptTokens,
      completionTokens,
      at,
      trainingOptIn,
    })
  }

  if (isHy3PublicModelId(args.modelId)) {
    return estimateTokenUsd({
      promptTokens,
      completionTokens,
      inputRate: getHy3CritiqueInputUsdPerMtok(trainingOptIn),
      outputRate: getHy3CritiqueOutputUsdPerMtok(trainingOptIn),
      trainingOptIn,
    })
  }

  if (isDeepSeekV4FlashPublicModelId(args.modelId)) {
    return estimateTokenUsd({
      promptTokens,
      completionTokens,
      inputRate: getDeepSeekV4FlashInputUsdPerMtok(trainingOptIn),
      outputRate: getDeepSeekV4FlashOutputUsdPerMtok(trainingOptIn),
      trainingOptIn,
    })
  }

  if (isDeepSeekV41FlashPublicModelId(args.modelId)) {
    return estimateTokenUsd({
      promptTokens,
      completionTokens,
      inputRate: getDeepSeekV41FlashInputUsdPerMtok(trainingOptIn),
      outputRate: getDeepSeekV41FlashOutputUsdPerMtok(trainingOptIn),
      trainingOptIn,
    })
  }

  if (isQwen37FlashPublicModelId(args.modelId)) {
    return estimateTokenUsd({
      promptTokens,
      completionTokens,
      inputRate: getQwen37FlashInputUsdPerMtok(trainingOptIn),
      outputRate: getQwen37FlashOutputUsdPerMtok(trainingOptIn),
      trainingOptIn,
    })
  }

  if (isLing30FlashPublicModelId(args.modelId)) {
    return estimateTokenUsd({
      promptTokens,
      completionTokens,
      inputRate: getLing30FlashInputUsdPerMtok(trainingOptIn),
      outputRate: getLing30FlashOutputUsdPerMtok(trainingOptIn),
      trainingOptIn,
    })
  }

  if (isMinimaxM3PublicModelId(args.modelId)) {
    return estimateTokenUsd({
      promptTokens,
      completionTokens,
      inputRate: getMinimaxM3InputUsdPerMtok(trainingOptIn),
      outputRate: getMinimaxM3OutputUsdPerMtok(trainingOptIn),
      trainingOptIn,
    })
  }

  if (isKatCoderProPublicModelId(args.modelId)) {
    return estimateTokenUsd({
      promptTokens,
      completionTokens,
      inputRate: getKatCoderProInputUsdPerMtok(trainingOptIn),
      outputRate: getKatCoderProOutputUsdPerMtok(trainingOptIn),
      trainingOptIn,
    })
  }

  if (isKimiK26PublicModelId(args.modelId)) {
    return estimateTokenUsd({
      promptTokens,
      completionTokens,
      inputRate: getKimiK26InputUsdPerMtok(trainingOptIn),
      outputRate: getKimiK26OutputUsdPerMtok(trainingOptIn),
      trainingOptIn,
    })
  }

  if (isKimiK27CodePublicModelId(args.modelId)) {
    return estimateTokenUsd({
      promptTokens,
      completionTokens,
      inputRate: getKimiK27CodeInputUsdPerMtok(trainingOptIn),
      outputRate: getKimiK27CodeOutputUsdPerMtok(trainingOptIn),
      trainingOptIn,
    })
  }

  if (isGlm51PublicModelId(args.modelId)) {
    return estimateTokenUsd({
      promptTokens,
      completionTokens,
      inputRate: getGlm51InputUsdPerMtok(trainingOptIn),
      outputRate: getGlm51OutputUsdPerMtok(trainingOptIn),
      trainingOptIn,
    })
  }

  if (isTrinityLargeThinkingPublicModelId(args.modelId)) {
    return estimateTokenUsd({
      promptTokens,
      completionTokens,
      inputRate: getTrinityLargeThinkingInputUsdPerMtok(trainingOptIn),
      outputRate: getTrinityLargeThinkingOutputUsdPerMtok(trainingOptIn),
      trainingOptIn,
    })
  }

  const additional = findAdditionalListedRateCard(args.modelId)
  if (additional) {
    const optIn = trainingOptIn && (!('eligibleForTrainingOptIn' in additional) || additional.eligibleForTrainingOptIn !== false)
    return estimateTokenUsd({
      promptTokens,
      completionTokens,
      inputRate: additional.getInput(optIn),
      outputRate: additional.getOutput(optIn),
      trainingOptIn: optIn,
    })
  }

  // /pricing catalog passthrough (not Critique-resold): bill from OpenRouter cost when present.
  if (typeof args.nativeCostUsd === 'number' && Number.isFinite(args.nativeCostUsd) && args.nativeCostUsd > 0) {
    return {
      inputUsd: 0,
      outputUsd: 0,
      totalUsd: args.nativeCostUsd,
      introPromoActive: false,
      trainingOptIn: false,
    }
  }

  // OpenRouter may omit native cost for a catalog passthrough model. Do not
  // let a successful, token-bearing request become free in that case. Charge
  // one conservative Critique credit until a provider rate is available.
  const tokens = promptTokens + completionTokens
  if (tokens > 0 && getRuntimeModelById(args.modelId)) {
    return {
      inputUsd: 0,
      outputUsd: INFERENCE_CREDIT_USD_VALUE,
      totalUsd: INFERENCE_CREDIT_USD_VALUE,
      introPromoActive: false,
      trainingOptIn: false,
    }
  }

  return { inputUsd: 0, outputUsd: 0, totalUsd: 0, introPromoActive: false, trainingOptIn: false }
}

export function estimateInferenceCredits(args: {
  modelId: string
  promptTokens: number
  completionTokens: number
  reasoningTokens?: number
  pricing?: InferencePricingContext
  nativeCostUsd?: number
}) {
  if (isNemotronPublicModelId(args.modelId)) {
    return estimateNemotronCredits({
      promptTokens: args.promptTokens,
      completionTokens: args.completionTokens,
      reasoningTokens: args.reasoningTokens,
      at: args.pricing?.at,
      trainingOptIn: isTrainingOptInEnabled(args.pricing),
    })
  }

  const usd = estimateInferenceUsageUsd(args)
  if (usd.totalUsd > 0) return estimateGenericCredits(usd.totalUsd)

  // Keep this fallback for callers that supply a non-standard reasoning-token
  // field. The normal path above now returns the same nominal one-credit USD
  // amount so prepaid balance and usage events cannot diverge.
  const tokens = Math.max(0, args.promptTokens) + Math.max(0, args.completionTokens) + Math.max(0, args.reasoningTokens ?? 0)
  if (tokens > 0 && getRuntimeModelById(args.modelId)) return 1
  return 0
}

export function getInferenceModelRateCard(modelId: string, pricing?: InferencePricingContext) {
  const trainingOptIn = isTrainingOptInEnabled(pricing)

  const frontierRateCard = getFrontierRateCard(normalizeRuntimeModelId(modelId))
  if (frontierRateCard) {
    return {
      inputUsdPerMtok: frontierRateCard.inputUsdPerMtok,
      outputUsdPerMtok: frontierRateCard.outputUsdPerMtok,
      marketInputUsdPerMtok: frontierRateCard.inputUsdPerMtok,
      marketOutputUsdPerMtok: frontierRateCard.outputUsdPerMtok,
      trainingOptIn: false,
      trainingDiscountLabel: null,
    }
  }

  if (isDeepSeekV4FlashPublicModelId(modelId)) {
    return {
      inputUsdPerMtok: getDeepSeekV4FlashInputUsdPerMtok(trainingOptIn),
      outputUsdPerMtok: getDeepSeekV4FlashOutputUsdPerMtok(trainingOptIn),
      marketInputUsdPerMtok: DEEPSEEK_V4_FLASH_MARKET_INPUT_USD_PER_MTOK,
      marketOutputUsdPerMtok: DEEPSEEK_V4_FLASH_MARKET_OUTPUT_USD_PER_MTOK,
      trainingOptIn,
      trainingDiscountLabel: trainingOptIn ? '75% off (training opt-in)' : null,
    }
  }

  if (isDeepSeekV41FlashPublicModelId(modelId)) {
    return {
      inputUsdPerMtok: getDeepSeekV41FlashInputUsdPerMtok(trainingOptIn),
      outputUsdPerMtok: getDeepSeekV41FlashOutputUsdPerMtok(trainingOptIn),
      marketInputUsdPerMtok: DEEPSEEK_V41_FLASH_MARKET_INPUT_USD_PER_MTOK,
      marketOutputUsdPerMtok: DEEPSEEK_V41_FLASH_MARKET_OUTPUT_USD_PER_MTOK,
      trainingOptIn,
      trainingDiscountLabel: trainingOptIn ? '75% off (training opt-in)' : null,
    }
  }

  if (isQwen37FlashPublicModelId(modelId)) {
    return {
      inputUsdPerMtok: getQwen37FlashInputUsdPerMtok(trainingOptIn),
      outputUsdPerMtok: getQwen37FlashOutputUsdPerMtok(trainingOptIn),
      marketInputUsdPerMtok: QWEN_37_FLASH_MARKET_INPUT_USD_PER_MTOK,
      marketOutputUsdPerMtok: QWEN_37_FLASH_MARKET_OUTPUT_USD_PER_MTOK,
      trainingOptIn,
      trainingDiscountLabel: trainingOptIn ? '75% off (training opt-in)' : null,
    }
  }

  if (isLing30FlashPublicModelId(modelId)) {
    return {
      inputUsdPerMtok: getLing30FlashInputUsdPerMtok(trainingOptIn),
      outputUsdPerMtok: getLing30FlashOutputUsdPerMtok(trainingOptIn),
      marketInputUsdPerMtok: LING_30_FLASH_MARKET_INPUT_USD_PER_MTOK,
      marketOutputUsdPerMtok: LING_30_FLASH_MARKET_OUTPUT_USD_PER_MTOK,
      trainingOptIn,
      trainingDiscountLabel: trainingOptIn ? '75% off (training opt-in)' : null,
    }
  }

  if (isHy3PublicModelId(modelId)) {
    return {
      inputUsdPerMtok: getHy3CritiqueInputUsdPerMtok(trainingOptIn),
      outputUsdPerMtok: getHy3CritiqueOutputUsdPerMtok(trainingOptIn),
      marketInputUsdPerMtok: HY3_MARKET_INPUT_USD_PER_MTOK,
      marketOutputUsdPerMtok: HY3_MARKET_OUTPUT_USD_PER_MTOK,
      trainingOptIn,
      trainingDiscountLabel: trainingOptIn ? '75% off (training opt-in)' : '10% below market',
    }
  }

  if (isNemotronPublicModelId(modelId)) {
    return {
      inputUsdPerMtok: getNemotronCritiqueInputUsdPerMtok(trainingOptIn),
      outputUsdPerMtok: getNemotronCritiqueOutputUsdPerMtok(trainingOptIn),
      marketInputUsdPerMtok: NEMOTRON_MARKET_INPUT_USD_PER_MTOK,
      marketOutputUsdPerMtok: NEMOTRON_MARKET_OUTPUT_USD_PER_MTOK,
      trainingOptIn,
      trainingDiscountLabel: trainingOptIn ? '75% off (training opt-in)' : null,
    }
  }

  if (isMinimaxM3PublicModelId(modelId)) {
    return {
      inputUsdPerMtok: getMinimaxM3InputUsdPerMtok(trainingOptIn),
      outputUsdPerMtok: getMinimaxM3OutputUsdPerMtok(trainingOptIn),
      marketInputUsdPerMtok: MINIMAX_M3_MARKET_INPUT_USD_PER_MTOK,
      marketOutputUsdPerMtok: MINIMAX_M3_MARKET_OUTPUT_USD_PER_MTOK,
      trainingOptIn,
      trainingDiscountLabel: trainingOptIn ? '75% off (training opt-in)' : null,
    }
  }

  if (isKatCoderProPublicModelId(modelId)) {
    return {
      inputUsdPerMtok: getKatCoderProInputUsdPerMtok(trainingOptIn),
      outputUsdPerMtok: getKatCoderProOutputUsdPerMtok(trainingOptIn),
      marketInputUsdPerMtok: KAT_CODER_PRO_MARKET_INPUT_USD_PER_MTOK,
      marketOutputUsdPerMtok: KAT_CODER_PRO_MARKET_OUTPUT_USD_PER_MTOK,
      trainingOptIn,
      trainingDiscountLabel: trainingOptIn ? '75% off (training opt-in)' : null,
    }
  }

  if (isKimiK26PublicModelId(modelId)) {
    return {
      inputUsdPerMtok: getKimiK26InputUsdPerMtok(trainingOptIn),
      outputUsdPerMtok: getKimiK26OutputUsdPerMtok(trainingOptIn),
      marketInputUsdPerMtok: KIMI_K26_MARKET_INPUT_USD_PER_MTOK,
      marketOutputUsdPerMtok: KIMI_K26_MARKET_OUTPUT_USD_PER_MTOK,
      trainingOptIn,
      trainingDiscountLabel: trainingOptIn ? '75% off (training opt-in)' : null,
    }
  }

  if (isKimiK27CodePublicModelId(modelId)) {
    return {
      inputUsdPerMtok: getKimiK27CodeInputUsdPerMtok(trainingOptIn),
      outputUsdPerMtok: getKimiK27CodeOutputUsdPerMtok(trainingOptIn),
      marketInputUsdPerMtok: KIMI_K27_CODE_MARKET_INPUT_USD_PER_MTOK,
      marketOutputUsdPerMtok: KIMI_K27_CODE_MARKET_OUTPUT_USD_PER_MTOK,
      trainingOptIn,
      trainingDiscountLabel: trainingOptIn ? '75% off (training opt-in)' : null,
    }
  }

  if (isGlm51PublicModelId(modelId)) {
    return {
      inputUsdPerMtok: getGlm51InputUsdPerMtok(trainingOptIn),
      outputUsdPerMtok: getGlm51OutputUsdPerMtok(trainingOptIn),
      marketInputUsdPerMtok: GLM_51_MARKET_INPUT_USD_PER_MTOK,
      marketOutputUsdPerMtok: GLM_51_MARKET_OUTPUT_USD_PER_MTOK,
      trainingOptIn,
      trainingDiscountLabel: trainingOptIn ? '75% off (training opt-in)' : null,
    }
  }

  if (isTrinityLargeThinkingPublicModelId(modelId)) {
    return {
      inputUsdPerMtok: getTrinityLargeThinkingInputUsdPerMtok(trainingOptIn),
      outputUsdPerMtok: getTrinityLargeThinkingOutputUsdPerMtok(trainingOptIn),
      marketInputUsdPerMtok: TRINITY_LARGE_THINKING_MARKET_INPUT_USD_PER_MTOK,
      marketOutputUsdPerMtok: TRINITY_LARGE_THINKING_MARKET_OUTPUT_USD_PER_MTOK,
      trainingOptIn,
      trainingDiscountLabel: trainingOptIn ? '75% off (training opt-in)' : null,
    }
  }

  const additional = findAdditionalListedRateCard(modelId)
  if (additional) {
    const optIn = trainingOptIn && (!('eligibleForTrainingOptIn' in additional) || additional.eligibleForTrainingOptIn !== false)
    return {
      inputUsdPerMtok: additional.getInput(optIn),
      outputUsdPerMtok: additional.getOutput(optIn),
      marketInputUsdPerMtok: additional.marketInputUsdPerMtok,
      marketOutputUsdPerMtok: additional.marketOutputUsdPerMtok,
      trainingOptIn: optIn,
      trainingDiscountLabel: optIn ? '75% off (training opt-in)' : null,
    }
  }

  return null
}

export function parseDeepSeekTrainingOptInHeader(request: Request) {
  const raw = request.headers.get('x-critique-deepseek-training-opt-in')?.trim().toLowerCase()
  if (raw === 'true' || raw === '1' || raw === 'yes') return true
  if (raw === 'false' || raw === '0' || raw === 'no') return false
  return null
}

export { DEEPSEEK_V4_FLASH_TRAINING_OPT_IN_MULTIPLIER }
