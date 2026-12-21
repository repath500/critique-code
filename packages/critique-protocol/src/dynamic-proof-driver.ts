import { z } from 'zod'

import { checkRelativePathSchema } from './check-runtime.js'

const boundedText = (max: number) => z.string().trim().min(1).max(max)
const canonicalPaths = z.array(checkRelativePathSchema).min(1).max(500)
const canonicalTestIds = z.array(boundedText(1_024)).max(100).default([])

const commonShape = {
  schema_version: z.literal('critique.dynamic-proof-driver-config.v1'),
  project_root: checkRelativePathSchema,
  target_paths: canonicalPaths,
  test_ids: canonicalTestIds,
}

const browserRoleSchema = z.enum([
  'alert', 'alertdialog', 'application', 'article', 'banner', 'blockquote', 'button', 'caption', 'cell', 'checkbox',
  'code', 'columnheader', 'combobox', 'complementary', 'contentinfo', 'definition', 'deletion', 'dialog', 'directory',
  'document', 'emphasis', 'feed', 'figure', 'form', 'generic', 'grid', 'gridcell', 'group', 'heading', 'img',
  'insertion', 'link', 'list', 'listbox', 'listitem', 'log', 'main', 'marquee', 'math', 'meter', 'menu', 'menubar',
  'menuitem', 'menuitemcheckbox', 'menuitemradio', 'navigation', 'none', 'note', 'option', 'paragraph', 'presentation',
  'progressbar', 'radio', 'radiogroup', 'region', 'row', 'rowgroup', 'rowheader', 'scrollbar', 'search', 'searchbox',
  'separator', 'slider', 'spinbutton', 'status', 'strong', 'subscript', 'superscript', 'switch', 'tab', 'table',
  'tablist', 'tabpanel', 'term', 'textbox', 'time', 'timer', 'toolbar', 'tooltip', 'tree', 'treegrid', 'treeitem',
])

const browserLocatorSchema = z.object({
  by: z.enum(['role', 'label', 'placeholder', 'text', 'test_id']),
  value: z.union([browserRoleSchema, boundedText(1_024)]),
  name: boundedText(1_024).optional(),
  exact: z.boolean().default(true),
}).strict().superRefine((value, context) => {
  if (value.by === 'role' && !browserRoleSchema.safeParse(value.value).success) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['value'], message: 'Role locators require a known ARIA role.' })
  }
  if (value.by !== 'role' && value.name !== undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['name'], message: 'Locator names are valid only for role locators.' })
  }
})

const browserValueSchema = z.discriminatedUnion('source', [
  z.object({ source: z.literal('literal'), value: boundedText(4_096) }).strict(),
  z.object({ source: z.literal('environment'), name: z.string().regex(/^[A-Z][A-Z0-9_]{0,127}$/) }).strict(),
])

const browserStepSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('goto'), path: z.string().regex(/^\/(?!\/)[^\r\n\0]{0,2000}$/) }).strict(),
  z.object({ action: z.literal('click'), locator: browserLocatorSchema }).strict(),
  z.object({ action: z.literal('fill'), locator: browserLocatorSchema, value: browserValueSchema }).strict(),
  z.object({ action: z.literal('expect_visible'), locator: browserLocatorSchema }).strict(),
  z.object({ action: z.literal('expect_text'), locator: browserLocatorSchema, expected: boundedText(4_096) }).strict(),
  z.object({ action: z.literal('expect_url_path'), path: z.string().regex(/^\/(?!\/)[^\r\n\0]{0,2000}$/) }).strict(),
])

const browserConfigSchema = z.object({
  ...commonShape,
  implementation: z.literal('browser-probe'),
  base_url: z.string().url().max(2_048),
  runtime_archive_format: z.literal('tar_gzip'),
  runtime_executable_path: checkRelativePathSchema,
  steps: z.array(browserStepSchema).min(1).max(100),
  capture_trace: z.boolean().default(true),
  capture_screenshot: z.boolean().default(true),
}).strict()

const javascriptCoverageConfigSchema = z.object({
  ...commonShape,
  implementation: z.literal('javascript-c8'),
  runner: z.literal('node-test'),
  runtime_archive_format: z.literal('tar_gzip'),
  runtime_executable_path: checkRelativePathSchema,
  test_files: z.array(checkRelativePathSchema).min(1).max(200),
  test_name_patterns: z.array(boundedText(512)).max(100).default([]),
}).strict()

const pythonCoverageConfigSchema = z.object({
  ...commonShape,
  implementation: z.literal('python-coverage'),
  runner: z.enum(['pytest', 'unittest']),
  runtime_archive_format: z.literal('tar_gzip'),
  runtime_executable_path: checkRelativePathSchema,
  test_files: z.array(checkRelativePathSchema).min(1).max(200),
  test_name_patterns: z.array(boundedText(512)).max(100).default([]),
}).strict()

