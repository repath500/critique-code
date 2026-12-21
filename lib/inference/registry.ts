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
  getGrok46InputUsdPerMtok,
  getGrok46OutputUsdPerMtok,
  getGrok46TieredInputUsdPerMtok,
  getGrok46TieredOutputUsdPerMtok,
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
  getFuguUltraTieredInputUsdPerMtok,
  getFuguUltraTieredOutputUsdPerMtok,
  isFuguUltraPublicModelId,
  FUGU_ULTRA_DISPLAY_NAME,
  FUGU_ULTRA_MARKET_INPUT_USD_PER_MTOK,
  FUGU_ULTRA_MARKET_OUTPUT_USD_PER_MTOK,
  FUGU_ULTRA_PUBLIC_MODEL_ID,
  FUGU_ULTRA_UPSTREAM_OPENROUTER_MODEL_ID,
} from './fugu-ultra.ts'
import {
  getStep5InputUsdPerMtok,
  getStep5OutputUsdPerMtok,
  isStep5PublicModelId,
  STEP_5_DISPLAY_NAME,
  STEP_5_MARKET_INPUT_USD_PER_MTOK,
  STEP_5_MARKET_OUTPUT_USD_PER_MTOK,
  STEP_5_PUBLIC_MODEL_ID,
  STEP_5_UPSTREAM_OPENROUTER_MODEL_ID,
} from './step-5.ts'
import {
  getQwen4MaxInputUsdPerMtok,
  getQwen4MaxOutputUsdPerMtok,
  isQwen4MaxPublicModelId,
  QWEN4_MAX_DISPLAY_NAME,
  QWEN4_MAX_MARKET_INPUT_USD_PER_MTOK,
  QWEN4_MAX_MARKET_OUTPUT_USD_PER_MTOK,
  QWEN4_MAX_PUBLIC_MODEL_ID,
  QWEN4_MAX_UPSTREAM_OPENROUTER_MODEL_ID,
} from './qwen4-max.ts'
import {
  getMimoV26ProInputUsdPerMtok,
  getMimoV26ProOutputUsdPerMtok,
  isMimoV26ProPublicModelId,
  MIMO_V26_PRO_DISPLAY_NAME,
  MIMO_V26_PRO_MARKET_INPUT_USD_PER_MTOK,
  MIMO_V26_PRO_MARKET_OUTPUT_USD_PER_MTOK,
  MIMO_V26_PRO_PUBLIC_MODEL_ID,
  MIMO_V26_PRO_UPSTREAM_OPENROUTER_MODEL_ID,
} from './mimo-v26-pro.ts'
import {
  getMuseEmberInputUsdPerMtok,
  getMuseEmberOutputUsdPerMtok,
  isMuseEmberPublicModelId,
  MUSE_EMBER_DISPLAY_NAME,
  MUSE_EMBER_MARKET_INPUT_USD_PER_MTOK,
  MUSE_EMBER_MARKET_OUTPUT_USD_PER_MTOK,
  MUSE_EMBER_PUBLIC_MODEL_ID,
  MUSE_EMBER_UPSTREAM_OPENROUTER_MODEL_ID,
} from './muse-ember.ts'
import {
  getHy4FlashInputUsdPerMtok,
  getHy4FlashOutputUsdPerMtok,
  isHy4FlashPublicModelId,
  HY4_FLASH_DISPLAY_NAME,
  HY4_FLASH_MARKET_INPUT_USD_PER_MTOK,
  HY4_FLASH_MARKET_OUTPUT_USD_PER_MTOK,
  HY4_FLASH_PUBLIC_MODEL_ID,
  HY4_FLASH_UPSTREAM_OPENROUTER_MODEL_ID,
} from './hy4-flash.ts'
import {
  getMistral5FlashInputUsdPerMtok,
  getMistral5FlashOutputUsdPerMtok,
  isMistral5FlashPublicModelId,
  MISTRAL_5_FLASH_DISPLAY_NAME,
  MISTRAL_5_FLASH_MARKET_INPUT_USD_PER_MTOK,
  MISTRAL_5_FLASH_MARKET_OUTPUT_USD_PER_MTOK,
  MISTRAL_5_FLASH_PUBLIC_MODEL_ID,
  MISTRAL_5_FLASH_UPSTREAM_OPENROUTER_MODEL_ID,
} from './mistral-5-flash.ts'
import {
  getMistral5NanoInputUsdPerMtok,
  getMistral5NanoOutputUsdPerMtok,
  isMistral5NanoPublicModelId,
  MISTRAL_5_NANO_DISPLAY_NAME,
  MISTRAL_5_NANO_MARKET_INPUT_USD_PER_MTOK,
  MISTRAL_5_NANO_MARKET_OUTPUT_USD_PER_MTOK,
  MISTRAL_5_NANO_PUBLIC_MODEL_ID,
  MISTRAL_5_NANO_UPSTREAM_OPENROUTER_MODEL_ID,
} from './mistral-5-nano.ts'
import {
  getAmazonErgoInputUsdPerMtok,
  getAmazonErgoOutputUsdPerMtok,
  isAmazonErgoPublicModelId,
  AMAZON_ERGO_DISPLAY_NAME,
  AMAZON_ERGO_MARKET_INPUT_USD_PER_MTOK,
  AMAZON_ERGO_MARKET_OUTPUT_USD_PER_MTOK,
  AMAZON_ERGO_PUBLIC_MODEL_ID,
  AMAZON_ERGO_UPSTREAM_OPENROUTER_MODEL_ID,
} from './amazon-ergo.ts'
import {
  getGemini4NeonInputUsdPerMtok,
  getGemini4NeonOutputUsdPerMtok,
  isGemini4NeonPublicModelId,
  GEMINI_4_NEON_DISPLAY_NAME,
  GEMINI_4_NEON_MARKET_INPUT_USD_PER_MTOK,
  GEMINI_4_NEON_MARKET_OUTPUT_USD_PER_MTOK,
  GEMINI_4_NEON_PUBLIC_MODEL_ID,
  GEMINI_4_NEON_UPSTREAM_OPENROUTER_MODEL_ID,
} from './gemini-4-neon.ts'
import {
  getGeminiHeliumInputUsdPerMtok,
  getGeminiHeliumOutputUsdPerMtok,
  isGeminiHeliumPublicModelId,
  GEMINI_HELIUM_DISPLAY_NAME,
  GEMINI_HELIUM_MARKET_INPUT_USD_PER_MTOK,
  GEMINI_HELIUM_MARKET_OUTPUT_USD_PER_MTOK,
  GEMINI_HELIUM_PUBLIC_MODEL_ID,
  GEMINI_HELIUM_UPSTREAM_OPENROUTER_MODEL_ID,
} from './gemini-helium.ts'
import {
  getMuseEmber11InputUsdPerMtok,
  getMuseEmber11OutputUsdPerMtok,
  isMuseEmber11PublicModelId,
  MUSE_EMBER_11_DISPLAY_NAME,
  MUSE_EMBER_11_MARKET_INPUT_USD_PER_MTOK,
  MUSE_EMBER_11_MARKET_OUTPUT_USD_PER_MTOK,
  MUSE_EMBER_11_PUBLIC_MODEL_ID,
  MUSE_EMBER_11_UPSTREAM_OPENROUTER_MODEL_ID,
} from './muse-ember-11.ts'
import {
  getLing32AirInputUsdPerMtok,
  getLing32AirOutputUsdPerMtok,
  isLing32AirPublicModelId,
  LING_32_AIR_DISPLAY_NAME,
  LING_32_AIR_MARKET_INPUT_USD_PER_MTOK,
  LING_32_AIR_MARKET_OUTPUT_USD_PER_MTOK,
  LING_32_AIR_PUBLIC_MODEL_ID,
  LING_32_AIR_UPSTREAM_OPENROUTER_MODEL_ID,
} from './ling-32-air.ts'
import {
  getMimoV26FlashInputUsdPerMtok,
  getMimoV26FlashOutputUsdPerMtok,
  isMimoV26FlashPublicModelId,
  MIMO_V26_FLASH_DISPLAY_NAME,
  MIMO_V26_FLASH_MARKET_INPUT_USD_PER_MTOK,
  MIMO_V26_FLASH_MARKET_OUTPUT_USD_PER_MTOK,
  MIMO_V26_FLASH_PUBLIC_MODEL_ID,
  MIMO_V26_FLASH_UPSTREAM_OPENROUTER_MODEL_ID,
} from './mimo-v26-flash.ts'
import {
  getMuseSparkOpenInputUsdPerMtok,
  getMuseSparkOpenOutputUsdPerMtok,
  isMuseSparkOpenPublicModelId,
  MUSE_SPARK_OPEN_DISPLAY_NAME,
  MUSE_SPARK_OPEN_MARKET_INPUT_USD_PER_MTOK,
  MUSE_SPARK_OPEN_MARKET_OUTPUT_USD_PER_MTOK,
  MUSE_SPARK_OPEN_PUBLIC_MODEL_ID,
  MUSE_SPARK_OPEN_UPSTREAM_OPENROUTER_MODEL_ID,
} from './muse-spark-open.ts'
import {
  getClaudeHaiku55InputUsdPerMtok,
  getClaudeHaiku55OutputUsdPerMtok,
  getClaudeHaiku55TieredInputUsdPerMtok,
  getClaudeHaiku55TieredOutputUsdPerMtok,
  isClaudeHaiku55PublicModelId,
  CLAUDE_HAIKU_55_DISPLAY_NAME,
  CLAUDE_HAIKU_55_MARKET_INPUT_USD_PER_MTOK,
  CLAUDE_HAIKU_55_MARKET_OUTPUT_USD_PER_MTOK,
  CLAUDE_HAIKU_55_PUBLIC_MODEL_ID,
  CLAUDE_HAIKU_55_UPSTREAM_OPENROUTER_MODEL_ID,
} from './claude-haiku-55.ts'
import {
  getGpt61TerraInputUsdPerMtok,
  getGpt61TerraOutputUsdPerMtok,
  getGpt61TerraTieredInputUsdPerMtok,
  getGpt61TerraTieredOutputUsdPerMtok,
  isGpt61TerraPublicModelId,
  GPT_61_TERRA_DISPLAY_NAME,
  GPT_61_TERRA_MARKET_INPUT_USD_PER_MTOK,
  GPT_61_TERRA_MARKET_OUTPUT_USD_PER_MTOK,
  GPT_61_TERRA_PUBLIC_MODEL_ID,
  GPT_61_TERRA_UPSTREAM_OPENROUTER_MODEL_ID,
} from './gpt-61-terra.ts'
import {
  getClaudeSonnet55InputUsdPerMtok,
  getClaudeSonnet55OutputUsdPerMtok,
  isClaudeSonnet55PublicModelId,
  CLAUDE_SONNET_55_DISPLAY_NAME,
  CLAUDE_SONNET_55_MARKET_INPUT_USD_PER_MTOK,
  CLAUDE_SONNET_55_MARKET_OUTPUT_USD_PER_MTOK,
  CLAUDE_SONNET_55_PUBLIC_MODEL_ID,
  CLAUDE_SONNET_55_UPSTREAM_OPENROUTER_MODEL_ID,
} from './claude-sonnet-55.ts'
import {
  getClaudeOpus55InputUsdPerMtok,
  getClaudeOpus55OutputUsdPerMtok,
  isClaudeOpus55PublicModelId,
  CLAUDE_OPUS_55_DISPLAY_NAME,
  CLAUDE_OPUS_55_MARKET_INPUT_USD_PER_MTOK,
  CLAUDE_OPUS_55_MARKET_OUTPUT_USD_PER_MTOK,
  CLAUDE_OPUS_55_PUBLIC_MODEL_ID,
  CLAUDE_OPUS_55_UPSTREAM_OPENROUTER_MODEL_ID,
} from './claude-opus-55.ts'
import {
  getGpt62SolInputUsdPerMtok,
  getGpt62SolOutputUsdPerMtok,
  getGpt62SolTieredInputUsdPerMtok,
  getGpt62SolTieredOutputUsdPerMtok,
  isGpt62SolPublicModelId,
  GPT_62_SOL_DISPLAY_NAME,
  GPT_62_SOL_MARKET_INPUT_USD_PER_MTOK,
  GPT_62_SOL_MARKET_OUTPUT_USD_PER_MTOK,
  GPT_62_SOL_PUBLIC_MODEL_ID,
  GPT_62_SOL_UPSTREAM_OPENROUTER_MODEL_ID,
} from './gpt-62-sol.ts'
import {
  getGpt63AstraInputUsdPerMtok,
  getGpt63AstraOutputUsdPerMtok,
  getGpt63AstraTieredInputUsdPerMtok,
  getGpt63AstraTieredOutputUsdPerMtok,
  isGpt63AstraPublicModelId,
  GPT_63_ASTRA_DISPLAY_NAME,
  GPT_63_ASTRA_MARKET_INPUT_USD_PER_MTOK,
  GPT_63_ASTRA_MARKET_OUTPUT_USD_PER_MTOK,
  GPT_63_ASTRA_PUBLIC_MODEL_ID,
  GPT_63_ASTRA_UPSTREAM_OPENROUTER_MODEL_ID,
} from './gpt-63-astra.ts'
import {
  getGlm53FlashXInputUsdPerMtok,
  getGlm53FlashXOutputUsdPerMtok,
  isGlm53FlashXPublicModelId,
  GLM_53_FLASHX_DISPLAY_NAME,
  GLM_53_FLASHX_MARKET_INPUT_USD_PER_MTOK,
  GLM_53_FLASHX_MARKET_OUTPUT_USD_PER_MTOK,
  GLM_53_FLASHX_PUBLIC_MODEL_ID,
  GLM_53_FLASHX_UPSTREAM_OPENROUTER_MODEL_ID,
} from './glm-53-flashx.ts'
import {
  getMinimaxM31FlashInputUsdPerMtok,
  getMinimaxM31FlashOutputUsdPerMtok,
  isMinimaxM31FlashPublicModelId,
  MINIMAX_M31_FLASH_DISPLAY_NAME,
  MINIMAX_M31_FLASH_MARKET_INPUT_USD_PER_MTOK,
  MINIMAX_M31_FLASH_MARKET_OUTPUT_USD_PER_MTOK,
  MINIMAX_M31_FLASH_PUBLIC_MODEL_ID,
  MINIMAX_M31_FLASH_UPSTREAM_OPENROUTER_MODEL_ID,
} from './minimax-m31-flash.ts'
import { INFERENCE_CREDIT_USD_VALUE } from './nemotron.ts'
import { getRuntimeModelById, normalizeRuntimeModelId, RUNTIME_MODELS } from '../models/catalog.ts'
import { getFrontierRateCard } from './frontier-rate-cards.ts'
import { toOpenRouterRequestModelId } from '../models/openrouter-routing.ts'
import { CODING_AUTO_OFFERS, isCodingAutoModelId, resolveCodingAutoPublicId } from './coding-router.ts'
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
  GLM_51_DISPLAY_NAME,
  GLM_51_MARKET_INPUT_USD_PER_MTOK,
  GLM_51_MARKET_OUTPUT_USD_PER_MTOK,
  GLM_51_PUBLIC_MODEL_ID,
  GLM_51_UPSTREAM_OPENROUTER_MODEL_ID,
  getGlm51InputUsdPerMtok,
  getGlm51OutputUsdPerMtok,
  isGlm51PublicModelId,
} from './glm-51.ts'
import {
  HY3_DISPLAY_NAME,
  HY3_MARKET_INPUT_USD_PER_MTOK,
  HY3_MARKET_OUTPUT_USD_PER_MTOK,
  HY3_PUBLIC_MODEL_ID,
  HY3_UPSTREAM_OPENROUTER_MODEL_ID,
  getHy3CritiqueInputUsdPerMtok,
  getHy3CritiqueOutputUsdPerMtok,
  isHy3PublicModelId,
} from './hy3.ts'
import {
  KIMI_K27_CODE_DISPLAY_NAME,
  KIMI_K27_CODE_MARKET_INPUT_USD_PER_MTOK,
  KIMI_K27_CODE_MARKET_OUTPUT_USD_PER_MTOK,
  KIMI_K27_CODE_PUBLIC_MODEL_ID,
  KIMI_K27_CODE_UPSTREAM_OPENROUTER_MODEL_ID,
  getKimiK27CodeInputUsdPerMtok,
  getKimiK27CodeOutputUsdPerMtok,
  isKimiK27CodePublicModelId,
} from './kimi-k27-code.ts'
import {
  LING_30_FLASH_DISPLAY_NAME,
  LING_30_FLASH_MARKET_INPUT_USD_PER_MTOK,
  LING_30_FLASH_MARKET_OUTPUT_USD_PER_MTOK,
  LING_30_FLASH_PUBLIC_MODEL_ID,
  LING_30_FLASH_UPSTREAM_OPENROUTER_MODEL_ID,
  getLing30FlashInputUsdPerMtok,
  getLing30FlashOutputUsdPerMtok,
  isLing30FlashPublicModelId,
} from './ling-30-flash.ts'
import {
  MINIMAX_M3_DISPLAY_NAME,
  MINIMAX_M3_MARKET_INPUT_USD_PER_MTOK,
  MINIMAX_M3_MARKET_OUTPUT_USD_PER_MTOK,
  MINIMAX_M3_PUBLIC_MODEL_ID,
  MINIMAX_M3_UPSTREAM_OPENROUTER_MODEL_ID,
  getMinimaxM3InputUsdPerMtok,
  getMinimaxM3OutputUsdPerMtok,
  isMinimaxM3PublicModelId,
} from './minimax-m3.ts'
import {
  NEMOTRON_DISPLAY_NAME,
  NEMOTRON_MARKET_INPUT_USD_PER_MTOK,
  NEMOTRON_MARKET_OUTPUT_USD_PER_MTOK,
  NEMOTRON_PUBLIC_MODEL_ID,
  NEMOTRON_UPSTREAM_OPENROUTER_MODEL_ID,
  estimateNemotronCredits,
  estimateNemotronUsageUsd,
  getNemotronCritiqueInputUsdPerMtok,
  getNemotronCritiqueOutputUsdPerMtok,
  isNemotronPublicModelId,
} from './nemotron.ts'
import {
  SEED_20_CODE_DISPLAY_NAME,
  SEED_20_CODE_MARKET_INPUT_USD_PER_MTOK,
  SEED_20_CODE_MARKET_OUTPUT_USD_PER_MTOK,
  SEED_20_CODE_PUBLIC_MODEL_ID,
  SEED_20_CODE_UPSTREAM_OPENROUTER_MODEL_ID,
  getSeed20CodeInputUsdPerMtok,
  getSeed20CodeOutputUsdPerMtok,
  isSeed20CodePublicModelId,
} from './seed-20-code.ts'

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
    publicId: CLAUDE_HAIKU_55_PUBLIC_MODEL_ID,
    upstreamModelId: CLAUDE_HAIKU_55_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: CLAUDE_HAIKU_55_DISPLAY_NAME,
    supportsTrainingOptIn: false,
  },
  {
    publicId: GPT_61_TERRA_PUBLIC_MODEL_ID,
    upstreamModelId: GPT_61_TERRA_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: GPT_61_TERRA_DISPLAY_NAME,
    supportsTrainingOptIn: false,
  },
  {
    publicId: CLAUDE_SONNET_55_PUBLIC_MODEL_ID,
    upstreamModelId: CLAUDE_SONNET_55_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: CLAUDE_SONNET_55_DISPLAY_NAME,
    supportsTrainingOptIn: false,
  },
  {
    publicId: CLAUDE_OPUS_55_PUBLIC_MODEL_ID,
    upstreamModelId: CLAUDE_OPUS_55_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: CLAUDE_OPUS_55_DISPLAY_NAME,
    supportsTrainingOptIn: false,
  },
  {
    publicId: GPT_62_SOL_PUBLIC_MODEL_ID,
    upstreamModelId: GPT_62_SOL_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: GPT_62_SOL_DISPLAY_NAME,
    supportsTrainingOptIn: false,
  },
  {
    publicId: GPT_63_ASTRA_PUBLIC_MODEL_ID,
    upstreamModelId: GPT_63_ASTRA_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: GPT_63_ASTRA_DISPLAY_NAME,
    supportsTrainingOptIn: false,
  },
  {
    publicId: GLM_53_FLASHX_PUBLIC_MODEL_ID,
    upstreamModelId: GLM_53_FLASHX_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: GLM_53_FLASHX_DISPLAY_NAME,
    supportsTrainingOptIn: true,
  },
  {
    publicId: MINIMAX_M31_FLASH_PUBLIC_MODEL_ID,
    upstreamModelId: MINIMAX_M31_FLASH_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: MINIMAX_M31_FLASH_DISPLAY_NAME,
    supportsTrainingOptIn: true,
  },
  {
    publicId: QWEN4_MAX_PUBLIC_MODEL_ID,
    upstreamModelId: QWEN4_MAX_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: QWEN4_MAX_DISPLAY_NAME,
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
    publicId: HY4_FLASH_PUBLIC_MODEL_ID,
    upstreamModelId: HY4_FLASH_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: HY4_FLASH_DISPLAY_NAME,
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
    publicId: MIMO_V26_PRO_PUBLIC_MODEL_ID,
    upstreamModelId: MIMO_V26_PRO_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: MIMO_V26_PRO_DISPLAY_NAME,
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
    publicId: STEP_5_PUBLIC_MODEL_ID,
    upstreamModelId: STEP_5_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: STEP_5_DISPLAY_NAME,
    supportsTrainingOptIn: true,
  },
  {
    publicId: SEED_20_CODE_PUBLIC_MODEL_ID,
    upstreamModelId: SEED_20_CODE_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: SEED_20_CODE_DISPLAY_NAME,
    supportsTrainingOptIn: true,
  },
  {
    publicId: QWEN_38_27B_PUBLIC_MODEL_ID,
    upstreamModelId: QWEN_38_27B_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: QWEN_38_27B_DISPLAY_NAME,
    supportsTrainingOptIn: true,
  },
  {
    publicId: MUSE_EMBER_PUBLIC_MODEL_ID,
    upstreamModelId: MUSE_EMBER_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: MUSE_EMBER_DISPLAY_NAME,
    supportsTrainingOptIn: true,
  },
  {
    publicId: MUSE_EMBER_11_PUBLIC_MODEL_ID,
    upstreamModelId: MUSE_EMBER_11_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: MUSE_EMBER_11_DISPLAY_NAME,
    supportsTrainingOptIn: false,
  },
  {
    publicId: AMAZON_ERGO_PUBLIC_MODEL_ID,
    upstreamModelId: AMAZON_ERGO_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: AMAZON_ERGO_DISPLAY_NAME,
    supportsTrainingOptIn: true,
  },
  {
    publicId: LING_32_AIR_PUBLIC_MODEL_ID,
    upstreamModelId: LING_32_AIR_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: LING_32_AIR_DISPLAY_NAME,
    supportsTrainingOptIn: true,
  },
  {
    publicId: MIMO_V26_FLASH_PUBLIC_MODEL_ID,
    upstreamModelId: MIMO_V26_FLASH_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: MIMO_V26_FLASH_DISPLAY_NAME,
    supportsTrainingOptIn: true,
  },
  {
    publicId: MUSE_SPARK_OPEN_PUBLIC_MODEL_ID,
    upstreamModelId: MUSE_SPARK_OPEN_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: MUSE_SPARK_OPEN_DISPLAY_NAME,
    supportsTrainingOptIn: true,
  },
  {
    publicId: GEMINI_4_NEON_PUBLIC_MODEL_ID,
    upstreamModelId: GEMINI_4_NEON_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: GEMINI_4_NEON_DISPLAY_NAME,
    supportsTrainingOptIn: false,
  },
  {
    publicId: GEMINI_HELIUM_PUBLIC_MODEL_ID,
    upstreamModelId: GEMINI_HELIUM_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: GEMINI_HELIUM_DISPLAY_NAME,
    supportsTrainingOptIn: false,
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
  {
    publicId: MISTRAL_5_NANO_PUBLIC_MODEL_ID,
    upstreamModelId: MISTRAL_5_NANO_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: MISTRAL_5_NANO_DISPLAY_NAME,
    supportsTrainingOptIn: false,
  },
  {
    publicId: MISTRAL_5_FLASH_PUBLIC_MODEL_ID,
    upstreamModelId: MISTRAL_5_FLASH_UPSTREAM_OPENROUTER_MODEL_ID,
    displayName: MISTRAL_5_FLASH_DISPLAY_NAME,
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
    match: isQwen3827bPublicModelId,
    publicId: QWEN_38_27B_PUBLIC_MODEL_ID,
    getInput: getQwen3827bInputUsdPerMtok,
    getOutput: getQwen3827bOutputUsdPerMtok,
    marketInputUsdPerMtok: QWEN_38_27B_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: QWEN_38_27B_MARKET_OUTPUT_USD_PER_MTOK,
  },
  {
    match: isStep5PublicModelId,
    publicId: STEP_5_PUBLIC_MODEL_ID,
    getInput: getStep5InputUsdPerMtok,
    getOutput: getStep5OutputUsdPerMtok,
    marketInputUsdPerMtok: STEP_5_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: STEP_5_MARKET_OUTPUT_USD_PER_MTOK,
  },
  {
    match: isQwen4MaxPublicModelId,
    publicId: QWEN4_MAX_PUBLIC_MODEL_ID,
    getInput: getQwen4MaxInputUsdPerMtok,
    getOutput: getQwen4MaxOutputUsdPerMtok,
    marketInputUsdPerMtok: QWEN4_MAX_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: QWEN4_MAX_MARKET_OUTPUT_USD_PER_MTOK,
  },
  {
    match: isMimoV26ProPublicModelId,
    publicId: MIMO_V26_PRO_PUBLIC_MODEL_ID,
    getInput: getMimoV26ProInputUsdPerMtok,
    getOutput: getMimoV26ProOutputUsdPerMtok,
    marketInputUsdPerMtok: MIMO_V26_PRO_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: MIMO_V26_PRO_MARKET_OUTPUT_USD_PER_MTOK,
  },
  {
    match: isMuseEmberPublicModelId,
    publicId: MUSE_EMBER_PUBLIC_MODEL_ID,
    getInput: getMuseEmberInputUsdPerMtok,
    getOutput: getMuseEmberOutputUsdPerMtok,
    marketInputUsdPerMtok: MUSE_EMBER_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: MUSE_EMBER_MARKET_OUTPUT_USD_PER_MTOK,
  },
  {
    match: isMuseEmber11PublicModelId,
    publicId: MUSE_EMBER_11_PUBLIC_MODEL_ID,
    getInput: getMuseEmber11InputUsdPerMtok,
    getOutput: getMuseEmber11OutputUsdPerMtok,
    marketInputUsdPerMtok: MUSE_EMBER_11_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: MUSE_EMBER_11_MARKET_OUTPUT_USD_PER_MTOK,
    eligibleForTrainingOptIn: false,
  },
  {
    match: isHy4FlashPublicModelId,
    publicId: HY4_FLASH_PUBLIC_MODEL_ID,
    getInput: getHy4FlashInputUsdPerMtok,
    getOutput: getHy4FlashOutputUsdPerMtok,
    marketInputUsdPerMtok: HY4_FLASH_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: HY4_FLASH_MARKET_OUTPUT_USD_PER_MTOK,
  },
  {
    match: isAmazonErgoPublicModelId,
    publicId: AMAZON_ERGO_PUBLIC_MODEL_ID,
    getInput: getAmazonErgoInputUsdPerMtok,
    getOutput: getAmazonErgoOutputUsdPerMtok,
    marketInputUsdPerMtok: AMAZON_ERGO_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: AMAZON_ERGO_MARKET_OUTPUT_USD_PER_MTOK,
  },
  {
    match: isLing32AirPublicModelId,
    publicId: LING_32_AIR_PUBLIC_MODEL_ID,
    getInput: getLing32AirInputUsdPerMtok,
    getOutput: getLing32AirOutputUsdPerMtok,
    marketInputUsdPerMtok: LING_32_AIR_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: LING_32_AIR_MARKET_OUTPUT_USD_PER_MTOK,
  },
  {
    match: isMimoV26FlashPublicModelId,
    publicId: MIMO_V26_FLASH_PUBLIC_MODEL_ID,
    getInput: getMimoV26FlashInputUsdPerMtok,
    getOutput: getMimoV26FlashOutputUsdPerMtok,
    marketInputUsdPerMtok: MIMO_V26_FLASH_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: MIMO_V26_FLASH_MARKET_OUTPUT_USD_PER_MTOK,
  },
  {
    match: isMuseSparkOpenPublicModelId,
    publicId: MUSE_SPARK_OPEN_PUBLIC_MODEL_ID,
    getInput: getMuseSparkOpenInputUsdPerMtok,
    getOutput: getMuseSparkOpenOutputUsdPerMtok,
    marketInputUsdPerMtok: MUSE_SPARK_OPEN_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: MUSE_SPARK_OPEN_MARKET_OUTPUT_USD_PER_MTOK,
  },
  {
    match: isClaudeHaiku55PublicModelId,
    publicId: CLAUDE_HAIKU_55_PUBLIC_MODEL_ID,
    getInput: getClaudeHaiku55InputUsdPerMtok,
    getOutput: getClaudeHaiku55OutputUsdPerMtok,
    marketInputUsdPerMtok: CLAUDE_HAIKU_55_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: CLAUDE_HAIKU_55_MARKET_OUTPUT_USD_PER_MTOK,
    eligibleForTrainingOptIn: false,
  },
  {
    match: isGpt61TerraPublicModelId,
    publicId: GPT_61_TERRA_PUBLIC_MODEL_ID,
    getInput: getGpt61TerraInputUsdPerMtok,
    getOutput: getGpt61TerraOutputUsdPerMtok,
    marketInputUsdPerMtok: GPT_61_TERRA_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: GPT_61_TERRA_MARKET_OUTPUT_USD_PER_MTOK,
    eligibleForTrainingOptIn: false,
  },
  {
    match: isClaudeSonnet55PublicModelId,
    publicId: CLAUDE_SONNET_55_PUBLIC_MODEL_ID,
    getInput: getClaudeSonnet55InputUsdPerMtok,
    getOutput: getClaudeSonnet55OutputUsdPerMtok,
    marketInputUsdPerMtok: CLAUDE_SONNET_55_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: CLAUDE_SONNET_55_MARKET_OUTPUT_USD_PER_MTOK,
    eligibleForTrainingOptIn: false,
  },
  {
    match: isClaudeOpus55PublicModelId,
    publicId: CLAUDE_OPUS_55_PUBLIC_MODEL_ID,
    getInput: getClaudeOpus55InputUsdPerMtok,
    getOutput: getClaudeOpus55OutputUsdPerMtok,
    marketInputUsdPerMtok: CLAUDE_OPUS_55_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: CLAUDE_OPUS_55_MARKET_OUTPUT_USD_PER_MTOK,
    eligibleForTrainingOptIn: false,
  },
  {
    match: isGpt62SolPublicModelId,
    publicId: GPT_62_SOL_PUBLIC_MODEL_ID,
    getInput: getGpt62SolInputUsdPerMtok,
    getOutput: getGpt62SolOutputUsdPerMtok,
    marketInputUsdPerMtok: GPT_62_SOL_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: GPT_62_SOL_MARKET_OUTPUT_USD_PER_MTOK,
    eligibleForTrainingOptIn: false,
  },
  {
    match: isGpt63AstraPublicModelId,
    publicId: GPT_63_ASTRA_PUBLIC_MODEL_ID,
    getInput: getGpt63AstraInputUsdPerMtok,
    getOutput: getGpt63AstraOutputUsdPerMtok,
    marketInputUsdPerMtok: GPT_63_ASTRA_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: GPT_63_ASTRA_MARKET_OUTPUT_USD_PER_MTOK,
    eligibleForTrainingOptIn: false,
  },
  {
    match: isGlm53FlashXPublicModelId,
    publicId: GLM_53_FLASHX_PUBLIC_MODEL_ID,
    getInput: getGlm53FlashXInputUsdPerMtok,
    getOutput: getGlm53FlashXOutputUsdPerMtok,
    marketInputUsdPerMtok: GLM_53_FLASHX_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: GLM_53_FLASHX_MARKET_OUTPUT_USD_PER_MTOK,
  },
  {
    match: isMinimaxM31FlashPublicModelId,
    publicId: MINIMAX_M31_FLASH_PUBLIC_MODEL_ID,
    getInput: getMinimaxM31FlashInputUsdPerMtok,
    getOutput: getMinimaxM31FlashOutputUsdPerMtok,
    marketInputUsdPerMtok: MINIMAX_M31_FLASH_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: MINIMAX_M31_FLASH_MARKET_OUTPUT_USD_PER_MTOK,
  },
  {
    match: isGemini4NeonPublicModelId,
    publicId: GEMINI_4_NEON_PUBLIC_MODEL_ID,
    getInput: getGemini4NeonInputUsdPerMtok,
    getOutput: getGemini4NeonOutputUsdPerMtok,
    marketInputUsdPerMtok: GEMINI_4_NEON_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: GEMINI_4_NEON_MARKET_OUTPUT_USD_PER_MTOK,
    eligibleForTrainingOptIn: false,
  },
  {
    match: isGeminiHeliumPublicModelId,
    publicId: GEMINI_HELIUM_PUBLIC_MODEL_ID,
    getInput: getGeminiHeliumInputUsdPerMtok,
    getOutput: getGeminiHeliumOutputUsdPerMtok,
    marketInputUsdPerMtok: GEMINI_HELIUM_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: GEMINI_HELIUM_MARKET_OUTPUT_USD_PER_MTOK,
    eligibleForTrainingOptIn: false,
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
  {
    match: isMistral5NanoPublicModelId,
    publicId: MISTRAL_5_NANO_PUBLIC_MODEL_ID,
    getInput: getMistral5NanoInputUsdPerMtok,
    getOutput: getMistral5NanoOutputUsdPerMtok,
    marketInputUsdPerMtok: MISTRAL_5_NANO_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: MISTRAL_5_NANO_MARKET_OUTPUT_USD_PER_MTOK,
    eligibleForTrainingOptIn: false,
  },
  {
    match: isMistral5FlashPublicModelId,
    publicId: MISTRAL_5_FLASH_PUBLIC_MODEL_ID,
    getInput: getMistral5FlashInputUsdPerMtok,
    getOutput: getMistral5FlashOutputUsdPerMtok,
    marketInputUsdPerMtok: MISTRAL_5_FLASH_MARKET_INPUT_USD_PER_MTOK,
    marketOutputUsdPerMtok: MISTRAL_5_FLASH_MARKET_OUTPUT_USD_PER_MTOK,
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
  if (isKimiK27CodePublicModelId(normalized)) {
    return INFERENCE_MODELS.find((m) => m.publicId === KIMI_K27_CODE_PUBLIC_MODEL_ID) ?? null
  }
  if (isGlm51PublicModelId(normalized)) {
    return INFERENCE_MODELS.find((m) => m.publicId === GLM_51_PUBLIC_MODEL_ID) ?? null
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
      inputRate: getDeepSeekV41FlashInputUsdPerMtok(trainingOptIn, at),
      outputRate: getDeepSeekV41FlashOutputUsdPerMtok(trainingOptIn, at),
      trainingOptIn,
    })
  }

  if (isClaudeHaiku55PublicModelId(args.modelId)) {
    return estimateTokenUsd({
      promptTokens,
      completionTokens,
      inputRate: getClaudeHaiku55TieredInputUsdPerMtok(promptTokens),
      outputRate: getClaudeHaiku55TieredOutputUsdPerMtok(promptTokens),
      trainingOptIn: false,
    })
  }

  if (isGpt61TerraPublicModelId(args.modelId)) {
    return estimateTokenUsd({
      promptTokens,
      completionTokens,
      inputRate: getGpt61TerraTieredInputUsdPerMtok(promptTokens),
      outputRate: getGpt61TerraTieredOutputUsdPerMtok(promptTokens),
      trainingOptIn: false,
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

  if (isGpt62SolPublicModelId(args.modelId)) {
    return estimateTokenUsd({
      promptTokens,
      completionTokens,
      inputRate: getGpt62SolTieredInputUsdPerMtok(promptTokens),
      outputRate: getGpt62SolTieredOutputUsdPerMtok(promptTokens),
      trainingOptIn: false,
    })
  }

  if (isGpt63AstraPublicModelId(args.modelId)) {
    return estimateTokenUsd({
      promptTokens,
      completionTokens,
      inputRate: getGpt63AstraTieredInputUsdPerMtok(promptTokens),
      outputRate: getGpt63AstraTieredOutputUsdPerMtok(promptTokens),
      trainingOptIn: false,
    })
  }

  if (isMinimaxM31FlashPublicModelId(args.modelId)) {
    return estimateTokenUsd({
      promptTokens,
      completionTokens,
      inputRate: getMinimaxM31FlashInputUsdPerMtok(trainingOptIn, at),
      outputRate: getMinimaxM31FlashOutputUsdPerMtok(trainingOptIn, at),
      trainingOptIn,
    })
  }

  if (isGrok46PublicModelId(args.modelId)) {
    return estimateTokenUsd({
      promptTokens,
      completionTokens,
      inputRate: getGrok46TieredInputUsdPerMtok(promptTokens),
      outputRate: getGrok46TieredOutputUsdPerMtok(promptTokens),
      trainingOptIn: false,
    })
  }

  if (isFuguUltraPublicModelId(args.modelId)) {
    return estimateTokenUsd({
      promptTokens,
      completionTokens,
      inputRate: getFuguUltraTieredInputUsdPerMtok(promptTokens),
      outputRate: getFuguUltraTieredOutputUsdPerMtok(promptTokens),
      trainingOptIn: false,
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

  if (isMinimaxM31FlashPublicModelId(modelId)) {
    const at = pricing?.at ?? new Date()
    return {
      inputUsdPerMtok: getMinimaxM31FlashInputUsdPerMtok(trainingOptIn, at),
      outputUsdPerMtok: getMinimaxM31FlashOutputUsdPerMtok(trainingOptIn, at),
      marketInputUsdPerMtok: MINIMAX_M31_FLASH_MARKET_INPUT_USD_PER_MTOK,
      marketOutputUsdPerMtok: MINIMAX_M31_FLASH_MARKET_OUTPUT_USD_PER_MTOK,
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
