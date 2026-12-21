import {
  parseCritiqueCodeModels,
} from './critique-code-kernel.ts'
import {
  DEFAULT_INFERENCE_MODEL,
  defaultModelForRoute,
  piModelId,
  settingsFromSelection,
} from './critique-code-model-defaults.ts'
import { connectCritiqueInference } from './critique-code-device-login.ts'
import {
  CRITIQUE_CODE_PROVIDER_PRESETS,
  critiqueCodeOpenRouterMenuItems,
  critiqueInferencePiModels,
  fetchPersonalizedOpenRouterModels as fetchPersonalizedOpenRouterModelsFromCatalog,
  writeCritiqueCodePiModelsJson,
  type FetchPersonalizedOpenRouterModelsOptions,
} from './critique-code-pi-providers.ts'
import {
  CRITIQUE_CODE_CREDENTIAL_KINDS,
  CRITIQUE_CODE_CREDENTIAL_LABELS,
  CRITIQUE_CODE_PROVIDER_LABELS,
  CRITIQUE_CODE_PROVIDER_ROUTES,
  defaultCritiqueCodeRuntimeSettings,
  credentialKindForRoute,
  hasCredentialForRoute,
  loadCritiqueCodeRuntimeConfig,
  saveCritiqueCodeCredential,
  saveCritiqueCodeRuntimeSettings,
  providerRouteForCredentialKind,
  type CritiqueCodeCredentialKind,
  type CritiqueCodeProviderPresetSetting,
  type CritiqueCodeProviderRoute,
  type CritiqueCodeRuntimeConfig,
  type CritiqueCodeRuntimeSettings,
} from './critique-code-runtime-config.ts'
import { tryCreateArrowSettingsUi } from './critique-code-tui-select.ts'
import {
  SELECT_LIST_THEME,
  formatMenuPanel,
  formatNote,
  formatPromptPanel,
  numberedSelectItems,
  tuiColorEnabled,
} from './critique-code-tui-theme.ts'
import { formatUsdPerMtok } from '../inference/pricing-format.ts'
import { getInferenceModelRateCard } from '../inference/registry.ts'

export type SettingsMenuItem = {
  value: string
  label: string
  description?: string
  inputPrice?: string
  outputPrice?: string
  pricingNote?: string
}

export type CritiqueCodeSettingsUi = {
  select(title: string, items: readonly SettingsMenuItem[]): Promise<string | undefined>
  prompt(title: string, options?: { secret?: boolean }): Promise<string | undefined>
  note(message: string): void
}

export type CritiqueCodeSettingsStart = 'home' | 'keys' | 'models' | 'route' | 'login' | 'exec'

/** Minimal TTY stream surface needed for raw-mode masked secret entry. */
export type MaskedSecretStream = {
  isTTY?: boolean
  isRaw?: boolean
  setRawMode?(mode: boolean): void
  resume?(): void
  pause?(): void
  on?(event: 'data' | 'end' | 'close', listener: (chunk: Buffer | string) => void): unknown
  off?(event: 'data' | 'end' | 'close', listener: (chunk: Buffer | string) => void): unknown
  removeListener?(event: 'data' | 'end' | 'close', listener: (chunk: Buffer | string) => void): unknown
}

/**
 * Read one secret line from a TTY without echoing it: every typed or pasted
 * character is masked with `*`. Supports Backspace, Enter, Ctrl+C (cancel),
 * and Esc (cancel). Resolves `undefined` on cancel/EOF with no input.
 */
export async function readMaskedSecret(input: {
  stdin: MaskedSecretStream
  write: (chunk: string) => void
}): Promise<string | undefined> {
  const stdin = input.stdin
  if (typeof stdin.on !== 'function') return undefined
  const wasRaw = stdin.isRaw === true
  stdin.setRawMode?.(true)
  stdin.resume?.()
  return await new Promise<string | undefined>((resolve) => {
    let buf = ''
    let value = ''
    let done = false
    const restore = () => stdin.setRawMode?.(wasRaw)
    const cleanup = () => {
      stdin.off?.('data', onData)
      stdin.removeListener?.('data', onData)
      stdin.off?.('end', onEnd)
      stdin.removeListener?.('end', onEnd)
      stdin.off?.('close', onEnd)
      stdin.removeListener?.('close', onEnd)
      process.off('exit', restore)
      restore()
    }
    const finish = (result: string | undefined) => {
      if (done) return
      done = true
      cleanup()
      input.write('\r\n')
      resolve(result)
    }
    const onEnd = () => finish(value.length > 0 ? value : undefined)
    const onData = (chunk: Buffer | string) => {
      buf += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      while (buf.length > 0 && !done) {
        const first = buf[0]!
        if (first === '\x1b') {
          if (buf.startsWith('\x1b[')) {
            // CSI sequence (arrows etc.): consume through the final byte.
            let index = 2
            while (index < buf.length && buf[index]! >= '0' && buf[index]! <= '?') index += 1
            if (index >= buf.length) break
            buf = buf.slice(index + 1)
            continue
          }
          if (buf === '\x1b') {
            // Lone Esc cancels. A split escape sequence split across chunks
            // is vanishingly rare on a TTY; treat a leading ESC as cancel.
            finish(undefined)
            return
          }
          finish(undefined)
          return
        }
        buf = buf.slice(1)
        if (first === '\r' || first === '\n') {
          finish(value)
          return
        }
        if (first === '\x03') {
          finish(undefined)
          return
        }
        if (first === '\x7f' || first === '\x08') {
          if (value.length > 0) {
            value = value.slice(0, -1)
            input.write('\b \b')
          }
          continue
        }
        if (first < ' ') continue
        value += first
        input.write('*')
      }
    }
    stdin.on?.('data', onData)
    stdin.on?.('end', onEnd)
    stdin.on?.('close', onEnd)
    process.once('exit', restore)
  })
}

