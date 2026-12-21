import { approvalSettings, resolveApprovalPolicy } from './critique-code-approval-policy.ts'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'

import { specialistModelIdentitySchema, type SpecialistModelIdentity } from '@critique/protocol'

export const CRITIQUE_CODE_SETTINGS_SCHEMA = 'critique.code-settings.v1' as const

export const CRITIQUE_CODE_PROVIDER_ROUTES = [
  'critique-inference',
  'openrouter',
  'anthropic',
  'openai',
  'google',
  'xai',
  'groq',
  'deepseek',
  'llmgateway',
  'vercel-ai-gateway',
  'custom-openai',
] as const

export type CritiqueCodeProviderRoute = (typeof CRITIQUE_CODE_PROVIDER_ROUTES)[number]

export const CRITIQUE_CODE_CREDENTIAL_KINDS = [
  'critique',
  'openrouter',
  'anthropic',
  'openai',
  'google',
  'xai',
  'groq',
  'deepseek',
  'vercel-ai-gateway',
  'llmgateway',
  'custom-openai',
] as const

export type CritiqueCodeCredentialKind = (typeof CRITIQUE_CODE_CREDENTIAL_KINDS)[number]

export type CritiqueCodeCustomOpenAi = {
  id: string
  name: string
  base_url: string
}

/** Local / enterprise OpenAI-compatible presets configurable from /settings. */
export const CRITIQUE_CODE_PROVIDER_PRESET_IDS = ['ollama', 'lmstudio', 'azure-openai'] as const
export type CritiqueCodeProviderPresetId = (typeof CRITIQUE_CODE_PROVIDER_PRESET_IDS)[number]

export type CritiqueCodeProviderPresetSetting = {
  id: CritiqueCodeProviderPresetId
  base_url?: string
  models?: string[]
}

export const CRITIQUE_CODE_AGENT_MODES = ['agent', 'plan', 'ask', 'debug'] as const
export type CritiqueCodeAgentMode = (typeof CRITIQUE_CODE_AGENT_MODES)[number]

export const CRITIQUE_CODE_AUTONOMY = ['ask', 'auto'] as const
export type CritiqueCodeAutonomy = (typeof CRITIQUE_CODE_AUTONOMY)[number]

export type CritiqueCodeRuntimeSettings = {
  schema_version: typeof CRITIQUE_CODE_SETTINGS_SCHEMA
  route: CritiqueCodeProviderRoute
  author_model: SpecialistModelIdentity
  review_models: SpecialistModelIdentity[]
  exec_approval?: 'prompt' | 'always'
  agent_mode?: CritiqueCodeAgentMode
  autonomy?: CritiqueCodeAutonomy
  custom_openai?: CritiqueCodeCustomOpenAi
  custom_models?: SpecialistModelIdentity[]
  provider_presets?: CritiqueCodeProviderPresetSetting[]
}

export type CritiqueCodeStoredAuth = Record<string, { type: 'api_key'; key: string }>

export type CritiqueCodeCredentialHint = {
  kind: CritiqueCodeCredentialKind
  source: 'environment' | 'stored'
  hint: string
}

export type CritiqueCodeRuntimeConfig = {
  home: string
  settings: CritiqueCodeRuntimeSettings | undefined
  auth: CritiqueCodeStoredAuth
  credentials: CritiqueCodeCredentialHint[]
}

export const CRITIQUE_CODE_CREDENTIAL_ENV: Record<CritiqueCodeCredentialKind, readonly string[]> = {
  openrouter: ['OPENROUTER_API_KEY'],
  critique: ['CRITIQUE_API_KEY', 'CRITIQUE_INFERENCE_API_KEY'],
  anthropic: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'],
  openai: ['OPENAI_API_KEY'],
  llmgateway: ['LLM_GATEWAY_API_KEY', 'LLMGATEWAY_API_KEY'],
  'vercel-ai-gateway': ['AI_GATEWAY_API_KEY'],
  google: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  xai: ['XAI_API_KEY'],
  groq: ['GROQ_API_KEY'],
  deepseek: ['DEEPSEEK_API_KEY'],
  'custom-openai': ['CUSTOM_OPENAI_API_KEY'],
}

