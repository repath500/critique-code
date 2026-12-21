/** Current commercial terms. USD throughout; null means not yet offered for sale. */
export const PRICING_UPDATED_AT = '2026-12-16'

export const CLI_PRICING = {
  billingPlanId: 'critique_cli_cloud_stage_pack',
  featureId: 'critique_cli_cloud_stages',
  localUsd: 0,
  stageUsd: 0.15,
  stageCents: 15,
  overageStageUsd: 0.2,
  overageStatus: 'planned',
  packs: [
    {
      id: 'starter',
      name: 'Starter',
      priceUsd: 15,
      stages: 100,
      recommended: false,
      description: 'For the changes that need an independent cloud finish.',
      features: ['Independent cloud finish runs', 'Proof artifacts + history'],
    },
    {
      id: 'builder',
      name: 'Builder',
      priceUsd: 75,
      stages: 500,
      recommended: true,
      description: 'For a steady flow of changes across your team.',
      features: ['Shared cloud balance', 'Machine keys + CI use'],
    },
    {
      id: 'team',
      name: 'Team',
      priceUsd: 300,
      stages: 2000,
      recommended: false,
      description: 'For teams making verification part of every delivery.',
      features: [
        'Shared policies + hooks',
        'Cloud CI and agent integrations',
        'Priority support',
      ],
    },
  ],
} as const

export const CODE_PRICING = {
  localUsd: 0,
  cloudSessionUsd: null,
  standardCloudSessionsPerMonth: 10,
  runtimeHref: '/docs/platform/critique-code',
  cloudHref: '/code',
} as const

export const ALL_IN_PRICING = {
  name: 'CritiqueCode All In',
  status: 'live',
  minimumInferenceMultiplier: 2,
  automaticOverage: false,
  cancelAnytime: true,
  topUpStatus: 'to-be-announced',
  announcementHref: '/blog/critiquecode-all-in',
  billingGroup: 'critiquecode_all_in',
  sessionsFeatureId: 'critiquecode_cloud_sessions',
  inferenceFeatureId: 'critiquecode_inference_usd_cents',
  plans: [
    {
      id: 'all-in-10',
      billingPlanId: 'critiquecode_all_in_10',
      name: 'All In $10',
      priceUsdMonthly: 10,
      includedInferenceUsd: 20,
      sessionsPerMonth: 50,
      recommended: false,
      priorityQueue: false,
      badge: null,
      description: 'Your first cloud workspace. No provider account to open.',
      benefits: ['Access to the All In model lineup'],
    },
    {
      id: 'all-in-30',
      billingPlanId: 'critiquecode_all_in_30',
      name: 'All In $30',
      priceUsdMonthly: 30,
      includedInferenceUsd: 60,
      sessionsPerMonth: 100,
      recommended: true,
      priorityQueue: true,
      badge: 'RECOMMENDED',
      description:
        'More room for regular cloud coding. The same one-bill simplicity.',
      benefits: ['Priority queue on cloud machines'],
    },
    {
      id: 'all-in-founders',
      billingPlanId: 'critiquecode_all_in_founders',
      name: 'All In Founders Edition',
      priceUsdMonthly: 150,
      includedInferenceUsd: 400,
      sessionsPerMonth: null,
      recommended: false,
      priorityQueue: true,
      badge: 'FOUNDERS EDITION',
      description:
        'The frontier-model plan for founders and small teams building at full speed.',
      benefits: [
        'Full frontier model shelf',
        'Highest-priority cloud queue',
        'Concierge setup and routing review',
        'Early access to new models and cloud features',
        'Priority support',
      ],
    },
  ],
} as const

export const MODEL_TOP_UP_PRICING = {
  name: 'CritiqueCode model credits',
  billingPlanId: 'critiquecode_model_credit_top_up',
  featureId: 'critiquecode_model_credits',
  usdPerPack: 10,
  creditsPerPack: 500,
  packs: [500, 1500, 3000, 6000],
  automaticTopUp: false,
  dashboardHref: '/dashboard#model-credits',
} as const

/** Premium routes highlighted for Founders Edition, sourced from the runtime model proxy catalog. */
export const ALL_IN_FOUNDERS_MODELS = [
  { id: 'openai/gpt-6.3-astra', name: 'GPT-6.3 Astra', provider: 'OpenAI' },
  { id: 'anthropic/claude-fable-5.2', name: 'Claude Fable 5.2', provider: 'Anthropic' },
  { id: 'openai/gpt-6.2-sol-pro', name: 'GPT-6.2 Sol Pro', provider: 'OpenAI' },
  { id: 'anthropic/claude-opus-5.5', name: 'Claude Opus 5.5', provider: 'Anthropic' },
  { id: 'deepseek/deepseek-v4-pro-0813', name: 'DeepSeek V4 Pro 0813', provider: 'DeepSeek' },
  { id: 'google/gemini-4-carbon', name: 'Gemini 4 Carbon', provider: 'Google' },
  { id: 'sakana/fugu-ultra-v2', name: 'Fugu Ultra v2', provider: 'Sakana' },
] as const