export function createLineSettingsUi(input: {
  write: (chunk: string) => void
  readLine: () => Promise<string | undefined>
  /** TTY stdin used for raw-mode masked secret entry when present. */
  stdin?: MaskedSecretStream
  /** Optional injected secret reader (tests / custom TUIs); wins over the TTY reader. */
  readSecret?: (title: string) => Promise<string | undefined>
  color?: boolean
}): CritiqueCodeSettingsUi {
  const color = input.color === true
  return {
    async select(title, items) {
      input.write(formatMenuPanel({ title, items, color }))
      const line = (await input.readLine())?.trim()
      if (!line) return undefined
      if (line === '0') {
        return items.find((item) => item.value === 'back' || item.value === 'done')?.value
      }
      const asNumber = Number(line)
      if (Number.isInteger(asNumber) && asNumber > 0) {
        const choices = items.filter((item) => item.value !== 'back' && item.value !== 'done')
        return choices[asNumber - 1]?.value
      }
      return items.find((item) => item.value === line || item.label.toLowerCase() === line.toLowerCase())?.value
    },
    async prompt(title, options) {
      input.write(formatPromptPanel(title, color, 72, options?.secret))
      if (options?.secret) {
        if (input.readSecret) {
          return (await input.readSecret(title))?.trim()
        }
        const stdin = input.stdin
        if (stdin?.isTTY === true && typeof stdin.on === 'function') {
          return (await readMaskedSecret({ stdin, write: input.write }))?.trim()
        }
      }
      return (await input.readLine())?.trim()
    },
    note(message) {
      input.write(formatNote(message, color))
    },
  }
}

