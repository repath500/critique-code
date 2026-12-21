import type { DecisionQuestion } from '@critique/protocol'

import type {
  EvalDecisionAdapter,
  EvalDecisionAnswer,
  EvalDecisionInput,
  EvalDecisionOutput,
} from '../decision-model-eval.ts'
import {
  sha256Digest,
  type DecisionModelAdapter,
  type DecisionRequest,
} from './types.ts'

type RawFixtureQuestion = {
  type: 'choice' | 'noul' | 'score'
  instructions: string
  criteria?: Record<string, unknown>
}

function toProtocolQuestion(questionId: string, raw: RawFixtureQuestion): DecisionQuestion {
  if (raw.type === 'noul') {
    return {
      question_id: questionId,
      kind: 'noul',
      prompt: raw.instructions,
    }
  }
  if (raw.type === 'choice') {
    const options: Record<string, string> = {}
    for (const [key, value] of Object.entries(raw.criteria ?? {})) {
      options[key] = typeof value === 'string' && value.trim().length > 0 ? value.trim() : key
    }
    const unknownKey = Object.keys(options).find((key) => /unknown|insufficient/i.test(key))
    return {
      question_id: questionId,
      kind: 'choice',
      prompt: raw.instructions,
      options,
      ...(unknownKey ? { unknown_key: unknownKey } : {}),
    }
  }
  const numericKeys = Object.keys(raw.criteria ?? {})
    .map((key) => Number(key))
    .filter((n) => Number.isInteger(n) && n >= 0 && n <= 100)
    .sort((a, b) => a - b)
  const min = numericKeys[0] ?? 1
  const max = numericKeys.at(-1) ?? Math.max(min + 1, 5)
  const anchors: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw.criteria ?? {})) {
    if (/^\d{1,3}$/.test(key) && typeof value === 'string' && value.trim().length > 0) {
      anchors[key] = value.trim()
    }
  }
  return {
    question_id: questionId,
    kind: 'score',
    prompt: raw.instructions,
    min,
    max: max > min ? max : min + 1,
    ...(Object.keys(anchors).length > 0 ? { anchors } : {}),
  }
}

/**
 * Bridges a production `DecisionModelAdapter` (deterministic, feature ranker,
 * Gemini Decision 2, or D3-Ultra) into the Stage A/B evaluation harness in
 * `decision-model-eval.ts`.
 */
export function createEvalAdapterFromDecisionModel(
  adapter: DecisionModelAdapter,
  options: { name?: string; question_version?: string } = {},
): EvalDecisionAdapter {
  return {
    name: options.name ?? `${adapter.provider}:${adapter.model_revision}`,
    provider: adapter.provider,
    model_revision: adapter.model_revision,
    async evaluate(input: EvalDecisionInput): Promise<EvalDecisionOutput> {
      const questions: DecisionQuestion[] = []
      const rawQuestions = input.questions as Record<string, RawFixtureQuestion>
      for (const [questionId, raw] of Object.entries(rawQuestions)) {
        questions.push(toProtocolQuestion(questionId, raw))
      }
      const request: DecisionRequest = {
        stage: 'review_investigation',
        state: input.state,
        packet_digest: sha256Digest(input.state),
        question_version: options.question_version ?? 'eval.v1',
        questions,
      }
      const response = await adapter.evaluate(request)
      const answers: Record<string, EvalDecisionAnswer> = {}
      for (const answer of response.answers) {
        const probs = answer.raw_probabilities
        if (answer.kind === 'noul') {
          answers[answer.question_id] = {
            probability: probs.yes ?? 0.5,
            probabilities: probs,
          }
        } else if (answer.kind === 'choice') {
          let bestKey: string | undefined
          let bestProb = -1
          for (const [key, prob] of Object.entries(probs)) {
            if (prob > bestProb) {
              bestProb = prob
              bestKey = key
            }
          }
          answers[answer.question_id] = {
            ...(bestKey !== undefined ? { choice: bestKey } : {}),
            probabilities: probs,
          }
        } else {
          let expectedScore = 0
          for (const [key, prob] of Object.entries(probs)) {
            const numeric = Number(key)
            if (Number.isFinite(numeric)) expectedScore += numeric * prob
          }
          answers[answer.question_id] = {
            score: expectedScore,
            probabilities: probs,
          }
        }
      }
      return {
        answers,
        duration_ms: response.usage.duration_ms,
        ...(response.usage.input_tokens !== undefined ? { input_tokens: response.usage.input_tokens } : {}),
        ...(response.usage.cost_usd !== undefined ? { cost_usd: response.usage.cost_usd } : {}),
      }
    },
  }
}