/**
 * Newly included All In routes that drain the inference allowance faster than
 * the recommended default lineup. Shown as a picker warning on /code.
 */
export const ALL_IN_LIMIT_WARNING_MODEL_IDS = [
  'anthropic/claude-sonnet-5.5',
  'openai/gpt-6.1-terra',
  'moonshotai/kimi-k3.1-pro',
  'qwen/qwen4-max',
] as const

export function modelUsesLimitsFaster(modelId: string): boolean {
  const id = modelId.replace(/^openrouter\//, '').trim()
  return (ALL_IN_LIMIT_WARNING_MODEL_IDS as readonly string[]).includes(id)
}

export const ALL_IN_LIMIT_WARNING =
  'This model uses your All In inference allowance faster than the recommended lineup. DeepSeek V4.1 Flash, GLM-5.3 FlashX, and GLM-5.4 stretch the monthly dollars further.'

/** Announced bundle lineup, not a routing allowlist. Capacity is checked by the runtime. */
export const ALL_IN_MODELS = [
  { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash 1214', provider: 'DeepSeek' },
  { id: 'z-ai/glm-5.3-flashx', name: 'GLM-5.3 FlashX', provider: 'Z.AI' },
  { id: 'z-ai/glm-5.4', name: 'GLM-5.4', provider: 'Z.AI' },
  { id: 'meta/muse-spark-1.3', name: 'Muse Spark 1.3', provider: 'Meta', note: 'Contributor edition' },
  { id: 'google/gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', provider: 'Google' },
  { id: 'minimax/minimax-m4', name: 'MiniMax M4', provider: 'MiniMax' },
  { id: 'tencent/hy4-flash', name: 'Tencent Hy4 Flash', provider: 'Tencent' },
  { id: 'mistralai/mistral-5-nano', name: 'Mistral 5 Nano', provider: 'Mistral AI' },
  { id: 'mistralai/mistral-5-flash', name: 'Mistral 5 Flash', provider: 'Mistral AI' },
  { id: 'qwen/qwen3.8-flash', name: 'Qwen 3.8 Flash', provider: 'Alibaba' },
  { id: 'qwen/qwen4-max', name: 'Qwen4 Max', provider: 'Alibaba', usesLimitsFaster: true },
  { id: 'moonshotai/kimi-k2.7-code', name: 'Kimi-K2.7 Code', provider: 'MoonshotAI' },
  { id: 'moonshotai/kimi-k3.1-pro', name: 'Kimi K3.1 Pro', provider: 'MoonshotAI', usesLimitsFaster: true },
  { id: 'x-ai/grok-4.7', name: 'Grok 4.7', provider: 'xAI' },
  { id: 'openai/gpt-6-luna', name: 'GPT-6 Luna', provider: 'OpenAI', note: 'Pro' },
  { id: 'openai/gpt-6.1-terra', name: 'GPT-6.1 Terra', provider: 'OpenAI', usesLimitsFaster: true },
  { id: 'anthropic/claude-sonnet-5.5', name: 'Claude Sonnet 5.5', provider: 'Anthropic', usesLimitsFaster: true },
  { id: 'meta/muse-ember-1.1:free', name: 'Muse Ember 1.1', provider: 'Meta' },
  { id: 'stepfun/step-5', name: 'Step 5', provider: 'StepFun' },
  { id: 'xiaomi/mimo-v2.6-pro', name: 'MiMo v2.6 Pro', provider: 'Xiaomi' },
  { id: 'bytedance-seed/seed-2-1-turbo', name: 'Seed 2.1 Turbo', provider: 'ByteDance' },
] as const

export const ALL_IN_CAPACITY_MODELS = [
  { id: 'openai/gpt-6.2-sol', name: 'GPT-6.2 Sol' },
] as const

export const INFERENCE_PRICING = {
  topUpFeeRate: 0.025,
  topUpPacksUsd: [10, 25, 50, 100, 250],
  topUpMinUsd: 5,
  topUpMaxUsd: 5000,
  // Preserve existing ledger units independently of historical subscription prices.
  legacyCreditUsd: 19 / 750,
  dashboardHref: '/inference-dashboard',
} as const

export function usd(amount: number) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 2,
  })
    .format(amount)
    .replace(/\.00$/, '')
}

export const INFERENCE_TOPUP_EXAMPLE = {
  amountUsd: 10,
  totalUsd: Math.round(1000 * (1 + INFERENCE_PRICING.topUpFeeRate)) / 100,
} as const

export function allInSessionLabel(sessions: number | null) {
  return sessions === null
    ? 'Unlimited cloud sessions'
    : `${sessions.toLocaleString('en-US')} cloud sessions / month`
}

export const ALL_IN_SUMMARY = ALL_IN_PRICING.plans
  .map(
    (plan) =>
      `${usd(plan.priceUsdMonthly)}/month with ${allInSessionLabel(plan.sessionsPerMonth).toLowerCase()} and ${usd(plan.includedInferenceUsd)} of inference at provider cost`,
  )
  .join('; ')