const AUTH_PROVIDER_ID: Record<CritiqueCodeCredentialKind, string> = {
  openrouter: 'openrouter',
  critique: 'critique',
  anthropic: 'anthropic',
  openai: 'openai',
  llmgateway: 'llmgateway',
  'vercel-ai-gateway': 'vercel-ai-gateway',
  google: 'google',
  xai: 'xai',
  groq: 'groq',
  deepseek: 'deepseek',
  'custom-openai': 'custom-openai',
}

export const CRITIQUE_CODE_CREDENTIAL_LABELS: Record<CritiqueCodeCredentialKind, string> = {
  openrouter: 'OpenRouter',
  critique: 'Critique Inference API',
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  llmgateway: 'LLM Gateway',
  'vercel-ai-gateway': 'Vercel AI Gateway',
  google: 'Google Gemini',
  xai: 'xAI',
  groq: 'Groq',
  deepseek: 'DeepSeek',
  'custom-openai': 'Custom OpenAI-compatible',
}

export const CRITIQUE_CODE_PROVIDER_LABELS: Record<CritiqueCodeProviderRoute, string> = {
  'critique-inference': 'Critique Inference',
  openrouter: 'OpenRouter',
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  google: 'Google Gemini',
  xai: 'xAI',
  groq: 'Groq',
  deepseek: 'DeepSeek',
  llmgateway: 'LLM Gateway',
  'vercel-ai-gateway': 'Vercel AI Gateway',
  'custom-openai': 'Custom OpenAI-compatible',
}

export function critiqueCodeHome(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.CRITIQUE_CODE_HOME?.trim()
  if (override) {
    if (!isAbsolute(override)) throw new Error('CRITIQUE_CODE_HOME must be an absolute directory.')
    return override
  }
  return join(homedir(), '.critique', 'code')
}

export function critiqueCodeSettingsPath(home: string): string {
  return join(home, 'settings.json')
}

export function critiqueCodeAuthPath(home: string): string {
  return join(home, 'auth.json')
}

export function critiqueCodeModelsPath(home: string): string {
  return join(home, 'models.json')
}