const javascriptMutationConfigSchema = z.object({
  ...commonShape,
  implementation: z.literal('javascript-stryker'),
  test_runner: z.enum(['jest', 'vitest', 'mocha', 'node-test']),
  max_mutants: z.number().int().min(1).max(500),
  mutant_timeout_ms: z.number().int().min(100).max(120_000),
}).strict()

const pythonMutationConfigSchema = z.object({
  ...commonShape,
  implementation: z.literal('python-mutmut'),
  test_runner: z.enum(['pytest', 'unittest']),
  max_mutants: z.number().int().min(1).max(500),
  mutant_timeout_ms: z.number().int().min(100).max(120_000),
}).strict()

const benchmarkTargetSchema = z.object({
  kind: z.literal('node_export'),
  module_path: checkRelativePathSchema,
  export_name: z.string().regex(/^[A-Za-z_$][A-Za-z0-9_$]{0,255}$/),
}).strict()

const performanceConfigSchema = z.object({
  ...commonShape,
  implementation: z.literal('performance-benchmark'),
  target: benchmarkTargetSchema,
  maximum_regression_percent: z.number().finite().min(0.1).max(100),
  warmup_runs: z.number().int().min(1).max(20),
  measured_runs: z.number().int().min(5).max(100),
  iterations_per_sample: z.number().int().min(1).max(1_000_000),
}).strict()

const javascriptPropertyConfigSchema = z.object({
  ...commonShape,
  implementation: z.literal('property-fast-check'),
  property_file: checkRelativePathSchema,
  property_name: boundedText(256).optional(),
  seed: z.number().int().nonnegative().max(2_147_483_647).optional(),
  num_runs: z.number().int().min(1).max(10_000).optional(),
}).strict()

const pythonPropertyConfigSchema = z.object({
  ...commonShape,
  implementation: z.literal('property-hypothesis'),
  property_file: checkRelativePathSchema,
  property_name: boundedText(256).optional(),
  seed: z.number().int().nonnegative().max(2_147_483_647).optional(),
  num_runs: z.number().int().min(1).max(10_000).optional(),
}).strict()

export const dynamicProofDriverConfigSchema = z.discriminatedUnion('implementation', [
  browserConfigSchema,
  javascriptCoverageConfigSchema,
  pythonCoverageConfigSchema,
  javascriptMutationConfigSchema,
  pythonMutationConfigSchema,
  performanceConfigSchema,
  javascriptPropertyConfigSchema,
  pythonPropertyConfigSchema,
]).superRefine((value, context) => {
  const canonical = (items: readonly string[]) => new Set(items).size === items.length
    && JSON.stringify([...items].sort()) === JSON.stringify(items)
  for (const key of ['target_paths', 'test_ids'] as const) {
    if (!canonical(value[key])) context.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: `${key} must be unique and canonically sorted.` })
  }
  if ('test_files' in value && !canonical(value.test_files)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['test_files'], message: 'test_files must be unique and canonically sorted.' })
  }
  if ('test_name_patterns' in value && !canonical(value.test_name_patterns)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['test_name_patterns'], message: 'test_name_patterns must be unique and canonically sorted.' })
  }
  if (value.implementation === 'javascript-c8') {
    const nativeJavascript = (path: string) => /\.(?:c|m)?js$/.test(path)
    if (value.target_paths.some((path) => !nativeJavascript(path)) || value.test_files.some((path) => !nativeJavascript(path))) {
      context.addIssue({
        code: z.ZodIssueCode.custom, path: ['test_files'],
        message: 'The node:test coverage Implementation admits only native .js, .mjs, and .cjs source and test files.',
      })
    }
  }
  const owns = (path: string) => value.project_root === '.' || path === value.project_root || path.startsWith(`${value.project_root}/`)
  if (value.target_paths.some((path) => !owns(path)) || ('test_files' in value && value.test_files.some((path) => !owns(path)))) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['project_root'], message: 'Dynamic Proof driver paths must belong to the declared project root.' })
  }
  if (value.implementation === 'performance-benchmark' && !owns(value.target.module_path)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['target', 'module_path'], message: 'Benchmark module must belong to the declared project root.' })
  }
  const localUrl = (raw: string, originOnly: boolean): boolean => {
    try {
      const url = new URL(raw)
      return ['http:', 'https:'].includes(url.protocol)
        && ['127.0.0.1', 'localhost', '::1'].includes(url.hostname)
        && !url.username && !url.password
        && (!originOnly || (url.pathname === '/' && !url.search && !url.hash))
    } catch { return false }
  }
  if (value.implementation === 'browser-probe' && !localUrl(value.base_url, true)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['base_url'], message: 'Browser probes require an origin-only localhost HTTP(S) URL without credentials.' })
  }
})

export type DynamicProofDriverConfig = z.infer<typeof dynamicProofDriverConfigSchema>
