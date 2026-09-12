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
import { critiqueInferencePiModels } from './critique-code-pi-providers.ts'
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
  type CritiqueCodeProviderRoute,
  type CritiqueCodeRuntimeConfig,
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

export function createLineSettingsUi(input: {
  write: (chunk: string) => void
  readLine: () => Promise<string | undefined>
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
    async prompt(title) {
      input.write(formatPromptPanel(title, color))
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
    return [
      { value: 'openrouter/deepseek/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash', description: 'OpenRouter default · native vision · 1M context' },
      { value: 'openrouter/deepseek/deepseek-v4-flash-0731', label: 'DeepSeek V4 Flash 0731' },
      { value: 'openrouter/deepseek/deepseek-v4-flash-vision-exp', label: 'DeepSeek V4 Flash Vision Exp' },
      { value: 'openrouter/moonshotai/kimi-k2.7-code', label: 'Kimi K2.7 Code' },
      { value: 'openrouter/anthropic/claude-sonnet-4.6', label: 'Claude Sonnet 4.6 via OpenRouter' },
      { value: 'openrouter/openai/gpt-5.4', label: 'GPT-5.4 via OpenRouter' },
    ]
  }
  if (route === 'anthropic') {
    return [
      { value: 'anthropic/claude-sonnet-4-6', label: 'Claude Sonnet 4.6' },
      { value: 'anthropic/claude-opus-4-6', label: 'Claude Opus 4.6' },
    ]
  }
  if (route === 'openai') {
    return [
      { value: 'openai/gpt-5.4', label: 'GPT-5.4' },
      { value: 'openai/gpt-5.4-mini', label: 'GPT-5.4 Mini' },
    ]
  }
  if (route === 'google') {
    return [
      { value: 'google/gemini-3.5-flash', label: 'Gemini 3.5 Flash' },
      { value: 'google/gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
      { value: 'google/gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
    ]
  }
  if (route === 'xai') {
    return [
      { value: 'xai/grok-4.3', label: 'Grok 4.3' },
      { value: 'xai/grok-4.5', label: 'Grok 4.5' },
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
      { value: 'deepseek/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash' },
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
  let screen: CritiqueCodeSettingsStart | 'custom-model' | 'key-entry' | 'custom-openai' = input.start ?? 'home'
  let keyKind: CritiqueCodeCredentialKind = 'openrouter'
  let modelRole: 'author' | 'review' = 'author'

  const persistSettings = async () => {
    const settings = settingsFromSelection({
      route,
      author,
      review,
      exec_approval: execApproval,
      ...(config.settings?.custom_openai ? { custom_openai: config.settings.custom_openai } : {}),
    })
    await saveCritiqueCodeRuntimeSettings({ home: config.home, settings })
    config = await loadCritiqueCodeRuntimeConfig(env)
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
      const value = await input.ui.prompt(`Paste ${CRITIQUE_CODE_CREDENTIAL_LABELS[keyKind]} API key (empty cancels)`)
      if (value) {
        config.auth = await saveCritiqueCodeCredential({ home: config.home, kind: keyKind, key: value, auth: config.auth })
        config = await loadCritiqueCodeRuntimeConfig(env)
        const mapped = providerRouteForCredentialKind(keyKind)
        if (mapped) {
          route = mapped
          author = defaultModelForRoute(route)
          review = [author]
          await persistSettings()
        }
        input.ui.note(`Saved ${CRITIQUE_CODE_CREDENTIAL_LABELS[keyKind]} key.`)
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
      const current = piModelId(modelRole === 'author' ? author : review[0] ?? author)
      const items: SettingsMenuItem[] = [
        ...modelsForRoute(route).map((item) => ({
          ...item,
          description: item.value === current || item.value === current.replace(/^critique\/critique\//, 'critique/')
            ? 'current'
            : item.description,
        })),
        { value: 'custom', label: 'Enter a model id' },
        { value: 'back', label: 'Back' },
      ]
      const choice = await input.ui.select(modelRole === 'author' ? 'Author model' : 'Review model', items)
      if (!choice || choice === 'back') {
        if (exitNested()) break
        screen = 'home'
        continue
      }
      if (choice === 'custom') { screen = 'custom-model'; continue }
      const parsed = parseCritiqueCodeModels(choice)[0]
      if (parsed) {
        if (modelRole === 'author') author = parsed
        else review = [parsed]
        await persistSettings()
        input.ui.note(`Using ${piModelId(parsed)}.`)
      }
      if (exitNested()) break
      screen = 'home'
      continue
    }
    if (screen === 'custom-model') {
      const value = await input.ui.prompt('Model id (provider/model or provider:family:model_id)')
      if (value) {
        try {
          const parsed = parseCritiqueCodeModels(value)[0]
          if (parsed) {
            if (modelRole === 'author') author = parsed
            else review = [parsed]
            await persistSettings()
            input.ui.note(`Using ${piModelId(parsed)}.`)
          }
        } catch (error) {
          input.ui.note(error instanceof Error ? error.message : String(error))
        }
      }
      screen = 'home'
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
      const key = await input.ui.prompt('API key')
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
      input.ui.note(`Custom endpoint ${name} saved.`)
      screen = 'home'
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
    for (const root of roots) {
      const candidate = join(root, 'node_modules/@earendil-works/pi-coding-agent/node_modules/@earendil-works/pi-tui/dist/index.js')
      if (!existsSync(candidate)) continue
      return await import(pathToFileURL(candidate).href) as PiTuiModule
    }
    throw error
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
      async prompt(title) {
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
    if (tui) return tui
  }
  return line
}