export function maskSecret(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length <= 8) return '••••'
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`
}

export function defaultCritiqueCodeRuntimeSettings(
  route: CritiqueCodeProviderRoute = 'openrouter',
  models: { author: SpecialistModelIdentity; review?: SpecialistModelIdentity[] } ,
): CritiqueCodeRuntimeSettings {
  return {
    schema_version: CRITIQUE_CODE_SETTINGS_SCHEMA,
    route,
    author_model: specialistModelIdentitySchema.parse(models.author),
    review_models: (models.review ?? [models.author]).map((model) => specialistModelIdentitySchema.parse(model)),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function parseSettings(value: unknown): CritiqueCodeRuntimeSettings | undefined {
  if (!isRecord(value) || value.schema_version !== CRITIQUE_CODE_SETTINGS_SCHEMA) return undefined
  const route = CRITIQUE_CODE_PROVIDER_ROUTES.find((item) => item === value.route)
  if (!route) return undefined
  const author = specialistModelIdentitySchema.safeParse(value.author_model)
  if (!author.success) return undefined
  const reviewRaw = Array.isArray(value.review_models) ? value.review_models : [author.data]
  const review = reviewRaw.flatMap((item) => {
    const parsed = specialistModelIdentitySchema.safeParse(item)
    return parsed.success ? [parsed.data] : []
  })
  const custom = isRecord(value.custom_openai)
    && typeof value.custom_openai.id === 'string'
    && typeof value.custom_openai.name === 'string'
    && typeof value.custom_openai.base_url === 'string'
    ? {
      id: value.custom_openai.id.trim(),
      name: value.custom_openai.name.trim(),
      base_url: value.custom_openai.base_url.trim(),
    }
    : undefined
  const customModels = Array.isArray(value.custom_models)
    ? value.custom_models.flatMap((item) => {
      const parsed = specialistModelIdentitySchema.safeParse(item)
      return parsed.success ? [parsed.data] : []
    })
    : undefined
  const presetById = new Map<CritiqueCodeProviderPresetId, CritiqueCodeProviderPresetSetting>()
  if (Array.isArray(value.provider_presets)) {
    for (const item of value.provider_presets) {
      if (!isRecord(item) || typeof item.id !== 'string') continue
      const id = CRITIQUE_CODE_PROVIDER_PRESET_IDS.find((preset) => preset === item.id)
      if (!id) continue
      const baseUrl = typeof item.base_url === 'string' && item.base_url.trim() ? item.base_url.trim() : undefined
      const models = Array.isArray(item.models)
        ? item.models
          .filter((model): model is string => typeof model === 'string' && model.trim().length > 0)
          .map((model) => model.trim())
        : undefined
      presetById.set(id, {
        id,
        ...(baseUrl ? { base_url: baseUrl } : {}),
        ...(models && models.length > 0 ? { models: [...new Set(models)] } : {}),
      })
    }
  }
  const providerPresets = [...presetById.values()]
  return {
    schema_version: CRITIQUE_CODE_SETTINGS_SCHEMA,
    route,
    author_model: author.data,
    review_models: review.length > 0 ? review : [author.data],
    ...approvalSettings(resolveApprovalPolicy(value as CritiqueCodeRuntimeSettings)),
    ...(CRITIQUE_CODE_AGENT_MODES.find((item) => item === value.agent_mode)
      ? { agent_mode: value.agent_mode as CritiqueCodeAgentMode } : {}),
    ...(custom && custom.id && custom.base_url ? { custom_openai: custom } : {}),
    ...(customModels && customModels.length > 0 ? { custom_models: customModels } : {}),
    ...(providerPresets.length > 0 ? { provider_presets: providerPresets } : {}),
  }
}

function parseAuth(value: unknown): CritiqueCodeStoredAuth {
  if (!isRecord(value)) return {}
  const auth: CritiqueCodeStoredAuth = {}
  for (const [provider, credential] of Object.entries(value)) {
    if (!isRecord(credential) || credential.type !== 'api_key' || typeof credential.key !== 'string') continue
    const key = credential.key.trim()
    if (!key) continue
    auth[provider] = { type: 'api_key', key }
  }
  return auth
}

function envCredential(kind: CritiqueCodeCredentialKind, env: NodeJS.ProcessEnv): string | undefined {
  for (const name of CRITIQUE_CODE_CREDENTIAL_ENV[kind]) {
    const value = env[name]?.trim()
    if (value) return value
  }
  return undefined
}

export function listCritiqueCodeCredentials(input: {
  env?: NodeJS.ProcessEnv
  auth?: CritiqueCodeStoredAuth
}): CritiqueCodeCredentialHint[] {
  const env = input.env ?? process.env
  const auth = input.auth ?? {}
  const hints: CritiqueCodeCredentialHint[] = []
  for (const kind of CRITIQUE_CODE_CREDENTIAL_KINDS) {
    const fromEnv = envCredential(kind, env)
    const stored = auth[AUTH_PROVIDER_ID[kind]]?.key
    if (stored && (!fromEnv || fromEnv === stored)) {
      hints.push({ kind, source: 'stored', hint: maskSecret(stored) })
      continue
    }
    if (fromEnv) {
      hints.push({ kind, source: 'environment', hint: maskSecret(fromEnv) })
      continue
    }
  }
  return hints
}

export function hasCritiqueCodeCredential(
  credentials: readonly CritiqueCodeCredentialHint[],
  kind: CritiqueCodeCredentialKind,
): boolean {
  return credentials.some((item) => item.kind === kind)
}

const ROUTE_CREDENTIAL_KIND: Record<CritiqueCodeProviderRoute, CritiqueCodeCredentialKind> = {
  'critique-inference': 'critique',
  openrouter: 'openrouter',
  anthropic: 'anthropic',
  openai: 'openai',
  google: 'google',
  xai: 'xai',
  groq: 'groq',
  deepseek: 'deepseek',
  llmgateway: 'llmgateway',
  'vercel-ai-gateway': 'vercel-ai-gateway',
  'custom-openai': 'custom-openai',
}

export function providerRouteForCredentialKind(
  kind: CritiqueCodeCredentialKind,
): CritiqueCodeProviderRoute | undefined {
  return CRITIQUE_CODE_PROVIDER_ROUTES.find((route) => ROUTE_CREDENTIAL_KIND[route] === kind)
}

export function credentialKindForRoute(route: CritiqueCodeProviderRoute): CritiqueCodeCredentialKind {
  return ROUTE_CREDENTIAL_KIND[route]
}

export function hasCredentialForRoute(
  credentials: readonly CritiqueCodeCredentialHint[],
  route: CritiqueCodeProviderRoute,
): boolean {
  return hasCritiqueCodeCredential(credentials, credentialKindForRoute(route))
}

/** Copy stored machine keys into env so the author runtime can reuse a trusted device without /login. */
export function applyStoredCritiqueCodeCredentials(
  env: NodeJS.ProcessEnv,
  auth: CritiqueCodeStoredAuth,
): void {
  for (const kind of CRITIQUE_CODE_CREDENTIAL_KINDS) {
    const stored = auth[AUTH_PROVIDER_ID[kind]]?.key?.trim()
    if (!stored) continue
    for (const name of CRITIQUE_CODE_CREDENTIAL_ENV[kind]) {
      if (!env[name]?.trim()) env[name] = stored
    }
  }
}

async function readStoredAuth(home: string): Promise<CritiqueCodeStoredAuth> {
  const raw = await readFile(critiqueCodeAuthPath(home), 'utf8').catch(() => '')
  if (!raw.trim()) return {}
  try { return parseAuth(JSON.parse(raw)) } catch { return {} }
}

export async function loadCritiqueCodeRuntimeConfig(
  env: NodeJS.ProcessEnv = process.env,
): Promise<CritiqueCodeRuntimeConfig> {
  const home = critiqueCodeHome(env)
  const [settingsRaw, auth] = await Promise.all([
    readFile(critiqueCodeSettingsPath(home), 'utf8').catch(() => ''),
    readStoredAuth(home),
  ])
  let settings: CritiqueCodeRuntimeSettings | undefined
  if (settingsRaw.trim()) {
    try { settings = parseSettings(JSON.parse(settingsRaw)) } catch { settings = undefined }
  }
  applyStoredCritiqueCodeCredentials(env, auth)
  return {
    home,
    settings,
    auth,
    credentials: listCritiqueCodeCredentials({ env, auth }),
  }
}

async function ensureHome(home: string): Promise<void> {
  await mkdir(home, { recursive: true, mode: 0o700 })
}

/**
 * Credentials and settings are replaced atomically: a crash or a full disk
 * mid-write leaves the previous file intact instead of a truncated one.
 */
async function writePrivateJson(path: string, value: unknown): Promise<void> {
  const temporary = `${path}.${process.pid}.${Date.now().toString(36)}.tmp`
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
    await chmod(temporary, 0o600)
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}

export async function saveCritiqueCodeRuntimeSettings(input: {
  home: string
  settings: CritiqueCodeRuntimeSettings
}): Promise<void> {
  const settings = parseSettings(input.settings)
  if (!settings) throw new Error('CritiqueCode settings are invalid.')
  await ensureHome(input.home)
  const path = critiqueCodeSettingsPath(input.home)
  await writePrivateJson(path, settings)
}

export async function saveCritiqueCodeCredential(input: {
  home: string
  kind: CritiqueCodeCredentialKind
  key: string
  auth?: CritiqueCodeStoredAuth
}): Promise<CritiqueCodeStoredAuth> {
  const key = input.key.trim()
  if (!key) throw new Error('API key must not be empty.')
  await ensureHome(input.home)
  const existing = input.auth ?? await readStoredAuth(input.home)
  const next: CritiqueCodeStoredAuth = { ...existing }
  next[AUTH_PROVIDER_ID[input.kind]] = { type: 'api_key', key }
  const path = critiqueCodeAuthPath(input.home)
  await writePrivateJson(path, next)
  return next
}

export async function removeCritiqueCodeCredential(input: {
  home: string
  kind: CritiqueCodeCredentialKind
  auth?: CritiqueCodeStoredAuth
  env?: NodeJS.ProcessEnv
}): Promise<CritiqueCodeStoredAuth> {
  await ensureHome(input.home)
  const existing = input.auth ?? await readStoredAuth(input.home)
  const storedKey = existing[AUTH_PROVIDER_ID[input.kind]]?.key
  const next: CritiqueCodeStoredAuth = { ...existing }
  delete next[AUTH_PROVIDER_ID[input.kind]]
  const path = critiqueCodeAuthPath(input.home)
  await writePrivateJson(path, next)
  if (storedKey && input.env) {
    for (const name of CRITIQUE_CODE_CREDENTIAL_ENV[input.kind]) {
      if (input.env[name]?.trim() === storedKey) delete input.env[name]
    }
  }
  return next
}

export function preferredCritiqueCodeRoute(
  credentials: readonly CritiqueCodeCredentialHint[],
  settings?: CritiqueCodeRuntimeSettings,
): CritiqueCodeProviderRoute | undefined {
  if (settings?.route && hasCredentialForRoute(credentials, settings.route)) return settings.route
  if (hasCritiqueCodeCredential(credentials, 'critique')) return 'critique-inference'
  if (hasCritiqueCodeCredential(credentials, 'openrouter')) return 'openrouter'
  if (hasCritiqueCodeCredential(credentials, 'anthropic')) return 'anthropic'
  if (hasCritiqueCodeCredential(credentials, 'openai')) return 'openai'
  if (hasCritiqueCodeCredential(credentials, 'google')) return 'google'
  if (hasCritiqueCodeCredential(credentials, 'xai')) return 'xai'
  if (hasCritiqueCodeCredential(credentials, 'groq')) return 'groq'
  if (hasCritiqueCodeCredential(credentials, 'deepseek')) return 'deepseek'
  if (hasCritiqueCodeCredential(credentials, 'llmgateway')) return 'llmgateway'
  if (hasCritiqueCodeCredential(credentials, 'vercel-ai-gateway')) return 'vercel-ai-gateway'
  if (hasCritiqueCodeCredential(credentials, 'custom-openai')) return 'custom-openai'
  return undefined
}

/** Canonical Inference host. Apex critique.sh 307s here and OpenAI clients drop Authorization on that hop. */
export const DEFAULT_CRITIQUE_INFERENCE_ORIGIN = 'https://www.critique.sh'
export const DEFAULT_CRITIQUE_INFERENCE_BASE_URL = `${DEFAULT_CRITIQUE_INFERENCE_ORIGIN}/api/v1`

/** Send Bearer traffic to www. Apex → www is a cross-origin 307 that strips Authorization. */
export function canonicalizeCritiqueInferenceBaseUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '')
  try {
    const parsed = new URL(trimmed)
    if (parsed.hostname === 'critique.sh') parsed.hostname = 'www.critique.sh'
    return parsed.toString().replace(/\/+$/, '')
  } catch {
    return trimmed
  }
}

export function inferenceBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.CRITIQUE_INFERENCE_BASE_URL?.trim()
  return canonicalizeCritiqueInferenceBaseUrl(override || DEFAULT_CRITIQUE_INFERENCE_BASE_URL)
}
