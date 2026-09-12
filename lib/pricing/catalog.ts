/** Current commercial terms. USD throughout; null means not yet offered for sale. */
export const PRICING_UPDATED_AT = '2026-09-12'

export const CLI_PRICING = {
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
  runtimeHref: '/docs/platform/critique-code',
  cloudHref: '/code',
} as const

export const ALL_IN_PRICING = {
  name: 'CritiqueCode All In',
  status: 'live',
  inferenceMultiplier: 2,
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
      sessionsPerMonth: 20,
      recommended: false,
      priorityQueue: false,
      description: 'Your first cloud workspace. No provider account to open.',
    },
    {
      id: 'all-in-30',
      billingPlanId: 'critiquecode_all_in_30',
      name: 'All In $30',
      priceUsdMonthly: 30,
      includedInferenceUsd: 60,
      sessionsPerMonth: 60,
      recommended: true,
      priorityQueue: true,
      description:
        'More room for regular cloud coding. The same one-bill simplicity.',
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

/** Announced bundle lineup, not a routing allowlist. Capacity is checked by the runtime. */
export const ALL_IN_MODELS = [
  { id: 'deepseek/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', provider: 'DeepSeek' },
  { id: 'inception/mercury-2.5-preview', name: 'Mercury 2.5', provider: 'Inception' },
  { id: 'meta/muse-spark-1.3', name: 'Muse Spark 1.3', provider: 'Meta', note: 'Contributor edition' },
  { id: 'google/gemini-3.8-flash', name: 'Gemini 3.8 Flash', provider: 'Google' },
  { id: 'minimax/minimax-m3', name: 'MiniMax M3', provider: 'MiniMax' },
  { id: 'z-ai/glm-5.3', name: 'GLM-5.3', provider: 'Z.AI' },
  { id: 'z-ai/glm-5.3-flash', name: 'GLM-5.3 Flash', provider: 'Z.AI' },
  { id: 'tencent/hy4-preview', name: 'Tencent Hy4', provider: 'Tencent' },
  { id: 'qwen/qwen3.8-flash', name: 'Qwen 3.8 Flash', provider: 'Alibaba' },
  { id: 'moonshotai/kimi-k2.7-code', name: 'Kimi-K2.7 Code', provider: 'MoonshotAI' },
  { id: 'x-ai/grok-4.6', name: 'Grok-4.6', provider: 'xAI' },
  { id: 'openai/gpt-5.6-luna', name: 'GPT-5.6-Luna', provider: 'OpenAI', note: 'Pro' },
  { id: 'poolside/laguna-s-2.1:free', name: 'Laguna S2.1', provider: 'Poolside' },
  { id: 'kwaipilot/kat-coder-pro-v2.5', name: 'KAT Coder Pro v2.5', provider: 'KwaiPilot' },
] as const

export const ALL_IN_CAPACITY_MODELS = [
  { id: 'openai/gpt-5.6-sol', name: 'GPT-5.6 Sol' },
  { id: 'anthropic/claude-opus-5', name: 'Claude Opus 5' },
  { id: 'moonshotai/kimi-k3', name: 'Kimi-K3' },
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
    ? 'Session count announced before launch'
    : `${sessions.toLocaleString('en-US')} cloud sessions / month`
}

export const ALL_IN_SUMMARY = ALL_IN_PRICING.plans
  .map(
    (plan) =>
      `${usd(plan.priceUsdMonthly)}/month with ${plan.sessionsPerMonth} cloud sessions and ${usd(plan.includedInferenceUsd)} of inference at provider cost`,
  )
  .join('; ')

export const CLI_SUMMARY = `Free locally. ${usd(CLI_PRICING.stageUsd)} per cloud stage; model usage separate. ${CLI_PRICING.packs.map((pack) => `${pack.name} ${usd(pack.priceUsd)} for ${pack.stages.toLocaleString('en-US')} stages`).join(', ')}. No seats.`

export const PRICING_DESCRIPTION = `CritiqueCode All In: ${ALL_IN_PRICING.plans.map((plan) => `${usd(plan.priceUsdMonthly)}/mo with ${plan.sessionsPerMonth} cloud sessions and ${usd(plan.includedInferenceUsd)} inference`).join(' or ')}. Subscribe now. Free local Code, CLI stages, and model rates.`

export const PRICING_FAQS = [
  {
    question: 'What is included in All In?',
    answer: `A cloud machine for each coding session and model inference on Critique’s account. ${ALL_IN_SUMMARY}. Both allowances reset monthly. There is no provider key to manage and no separate model bill within your allowance.`,
  },
  {
    question: 'Can I subscribe today?',
    answer:
      'Yes. Choose All In $10 or All In $30 on this page. Checkout is handled securely, and your plan and live balances appear in the Dashboard as soon as payment completes.',
  },
  {
    question: 'What happens when I run out?',
    answer:
      'Whichever allowance you reach first—cloud sessions or inference dollars—ends your bundled usage for that month. All In will not automatically charge beyond your plan. You can upgrade from the Dashboard; optional All In top-up terms are still to be announced. Buying separate inference credit does not reset a session cap.',
  },
  {
    question: 'Can I cancel anytime?',
    answer:
      'Yes. All In is a monthly subscription you can manage or cancel from the billing portal linked in the Dashboard. Your current allowance remains visible there.',
  },
  {
    question: 'What does “inference at cost” mean?',
    answer:
      'Your included dollar allowance is measured against the provider cost of the model usage, not a count of prompts or an inflated credit value. Different models and tasks consume different amounts. The cloud machine is included separately and does not subtract from that inference allowance.',
  },
  {
    question: 'Is local CritiqueCode still free?',
    answer:
      'Yes. Running the author agent on your own machine has no Critique execution fee and never uses your All In balance. You pay only for any model usage, through your own provider key or Critique inference. Local BYOK use does not require a Critique account.',
  },
  {
    question: 'Can I bring my own key on All In?',
    answer:
      'All In uses Critique’s model account. If you want your own provider account, choose standard CritiqueCode cloud or run locally. Standard cloud bills the VM session separately from inference.',
  },
  {
    question: 'How is CritiqueCLI different?',
    answer: `CritiqueCLI independently verifies work from the coding agent you already use. CritiqueCode is the author agent: it implements, then runs review and verified repair. ${CLI_SUMMARY}`,
  },
  {
    question: 'What happens at the CLI stage cap?',
    answer: `The planned policy is an email prompting an upgrade at the cap. Any explicitly enabled continued cloud use would cost ${usd(CLI_PRICING.overageStageUsd)} per stage, above the ${usd(CLI_PRICING.stageUsd)} prepaid rate. This overage policy is not yet active; model usage remains separate.`,
  },
  {
    question: 'How does separate inference billing work?',
    answer: `Standard Critique inference uses a prepaid dollar balance and published input/output token rates. Top-ups add a ${INFERENCE_PRICING.topUpFeeRate * 100}% fee: adding ${usd(INFERENCE_TOPUP_EXAMPLE.amountUsd)} costs ${usd(INFERENCE_TOPUP_EXAMPLE.totalUsd)}. That balance is separate from All In and CLI stage packs. All In top-up terms are still to be announced.`,
  },
] as const