export const CLI_SUMMARY = `Free locally. ${usd(CLI_PRICING.stageUsd)} per cloud stage; model usage separate. ${CLI_PRICING.packs.map((pack) => `${pack.name} ${usd(pack.priceUsd)} for ${pack.stages.toLocaleString('en-US')} stages`).join(', ')}. No seats.`

export const PRICING_DESCRIPTION = `Compare Critique Review (formerly Critique CLI) for independent review and CritiqueCode for coding. Free locally. All In includes both services from ${usd(ALL_IN_PRICING.plans[0].priceUsdMonthly)}/month with 2x+ inference.`

export const PRICING_FAQS = [
  {
    question: 'What is included in All In?',
    answer: `Both CritiqueCode and Critique Review in one monthly subscription: a cloud machine for each coding session, independent review and verified repair built in (no separate Critique Review stage pack needed), and model inference on Critique’s account. ${ALL_IN_SUMMARY}. Both allowances reset monthly. There is no provider key to manage and no separate model bill within your allowance.`,
  },
  {
    question: 'Can I subscribe today?',
    answer:
      'Yes. Choose All In $10, All In $30, or All In Founders Edition on this page. Checkout is handled securely, and your plan and live balances appear in the Dashboard as soon as payment completes.',
  },
  {
    question: 'What happens when I run out?',
    answer:
      `On All In $10 and $30, whichever allowance you reach first—cloud sessions or inference dollars—ends your bundled usage for that month. Founders Edition has unlimited cloud sessions, so only its inference allowance can run out. All In will not automatically charge beyond your plan. Inference API credits and provider-key users share a ${CODE_PRICING.standardCloudSessionsPerMonth}-session standard hosted allowance. When it is used, /code prompts you to subscribe to All In or wait for the next calendar month.`,
  },
  {
    question: 'Can I cancel anytime?',
    answer:
      'Yes. All In is a monthly subscription you can manage or cancel from the billing portal linked in the Dashboard. Your current allowance remains visible there.',
  },
  {
    question: 'What does “inference at cost” mean?',
    answer:
      'Your included dollar allowance is measured against the provider cost of the model usage, not a count of prompts or an inflated credit value. Different models and tasks consume different amounts. Claude Sonnet 5.5, GPT-6.1 Terra, Kimi K3.1 Pro, and Qwen4 Max use that allowance faster than the recommended lineup (DeepSeek V4.1 Flash, GLM-5.3 FlashX, GLM-5.4). The cloud machine is included separately and does not subtract from that inference allowance.',
  },
  {
    question: 'Is local CritiqueCode still free?',
    answer:
      'Yes. Running the author agent on your own machine has no Critique execution fee and never uses your All In balance. You pay only for any model usage, through your own provider key or Critique inference. Local BYOK use does not require a Critique account.',
  },
  {
    question: 'Can I bring my own key on All In?',
    answer:
      `All In uses Critique’s model account. On /code, you can instead connect an encrypted OpenRouter, LLM Gateway, or OpenAI key so model usage bills your provider account. Provider-key and Inference-credit sessions share ${CODE_PRICING.standardCloudSessionsPerMonth} standard hosted sessions each calendar month with no separate session fee.`,
  },
  {
    question: 'Do I need both Critique Review and CritiqueCode?',
    answer: `No. Use Critique Review (the critique CLI) to check code you or your existing agent wrote. Choose CritiqueCode All In to get both services included: CritiqueCode writes the code and runs independent Critique Review and verified repair in one session, with no separate stage pack needed.`,
  },
  {
    question: 'What happens at the Critique Review stage cap?',
    answer: `The planned policy is an email prompting an upgrade at the cap. Any explicitly enabled continued cloud use would cost ${usd(CLI_PRICING.overageStageUsd)} per stage, above the ${usd(CLI_PRICING.stageUsd)} prepaid rate. This overage policy is not yet active; model usage remains separate.`,
  },
  {
    question: 'How does separate inference billing work?',
    answer: `Standard Critique inference uses a prepaid dollar balance and published input/output token rates. Top-ups add a ${INFERENCE_PRICING.topUpFeeRate * 100}% fee: adding ${usd(INFERENCE_TOPUP_EXAMPLE.amountUsd)} costs ${usd(INFERENCE_TOPUP_EXAMPLE.totalUsd)}. That balance powers direct Inference API calls and can back model usage in the shared ${CODE_PRICING.standardCloudSessionsPerMonth}-session standard hosted Code allowance; it remains separate from All In and CLI stage packs.`,
  },
  {
    question: 'Can I use hosted Code without All In?',
    answer: `Yes. Open /code and either add Inference API credits or connect an OpenRouter, LLM Gateway, or OpenAI key. Both routes share ${CODE_PRICING.standardCloudSessionsPerMonth} hosted cloud sessions per calendar month at no separate session fee. Model usage bills the selected balance or provider account; after the allowance, /code prompts you to subscribe to All In or wait for the next calendar month.`,
  },
] as const
