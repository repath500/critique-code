import { z } from 'zod'

import {
  checkExecutionDependencySchema,
  checkRelativePathSchema,
} from './check-runtime.js'

const boundedText = (max: number) => z.string().trim().min(1).max(max)
const recipeIdSchema = z.string().regex(/^dpr_[a-f0-9]{24}$/)

const commonShape = {
  schema_version: z.literal('critique.dynamic-proof-recipe.v1'),
  recipe_id: recipeIdSchema,
  project_root: checkRelativePathSchema,
  target_paths: z.array(checkRelativePathSchema).min(1).max(500),
  test_ids: z.array(boundedText(1_024)).max(100).default([]),
  recipe_dependency: checkExecutionDependencySchema.refine((value) => value.kind === 'config', {
    message: 'Dynamic Proof recipes must be digest-bound config dependencies.',
  }),
}

const browserProbeRecipeSchema = z.object({
  ...commonShape,
  capability: z.literal('browser.probe'),
  runtime_dependency: checkExecutionDependencySchema.refine((value) => value.kind === 'runtime', {
    message: 'Browser probes require a digest-bound browser runtime archive.',
  }),
  runtime_executable_path: checkRelativePathSchema,
  capture_trace: z.boolean().default(true),
  capture_screenshot: z.boolean().default(true),
}).strict()

const coverageRecipeSchema = z.object({
  ...commonShape,
  capability: z.literal('coverage.changed'),
  implementation: z.enum(['javascript-c8', 'python-coverage']),
  runtime_dependency: checkExecutionDependencySchema.refine((value) => value.kind === 'runtime', {
    message: 'Coverage proofs require a digest-bound language runtime archive.',
  }),
  runtime_executable_path: checkRelativePathSchema,
}).strict()

const mutationRecipeSchema = z.object({
  ...commonShape,
  capability: z.literal('mutation.changed'),
  implementation: z.enum(['javascript-stryker', 'python-mutmut']),
}).strict()

const performanceRecipeSchema = z.object({
  ...commonShape,
  capability: z.literal('performance.benchmark'),
  baseline_dependency: checkExecutionDependencySchema.refine((value) => value.kind === 'runtime', {
    message: 'Performance recipes require a digest-bound baseline runtime.',
  }),
  maximum_regression_percent: z.number().finite().min(0.1).max(100),
  warmup_runs: z.number().int().min(1).max(20),
  measured_runs: z.number().int().min(5).max(100),
}).strict()

export const dynamicProofRecipeSchema = z.discriminatedUnion('capability', [
  browserProbeRecipeSchema,
  coverageRecipeSchema,
  mutationRecipeSchema,
  performanceRecipeSchema,
]).superRefine((value, context) => {
  if (new Set(value.target_paths).size !== value.target_paths.length
    || JSON.stringify([...value.target_paths].sort()) !== JSON.stringify(value.target_paths)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['target_paths'], message: 'Dynamic Proof target paths must be unique and canonically sorted.' })
  }
  if (new Set(value.test_ids).size !== value.test_ids.length
    || JSON.stringify([...value.test_ids].sort()) !== JSON.stringify(value.test_ids)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['test_ids'], message: 'Dynamic Proof test IDs must be unique and canonically sorted.' })
  }
  const owns = (path: string) => value.project_root === '.' || path === value.project_root || path.startsWith(`${value.project_root}/`)
  if (value.target_paths.some((path) => !owns(path))) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['target_paths'], message: 'Dynamic Proof targets must belong to the declared project root.' })
  }
  if (value.capability === 'performance.benchmark'
    && value.baseline_dependency.dependency_id === value.recipe_dependency.dependency_id) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['baseline_dependency'], message: 'Performance baseline and recipe dependencies must be distinct.' })
  }
  if (value.capability === 'browser.probe'
    && value.runtime_dependency.dependency_id === value.recipe_dependency.dependency_id) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['runtime_dependency'], message: 'Browser runtime and recipe dependencies must be distinct.' })
  }
  if (value.capability === 'coverage.changed'
    && value.runtime_dependency.dependency_id === value.recipe_dependency.dependency_id) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['runtime_dependency'], message: 'Coverage runtime and recipe dependencies must be distinct.' })
  }
  if (value.capability === 'coverage.changed' && value.implementation === 'javascript-c8'
    && value.target_paths.some((path) => !/\.(?:c|m)?js$/.test(path))) {
    context.addIssue({
      code: z.ZodIssueCode.custom, path: ['target_paths'],
      message: 'The node:test coverage Implementation admits only native .js, .mjs, and .cjs source files.',
    })
  }
})

export type DynamicProofRecipe = z.infer<typeof dynamicProofRecipeSchema>
export type BrowserProbeRecipe = Extract<DynamicProofRecipe, { capability: 'browser.probe' }>
export type CoverageRecipe = Extract<DynamicProofRecipe, { capability: 'coverage.changed' }>
export type MutationRecipe = Extract<DynamicProofRecipe, { capability: 'mutation.changed' }>
export type PerformanceRecipe = Extract<DynamicProofRecipe, { capability: 'performance.benchmark' }>