export function modelsForRoute(route: CritiqueCodeProviderRoute): SettingsMenuItem[] {
  if (route === 'critique-inference') {
    return critiqueInferencePiModels().map((model) => {
      const publicId = model.id
      const rate = getInferenceModelRateCard(publicId)
      return {
        value: publicId.startsWith('critique/') ? publicId : `critique/${publicId}`,
        label: model.name,
        description: model.id,
        ...(rate ? {
          inputPrice: formatUsdPerMtok(rate.inputUsdPerMtok),
          outputPrice: formatUsdPerMtok(rate.outputUsdPerMtok),
          pricingNote: rate.trainingDiscountLabel ?? 'Critique Inference',
        } : {
          pricingNote: publicId.startsWith('critique/auto') ? 'Billed at the routed model' : 'Rate unavailable',
        }),
      }
    })
  }
  if (route === 'openrouter') {
    return critiqueCodeOpenRouterMenuItems()
  }
  if (route === 'anthropic') {
    return [
      { value: 'anthropic/claude-opus-5-5', label: 'Claude Opus 5.5' },
      { value: 'anthropic/claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
      { value: 'anthropic/claude-haiku-5-5', label: 'Claude Haiku 5.5' },
      { value: 'anthropic/claude-fable-5-2', label: 'Claude Fable 5.2' },
      { value: 'anthropic/claude-sonnet-4-6', label: 'Claude Sonnet 4.6' },
      { value: 'anthropic/claude-opus-4-6', label: 'Claude Opus 4.6' },
    ]
  }
  if (route === 'openai') {
    return [
      { value: 'openai/gpt-6.3-astra', label: 'GPT-6.3 Astra' },
      { value: 'openai/gpt-6.2-sol', label: 'GPT-6.2 Sol' },
      { value: 'openai/gpt-6.1-terra', label: 'GPT-6.1 Terra' },
      { value: 'openai/gpt-5.4', label: 'GPT-5.4' },
      { value: 'openai/gpt-5.4-mini', label: 'GPT-5.4 Mini' },
    ]
  }
  if (route === 'google') {
    return [
      { value: 'google/gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
      { value: 'google/gemini-4-neon', label: 'Gemini 4 Neon' },
      { value: 'google/gemini-helium', label: 'Gemini Helium' },
      { value: 'google/gemini-4-carbon', label: 'Gemini 4 Carbon' },
      { value: 'google/gemini-3.5-flash', label: 'Gemini 3.5 Flash' },
      { value: 'google/gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
      { value: 'google/gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
    ]
  }
  if (route === 'xai') {
    return [
      { value: 'xai/grok-4.7', label: 'Grok 4.7' },
      { value: 'xai/grok-4.5', label: 'Grok 4.5' },
      { value: 'xai/grok-4.3', label: 'Grok 4.3' },
      { value: 'xai/grok-build-0.1', label: 'Grok Build 0.1' },
    ]
  }
  if (route === 'groq') {
    return [
      { value: 'groq/openai/gpt-oss-120b', label: 'GPT OSS 120B' },
      { value: 'groq/qwen/qwen3.6-27b', label: 'Qwen 3.6 27B' },
      { value: 'groq/llama-3.3-70b-versatile', label: 'Llama 3.3 70B' },
    ]
  }
  if (route === 'deepseek') {
    return [
      { value: 'deepseek/deepseek-v4-flash', label: 'DeepSeek V4 Flash' },
      { value: 'deepseek/deepseek-v4.1-flash-1214', label: 'DeepSeek V4.1 Flash' },
    ]
  }
  if (route === 'llmgateway') {
    return [
      { value: 'llmgateway/gpt-5', label: 'GPT-5' },
      { value: 'llmgateway/gpt-4o', label: 'GPT-4o' },
      { value: 'llmgateway/claude-sonnet-4-5', label: 'Claude Sonnet 4.5' },
    ]
  }
  if (route === 'vercel-ai-gateway') {
    return [{ value: 'vercel-ai-gateway/openai/gpt-5.4', label: 'GPT-5.4' }]
  }
  return [{ value: 'custom-openai/default', label: 'Default custom model' }]
}

/**
 * Per-key OpenRouter menu items via Pi 1.10's `/models/user` personalization
 * (see `critique-code-pi-providers.ts`). Falls back to the static OpenRouter
 * list in `modelsForRoute('openrouter')` on any error, offline, or timeout.
 */
export async function fetchPersonalizedOpenRouterModels(
  apiKey: string,
  options?: FetchPersonalizedOpenRouterModelsOptions,
): Promise<SettingsMenuItem[]> {
  return fetchPersonalizedOpenRouterModelsFromCatalog(apiKey, options)
}

export async function runCritiqueCodeSettingsSession(input: {
  ui: CritiqueCodeSettingsUi
  env?: NodeJS.ProcessEnv
  start?: CritiqueCodeSettingsStart
}): Promise<CritiqueCodeRuntimeConfig> {
  const env = input.env ?? process.env
  let config = await loadCritiqueCodeRuntimeConfig(env)
  let route = config.settings?.route ?? 'critique-inference'
  let author = config.settings?.author_model ?? DEFAULT_INFERENCE_MODEL
  let review = config.settings?.review_models ?? [author]
  let execApproval = config.settings?.exec_approval ?? 'prompt'
  let screen: CritiqueCodeSettingsStart | 'custom-model' | 'key-entry' | 'custom-openai' | 'local-presets' = input.start ?? 'home'
  let keyKind: CritiqueCodeCredentialKind = 'openrouter'
  let modelRole: 'author' | 'review' = 'author'
  /** Working multi-selection for review models; undefined outside the review picker. */
  let reviewDraft: ReturnType<typeof parseCritiqueCodeModels> | undefined
  /** First pick replaces the saved review set; later picks toggle. */
  let reviewDraftTouched = false

  const persistSettings = async () => {
    const settings = settingsFromSelection({
      route,
      author,
      review,
      exec_approval: execApproval,
      ...(config.settings?.agent_mode ? { agent_mode: config.settings.agent_mode } : {}),
      ...(config.settings?.autonomy ? { autonomy: config.settings.autonomy } : {}),
      ...(config.settings?.custom_openai ? { custom_openai: config.settings.custom_openai } : {}),
      ...(config.settings?.custom_models ? { custom_models: config.settings.custom_models } : {}),
    })
    if (config.settings?.provider_presets?.length) {
      settings.provider_presets = config.settings.provider_presets
    }
    await saveCritiqueCodeRuntimeSettings({ home: config.home, settings })
    config = await loadCritiqueCodeRuntimeConfig(env)
  }

  /** Best-effort: push freshly saved keys onto any cached Pi ModelRuntime. */
  const refreshPiRuntimeAuth = async () => {
    try {
      const driver = await import('./earendil-pi-driver.ts') as {
        refreshCritiqueCodePiRuntimeAuth?: (env: NodeJS.ProcessEnv) => Promise<void>
      }
      await driver.refreshCritiqueCodePiRuntimeAuth?.(env)
    } catch {
      // Pi SDK may be absent (tests / non-Pi hosts); the next session picks keys up.
    }
  }

  /** Best-effort: rewrite models.json after endpoints/presets change. */
  const rewritePiModelsJson = async () => {
    try {
      await writeCritiqueCodePiModelsJson({ home: config.home, env, settings: config.settings })
    } catch {
      // Runtime rebuilds models.json on driver start; never fail settings on this.
    }
  }

  const exitNested = () => Boolean(input.start && input.start !== 'home')

  const homeItems = (): SettingsMenuItem[] => [
    { value: 'login', label: 'Connect Critique Inference', description: 'Approve on the website. No API key paste.' },
    { value: 'keys', label: 'Provider keys', description: config.credentials.length > 0 ? config.credentials.map((item) => `${CRITIQUE_CODE_CREDENTIAL_LABELS[item.kind]} ${item.hint}`).join(', ') : 'OpenAI, OpenRouter, and other BYOK keys' },
    { value: 'route', label: 'Default route', description: CRITIQUE_CODE_PROVIDER_LABELS[route] },
    { value: 'author', label: 'Author model', description: piModelId(author) },
    { value: 'review', label: 'Review model', description: review.map(piModelId).join(', ') },
    { value: 'custom-openai', label: 'Custom OpenAI-compatible endpoint', description: config.settings?.custom_openai?.base_url ?? 'unset' },
    { value: 'exec', label: 'Command approval', description: execApproval === 'always' ? 'Always approve critique_run' : 'Ask before each critique_run' },
    { value: 'local-presets', label: 'Local & custom endpoints (Ollama, LM Studio, Azure)', description: config.settings?.provider_presets?.length ? config.settings.provider_presets.map((preset) => `${preset.id}: ${preset.base_url ?? 'configured'}`).join(', ') : 'Ollama, LM Studio, Azure OpenAI' },
    { value: 'done', label: 'Done' },
  ]

  while (true) {
    if (screen === 'home') {
      const choice = await input.ui.select('CritiqueCode settings', homeItems())
      if (!choice || choice === 'done') break
      if (choice === 'login') { screen = 'login'; continue }
      if (choice === 'keys') { screen = 'keys'; continue }
      if (choice === 'route') { screen = 'route'; continue }
      if (choice === 'author') { screen = 'models'; modelRole = 'author'; continue }
      if (choice === 'review') { screen = 'models'; modelRole = 'review'; continue }
      if (choice === 'custom-openai') { screen = 'custom-openai'; continue }
      if (choice === 'exec') { screen = 'exec'; continue }
      if (choice === 'local-presets') { screen = 'local-presets'; continue }
      continue
    }
    if (screen === 'login') {
      try {
        await connectCritiqueInference({
          home: config.home,
          env,
          io: {
            note: (message) => input.ui.note(message),
          },
        })
        config = await loadCritiqueCodeRuntimeConfig(env)
        route = config.settings?.route ?? 'critique-inference'
        author = config.settings?.author_model ?? DEFAULT_INFERENCE_MODEL
        review = config.settings?.review_models ?? [author]
        execApproval = config.settings?.exec_approval ?? execApproval
        screen = 'models'
        modelRole = 'author'
      } catch (error) {
        input.ui.note(error instanceof Error ? error.message : String(error))
        if (exitNested()) break
        screen = 'home'
      }
      continue
    }
    if (screen === 'keys') {
      const items: SettingsMenuItem[] = [
        { value: 'login', label: 'Critique Inference (website)', description: 'Approve locally. No pasted crt_ key.' },
        ...CRITIQUE_CODE_CREDENTIAL_KINDS.map((kind) => {
          const current = config.credentials.find((item) => item.kind === kind)
          return {
            value: kind,
            label: CRITIQUE_CODE_CREDENTIAL_LABELS[kind],
            description: current ? `${current.source} ${current.hint}` : 'not set',
          }
        }),
        { value: 'back', label: 'Back' },
      ]
      const choice = await input.ui.select('Provider keys — stored under ~/.critique/code/auth.json', items)
      if (!choice || choice === 'back') {
        if (exitNested()) break
        screen = 'home'
        continue
      }
      if (choice === 'login') {
        screen = 'login'
        continue
      }
      if (CRITIQUE_CODE_CREDENTIAL_KINDS.includes(choice as CritiqueCodeCredentialKind)) {
        keyKind = choice as CritiqueCodeCredentialKind
        screen = 'key-entry'
      }
      continue
    }
    if (screen === 'key-entry') {
      const value = await input.ui.prompt(`Paste ${CRITIQUE_CODE_CREDENTIAL_LABELS[keyKind]} API key (empty cancels)`, { secret: true })
      if (value) {
        // Saving a secondary key must not clobber an already-configured route.
        const hadConfiguredRoute = Boolean(
          config.settings && hasCredentialForRoute(config.credentials, config.settings.route),
        )
        config.auth = await saveCritiqueCodeCredential({ home: config.home, kind: keyKind, key: value, auth: config.auth })
        config = await loadCritiqueCodeRuntimeConfig(env)
        const mapped = providerRouteForCredentialKind(keyKind)
        let switched = false
        if (mapped && !hadConfiguredRoute) {
          route = mapped
          author = defaultModelForRoute(route)
          review = [author]
          await persistSettings()
          switched = true
        }
        await refreshPiRuntimeAuth()
        await rewritePiModelsJson()
        input.ui.note(switched || !hadConfiguredRoute
          ? `Saved ${CRITIQUE_CODE_CREDENTIAL_LABELS[keyKind]} key.`
          : `Saved ${CRITIQUE_CODE_CREDENTIAL_LABELS[keyKind]} key. Route unchanged (${CRITIQUE_CODE_PROVIDER_LABELS[route]}).`)
      }
      if (input.start === 'keys') break
      screen = 'keys'
      continue
    }
    if (screen === 'route') {
      const items: SettingsMenuItem[] = [
        ...CRITIQUE_CODE_PROVIDER_ROUTES.map((item) => ({
          value: item,
          label: CRITIQUE_CODE_PROVIDER_LABELS[item],
          description: item === route ? 'current' : (config.credentials.some((credential) => credential.kind === item || providerRouteForCredentialKind(credential.kind) === item) ? 'connected' : 'needs a key'),
        })),
        { value: 'back', label: 'Back' },
      ]
      const choice = await input.ui.select('Default provider route', items)
      if (!choice || choice === 'back') {
        if (exitNested()) break
        screen = 'home'
        continue
      }
      if (CRITIQUE_CODE_PROVIDER_ROUTES.includes(choice as CritiqueCodeProviderRoute)) {
        const selectedRoute = choice as CritiqueCodeProviderRoute
        if (!hasCredentialForRoute(config.credentials, selectedRoute)) {
          if (selectedRoute === 'critique-inference') {
            input.ui.note('Connect Critique Inference before selecting this route.')
            screen = 'login'
          } else {
            keyKind = credentialKindForRoute(selectedRoute)
            input.ui.note(`Connect ${CRITIQUE_CODE_PROVIDER_LABELS[selectedRoute]} before selecting this route.`)
            screen = 'key-entry'
          }
          continue
        }
        route = selectedRoute
        author = defaultModelForRoute(route)
        review = [author]
        await persistSettings()
        input.ui.note(`Route set to ${CRITIQUE_CODE_PROVIDER_LABELS[route]}. Default model ${piModelId(author)}.`)
      }
      screen = 'home'
      continue
    }
    if (screen === 'models') {
      const isReview = modelRole === 'review'
      if (isReview && !reviewDraft) {
        reviewDraft = []
        reviewDraftTouched = false
      }
      const draft = isReview ? (reviewDraft ?? []) : []
      const currentIds = new Set(isReview
        ? (reviewDraftTouched ? draft : review).map((model) => piModelId(model))
        : [piModelId(author)])
      const isCurrent = (value: string) => currentIds.has(value)
        || [...currentIds].some((current) => value === current.replace(/^critique\/critique\//, 'critique/'))
      const items: SettingsMenuItem[] = [
        ...modelsForRoute(route).map((item) => ({
          ...item,
          description: isCurrent(item.value) ? 'current' : item.description,
        })),
        { value: 'custom', label: 'Enter a model id' },
        ...(isReview ? [{
          value: 'done',
          label: 'Done',
          description: reviewDraftTouched
            ? (draft.length > 0
              ? `review models: ${draft.map((model) => piModelId(model)).join(', ')}`
              : 'review models: author model')
            : `review models: ${review.map((model) => piModelId(model)).join(', ')}`,
        }] : []),
        { value: 'back', label: 'Back' },
      ]
      const choice = await input.ui.select(isReview ? 'Review model' : 'Author model', items)
      if (!choice || choice === 'back' || choice === 'done') {
        if (isReview && reviewDraft) {
          // Picks persist as they are made; Done/Back only closes the picker.
          // Untouched draft keeps the saved review models.
          if (reviewDraftTouched) {
            review = reviewDraft.length > 0 ? [...reviewDraft] : [author]
          }
          reviewDraft = undefined
          reviewDraftTouched = false
        }
        if (exitNested()) break
        screen = 'home'
        continue
      }
      if (choice === 'custom') { screen = 'custom-model'; continue }
      const parsed = parseCritiqueCodeModels(choice)[0]
      if (parsed) {
        if (!isReview) {
          author = parsed
          await persistSettings()
          input.ui.note(`Using ${piModelId(parsed)}.`)
          if (exitNested()) break
          screen = 'home'
          continue
        }
        let draftModels = reviewDraft ?? []
        if (!reviewDraftTouched) {
          draftModels = [parsed]
          reviewDraftTouched = true
        } else {
          const existing = draftModels.findIndex((model) => piModelId(model) === piModelId(parsed))
          if (existing >= 0) draftModels.splice(existing, 1)
          else draftModels.push(parsed)
        }
        reviewDraft = draftModels
        review = draftModels.length > 0 ? [...draftModels] : [author]
        await persistSettings()
        input.ui.note(draftModels.length > 0
          ? `Review models: ${draftModels.map((model) => piModelId(model)).join(', ')}. Pick more, or Done.`
          : 'Review models cleared; the author model will be used. Pick a model, or Done.')
        continue
      }
      if (!isReview) {
        if (exitNested()) break
        screen = 'home'
      }
      continue
    }
    if (screen === 'custom-model') {
      const value = await input.ui.prompt('Model id (provider/model or provider:family:model_id)')
      if (value) {
        try {
          const parsed = parseCritiqueCodeModels(value)[0]
          if (parsed) {
            if (modelRole === 'author') {
              author = parsed
              await persistSettings()
              input.ui.note(`Using ${piModelId(parsed)}.`)
            } else {
              let draftModels = reviewDraft ?? []
              if (!reviewDraftTouched) {
                draftModels = [parsed]
                reviewDraftTouched = true
              } else if (!draftModels.some((model) => piModelId(model) === piModelId(parsed))) {
                draftModels.push(parsed)
              }
              reviewDraft = draftModels
              review = draftModels.length > 0 ? [...draftModels] : [author]
              await persistSettings()
              input.ui.note(`Review models: ${draftModels.map((model) => piModelId(model)).join(', ')}. Pick more, or Done.`)
            }
          }
        } catch (error) {
          input.ui.note(error instanceof Error ? error.message : String(error))
        }
      }
      screen = modelRole === 'review' && reviewDraft ? 'models' : 'home'
      continue
    }
    if (screen === 'exec') {
      const choice = await input.ui.select('critique_run approval', [
        { value: 'prompt', label: 'Ask each time', description: execApproval === 'prompt' ? 'current' : 'Approve or deny every workspace command' },
        { value: 'always', label: 'Always approve', description: execApproval === 'always' ? 'current' : 'Runs proceed without a prompt. You can turn this off here or with /ask-approve.' },
        { value: 'back', label: 'Back' },
      ])
      if (choice === 'always' || choice === 'prompt') {
        execApproval = choice
        await persistSettings()
        input.ui.note(choice === 'always'
          ? 'Always approve is on. critique_run will execute without asking.'
          : 'Command approval is on. critique_run asks before it runs.')
      }
      if (exitNested()) break
      screen = 'home'
      continue
    }
    if (screen === 'custom-openai') {
      const base = await input.ui.prompt('OpenAI-compatible base URL (e.g. https://api.example.com/v1)')
      if (!base) { screen = 'home'; continue }
      const name = await input.ui.prompt('Name for this endpoint') || 'Custom OpenAI'
      const key = await input.ui.prompt('API key', { secret: true })
      config = {
        ...config,
        settings: defaultCritiqueCodeRuntimeSettings('custom-openai', {
          author: defaultModelForRoute('custom-openai'),
        }),
      }
      config.settings!.custom_openai = { id: 'custom-openai', name, base_url: base.replace(/\/+$/, '') }
      route = 'custom-openai'
      author = defaultModelForRoute('custom-openai')
      review = [author]
      if (key) {
        await saveCritiqueCodeCredential({ home: config.home, kind: 'custom-openai', key, auth: config.auth })
      }
      await persistSettings()
      await refreshPiRuntimeAuth()
      await rewritePiModelsJson()
      input.ui.note(`Custom endpoint ${name} saved.`)
      screen = 'home'
      continue
    }
    if (screen === 'local-presets') {
      const presetItems: SettingsMenuItem[] = [
        ...Object.values(CRITIQUE_CODE_PROVIDER_PRESETS).map((preset) => {
          const configured = config.settings?.provider_presets?.find((item) => item.id === preset.id)
          const fromEnv = preset.base_url_env.map((name) => env[name]?.trim()).find(Boolean)
          const resolved = configured?.base_url ?? fromEnv ?? preset.default_base_url
          return {
            value: preset.id,
            label: preset.name,
            description: resolved
              ? `${resolved} · models via ${preset.models_env}`
              : `set ${preset.base_url_env.join(' or ')} · models via ${preset.models_env}`,
          }
        }),
        { value: 'back', label: 'Back' },
      ]
      const choice = await input.ui.select('Local & custom endpoints (Ollama, LM Studio, Azure)', presetItems)
      if (!choice || choice === 'back') {
        if (exitNested()) break
        screen = 'home'
        continue
      }
      const preset = CRITIQUE_CODE_PROVIDER_PRESETS[choice as keyof typeof CRITIQUE_CODE_PROVIDER_PRESETS]
      if (!preset) { screen = 'local-presets'; continue }
      const existing = config.settings?.provider_presets?.find((item) => item.id === preset.id)
      const basePrompt = preset.default_base_url
        ? `Base URL for ${preset.name} (empty keeps ${existing?.base_url ?? preset.default_base_url})`
        : `Base URL for ${preset.name} (empty keeps ${existing?.base_url ?? 'unset'})`
      const baseInput = await input.ui.prompt(basePrompt)
      const modelsInput = await input.ui.prompt(`Models for ${preset.name}, comma-separated (empty keeps current)`)
      const baseUrl = baseInput || existing?.base_url
      const models = modelsInput
        ? [...new Set(modelsInput.split(',').map((model) => model.trim()).filter(Boolean))]
        : existing?.models
      if (!baseUrl && !models?.length) {
        input.ui.note(`${preset.name} needs a base URL${preset.id === 'azure-openai' ? ` (set ${preset.base_url_env.join(' or ')})` : ''} or a model list.`)
        continue
      }
      const entry: CritiqueCodeProviderPresetSetting = {
        id: preset.id,
        ...(baseUrl ? { base_url: baseUrl } : {}),
        ...(models?.length ? { models } : {}),
      }
      const currentSettings = config.settings
        ?? defaultCritiqueCodeRuntimeSettings(route, { author, review })
      const order = Object.keys(CRITIQUE_CODE_PROVIDER_PRESETS)
      const presets = [
        ...(currentSettings.provider_presets ?? []).filter((item) => item.id !== preset.id),
        entry,
      ].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
      const settings: CritiqueCodeRuntimeSettings = { ...currentSettings, provider_presets: presets }
      await saveCritiqueCodeRuntimeSettings({ home: config.home, settings })
      config = await loadCritiqueCodeRuntimeConfig(env)
      await rewritePiModelsJson()
      input.ui.note(`${preset.name} saved${baseUrl ? ` (${baseUrl})` : ''}.`)
      continue
    }
    break
  }

  return loadCritiqueCodeRuntimeConfig(env)
}

type PiTuiModule = {
  ProcessTerminal: new () => unknown
  TuiAltScreen?: new (terminal: unknown) => PiTuiScreen
  TuiMainScreen: new (terminal: unknown) => PiTuiScreen
  SelectList: new (items: SettingsMenuItem[], maxVisible: number, theme: typeof SELECT_LIST_THEME) => {
    onSelect?: (item: SettingsMenuItem) => void
    onCancel?: () => void
    handleInput?(data: string): void
  }
  Input: new () => {
    onSubmit?: (value: string) => void
    onEscape?: () => void
    focused: boolean
  }
  Text: new (text?: string, paddingX?: number, paddingY?: number) => unknown
  TruncatedText?: new (text: string, paddingX?: number, paddingY?: number) => unknown
  Container: new () => { addChild(component: unknown): void }
  VStack?: new (children?: unknown[], options?: { gap?: number }) => { addChild(component: unknown): void }
}

type PiTuiScreen = {
  addChild(component: unknown): void
  setFocus(component: unknown): void
  setLayoutRoot?(component: unknown): void
  addInputListener?(listener: (data: string) => { consume?: boolean } | undefined): () => void
  start(): void
  stop(): void
}

async function loadPiTui(): Promise<PiTuiModule> {
  try {
    const specifier: string = '@earendil-works/pi-tui'
    return await import(specifier) as PiTuiModule
  } catch (error) {
    const { existsSync } = await import('node:fs')
    const { dirname, join } = await import('node:path')
    const { fileURLToPath, pathToFileURL } = await import('node:url')
    const roots = [
      join(dirname(fileURLToPath(import.meta.url)), '../../packages/critique-code/.vendor'),
      join(dirname(fileURLToPath(import.meta.url)), '../../packages/critique-code'),
    ]
    // Pi 1.10 hoists pi-tui to `.vendor/node_modules/@earendil-works/pi-tui`;
    // the nested path is the pre-1.10 layout, kept only as a fallback.
    const candidates = [
      'node_modules/@earendil-works/pi-tui/dist/index.js',
      'node_modules/@earendil-works/pi-coding-agent/node_modules/@earendil-works/pi-tui/dist/index.js',
    ]
    for (const root of roots) {
      for (const rel of candidates) {
        const candidate = join(root, rel)
        if (!existsSync(candidate)) continue
        return await import(pathToFileURL(candidate).href) as PiTuiModule
      }
    }
    throw error
  }
}

const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif)$/i

/**
 * Read image file paths from the OS clipboard via Pi 1.10's native clipboard API when available.
 * Pi 1.6+ `Component.render()` / clipboard results are `readonly string[]`: `filter` below
 * copies into a fresh array and never mutates the array Pi returned.
 */
export async function readClipboardImagePaths(): Promise<string[]> {
  try {
    const tui = await loadPiTui() as unknown as {
      getNativeClipboard?: () => { getFilePaths?: () => Promise<readonly string[] | null | undefined> | readonly string[] | null | undefined } | undefined
    }
    const paths = await tui.getNativeClipboard?.()?.getFilePaths?.()
    if (!Array.isArray(paths)) return []
    return paths.filter((item): item is string => typeof item === 'string' && IMAGE_EXT_RE.test(item))
  } catch {
    return []
  }
}

function mountPiScreen(tuiMod: PiTuiModule, terminal: unknown): PiTuiScreen {
  if (typeof tuiMod.TuiAltScreen === 'function') {
    return new tuiMod.TuiAltScreen(terminal)
  }
  return new tuiMod.TuiMainScreen(terminal)
}

function attachRoot(tui: PiTuiScreen, tuiMod: PiTuiModule, header: string, body: unknown, footer: string): void {
  const head = tuiMod.TruncatedText
    ? new tuiMod.TruncatedText(header, 1, 0)
    : new tuiMod.Text(header, 1, 0)
  const foot = tuiMod.TruncatedText
    ? new tuiMod.TruncatedText(footer, 1, 0)
    : new tuiMod.Text(footer, 1, 0)
  if (typeof tuiMod.VStack === 'function') {
    const stack = new tuiMod.VStack([
      head,
      { component: body, grow: 1, minSize: 6 },
      foot,
    ], { gap: 0 })
    if (typeof tui.setLayoutRoot === 'function') tui.setLayoutRoot(stack)
    else tui.addChild(stack)
    return
  }
  const root = new tuiMod.Container()
  root.addChild(head)
  root.addChild(body)
  root.addChild(foot)
  if (typeof tui.setLayoutRoot === 'function') tui.setLayoutRoot(root)
  else tui.addChild(root)
}

export async function tryCreatePiTuiSettingsUi(): Promise<CritiqueCodeSettingsUi | undefined> {
  try {
    const tuiMod = await loadPiTui()
    return {
      async select(title, items) {
        const terminal = new tuiMod.ProcessTerminal()
        const tui = mountPiScreen(tuiMod, terminal)
        const decorated = numberedSelectItems(items)
        const list = new tuiMod.SelectList(decorated, Math.min(16, decorated.length + 2), SELECT_LIST_THEME)
        attachRoot(
          tui,
          tuiMod,
          `CRITIQUECODE  ${title.toUpperCase()}`,
          list,
          '↑↓ move   ⏎ select   0–9 jump   esc back',
        )
        tui.setFocus(list)
        return await new Promise<string | undefined>((resolve) => {
          const finish = (value: string | undefined) => {
            tui.stop()
            resolve(value)
          }
          list.onSelect = (item) => finish(item.value)
          list.onCancel = () => finish(undefined)
          tui.addInputListener?.((data) => {
            const key = data.replace(/\x1b\[[0-9;]*m/g, '').trim()
            if (key === '0') {
              finish(items.find((item) => item.value === 'back' || item.value === 'done')?.value)
              return { consume: true }
            }
            const asNumber = Number(key)
            if (!Number.isInteger(asNumber) || asNumber <= 0) return undefined
            const choices = items.filter((item) => item.value !== 'back' && item.value !== 'done')
            const picked = choices[asNumber - 1]
            if (!picked) return undefined
            finish(picked.value)
            return { consume: true }
          })
          tui.start()
        })
      },
      async prompt(title, options) {
        if (options?.secret && process.stdin.isTTY) {
          // Pi's Input echoes plaintext; read secrets with the masked TTY reader.
          process.stderr.write(formatPromptPanel(title, tuiColorEnabled({ tty: process.stderr.isTTY })))
          return (await readMaskedSecret({
            stdin: process.stdin as MaskedSecretStream,
            write: (chunk) => process.stderr.write(chunk),
          }))?.trim()
        }
        const terminal = new tuiMod.ProcessTerminal()
        const tui = mountPiScreen(tuiMod, terminal)
        const input = new tuiMod.Input()
        attachRoot(
          tui,
          tuiMod,
          `CRITIQUECODE  ${title.toUpperCase()}`,
          input,
          'enter submit   esc cancel   stored in ~/.critique/code/auth.json',
        )
        tui.setFocus(input)
        input.focused = true
        return await new Promise<string | undefined>((resolve) => {
          input.onSubmit = (value) => {
            tui.stop()
            resolve(value.trim())
          }
          input.onEscape = () => {
            tui.stop()
            resolve(undefined)
          }
          tui.start()
        })
      },
      note(message) {
        process.stderr.write(formatNote(message, tuiColorEnabled({ tty: process.stderr.isTTY })))
      },
    }
  } catch {
    return undefined
  }
}

export async function createInteractiveSettingsUi(input: {
  stdin: NodeJS.ReadableStream & { isTTY?: boolean; setRawMode?(mode: boolean): void }
  stderr: { write(chunk: string): void; isTTY?: boolean; columns?: number }
  lines?: AsyncIterable<string> | readonly string[]
}): Promise<CritiqueCodeSettingsUi> {
  const pending = input.lines
    ? (async function* () {
      for await (const line of input.lines as AsyncIterable<string>) yield line
    }())
    : undefined
  const readline = pending
    ? async () => {
      const next = await pending.next()
      return next.done ? undefined : next.value
    }
    : async () => {
      const { createInterface } = await import('node:readline')
      const rl = createInterface({ input: input.stdin, crlfDelay: Infinity })
      try {
        for await (const line of rl) return line
        return undefined
      } finally {
        rl.close()
      }
    }
  const line = createLineSettingsUi({
    write: (chunk) => input.stderr.write(chunk),
    readLine: readline,
    stdin: input.stdin,
    color: tuiColorEnabled({ tty: input.stdin.isTTY === true || input.stderr.isTTY === true }),
  })
  if (input.stdin.isTTY && !input.lines) {
    const arrows = tryCreateArrowSettingsUi({
      stdin: input.stdin,
      stderr: input.stderr,
      color: tuiColorEnabled({ tty: true }),
    })
    if (arrows) {
      return {
        select: (title, items) => arrows.select(title, items),
        prompt: line.prompt,
        note: line.note,
      }
    }
    const tui = await tryCreatePiTuiSettingsUi()
    if (tui) {
      return {
        select: (title, items) => tui.select(title, items),
        // line.prompt masks secrets on the injected stdin; Pi Input echoes them.
        prompt: (title, options) => (options?.secret ? line.prompt(title, options) : tui.prompt(title, options)),
        note: (message) => tui.note(message),
      }
    }
  }
  return line
}
