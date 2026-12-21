import {
  createDecisionsHttpProvider,
  NEMOTRON_DECISION_MODEL,
  type DecisionProviderConfig,
} from './decision-provider.ts'

/**
 * OpenRouter Decisions API adapter.
 *
 * Confirmed Dec 2026 (https://openrouter.ai/docs/guides/features/decisions-schema
 * and https://openrouter.ai/api/v1/models?output_modalities=decisions):
 * `POST /api/v1/decisions`, Bearer auth, `{ model, state, questions }` in,
 * typed probabilistic `answers` + exact-cost `usage` out. Default model
 * `nvidia/nemotron-3.5-decision-8b`; Liquid alternates `liquid/d1.3` and
 * `liquid/d1.3-ultra` sit behind the same interface. Decision scores are
 * NOT calibrated (model card), so callers apply their own thresholds.
 */
export function createOpenRouterDecisionsProvider(input: {
  apiKey: string
  baseUrl?: string
  config?: Partial<DecisionProviderConfig> & { model?: string }
}) {
  const baseUrl = (input.baseUrl ?? 'https://openrouter.ai/api/v1').replace(/\/$/, '')
  return createDecisionsHttpProvider({
    providerId: 'openrouter-decisions',
    endpoint: `${baseUrl}/decisions`,
    apiKey: input.apiKey,
    headers: { 'http-referer': 'https://critique.sh', 'x-title': 'critique.sh' },
    config: { model: NEMOTRON_DECISION_MODEL, ...input.config },
  })
}

/**
 * Resolve an OpenRouter decisions config from the environment, or null when
 * no platform/user OpenRouter key is configured. `CRITIQUE_DECISION_MODEL`
 * overrides the default Nemotron slug (e.g. `liquid/d1.3-ultra`); mode comes
 * from `CRITIQUE_DECISION_MODE` (`accurate` opts in, default `fast`).
 */
export function resolveOpenRouterDecisionsConfig(
  environment: Record<string, string | undefined> = process.env,
): { apiKey: string; config: DecisionProviderConfig } | null {
  const apiKey = environment.CRITIQUE_OPENROUTER_API_KEY?.trim() || environment.OPENROUTER_API_KEY?.trim()
  if (!apiKey) return null
  return {
    apiKey,
    config: {
      model: environment.CRITIQUE_DECISION_MODEL?.trim() || NEMOTRON_DECISION_MODEL,
      mode: environment.CRITIQUE_DECISION_MODE?.trim().toLowerCase() === 'accurate' ? 'accurate' : 'fast',
      ...(environment.CRITIQUE_DECISION_TEMPERATURE
        ? { temperature: Number(environment.CRITIQUE_DECISION_TEMPERATURE) }
        : {}),
      ...(environment.CRITIQUE_DECISION_TIMEOUT_MS
        ? { timeoutMs: Number(environment.CRITIQUE_DECISION_TIMEOUT_MS) }
        : {}),
    },
  }
}

export function createOpenRouterDecisionsProviderFromEnv(
  environment: Record<string, string | undefined> = process.env,
  overrides: Partial<DecisionProviderConfig> = {},
) {
  const resolved = resolveOpenRouterDecisionsConfig(environment)
  if (!resolved) return null
  return createOpenRouterDecisionsProvider({
    apiKey: resolved.apiKey,
    config: { ...resolved.config, ...overrides },
  })
}
