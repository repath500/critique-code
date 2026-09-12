import { spawn } from 'node:child_process'

import {
  inferenceBaseUrl,
  loadCritiqueCodeRuntimeConfig,
  saveCritiqueCodeCredential,
  saveCritiqueCodeRuntimeSettings,
  applyStoredCritiqueCodeCredentials,
} from './critique-code-runtime-config.ts'
import { modelFromInferenceSelection, piModelId, resolveHarnessModels, settingsFromSelection } from './critique-code-model-defaults.ts'

export function critiqueSiteOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const site = env.CRITIQUE_SITE_URL?.trim()
  if (site) return site.replace(/\/+$/, '')
  try {
    return new URL(inferenceBaseUrl(env)).origin
  } catch {
    return 'https://critique.sh'
  }
}

export type CritiqueCodeDeviceLoginIo = {
  note: (message: string) => void
  fetch?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  openUrl?: (url: string) => void
  signal?: AbortSignal
}

function defaultSleep(ms: number) {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms)
  })
}

function defaultOpenUrl(url: string) {
  try {
    spawn('open', [url], { stdio: 'ignore', detached: true }).unref()
  } catch {
    // The user can paste the verification URL.
  }
}

export async function beginCritiqueInferenceLogin(input: {
  home: string
  env?: NodeJS.ProcessEnv
  io: CritiqueCodeDeviceLoginIo
}): Promise<{
  verificationUri: string
  userCode: string
  finished: Promise<{ apiKey: string; verificationUri: string }>
}> {
  const env = input.env ?? process.env
  const origin = critiqueSiteOrigin(env)
  const fetchImpl = input.io.fetch ?? fetch
  const sleep = input.io.sleep ?? defaultSleep
  const started = await fetchImpl(`${origin}/api/new/v1/device/authorize`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'CritiqueCode' }),
    signal: input.io.signal,
  })
  const authorization = (await started.json().catch(() => null)) as {
    device_code?: string
    user_code?: string
    verification_uri_complete?: string
    interval?: number
    expires_in?: number
    message?: string
  } | null
  if (!started.ok || !authorization?.device_code || !authorization.user_code || !authorization.verification_uri_complete) {
    throw new Error(authorization?.message || 'Could not start Critique Inference browser sign-in.')
  }

  const verifyUrl = authorization.verification_uri_complete
  input.io.note(`Approve CritiqueCode on the website:\n  ${verifyUrl}\n  Code ${authorization.user_code}`)
  ;(input.io.openUrl ?? defaultOpenUrl)(verifyUrl)

  const intervalMs = Math.max(2, authorization.interval ?? 3) * 1_000
  const deadline = Date.now() + Math.max(30, authorization.expires_in ?? 600) * 1_000
  const deviceCode = authorization.device_code
  const finished = (async () => {
    while (Date.now() < deadline) {
      if (input.io.signal?.aborted) throw new Error('Browser sign-in cancelled.')
      await sleep(intervalMs)
      const polled = await fetchImpl(`${origin}/api/new/v1/device/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ device_code: deviceCode }),
        signal: input.io.signal,
      })
      const token = (await polled.json().catch(() => null)) as {
        status?: string
        api_key?: string
        apiKey?: string
        model?: string
      } | null
      if (token?.status === 'authorization_pending') continue
      if (token?.status === 'expired') throw new Error('The website approval code expired. Run /login again.')
      if (token?.status === 'denied') throw new Error('Website approval was denied.')
      const apiKey = token?.api_key?.trim() || token?.apiKey?.trim()
      if (token?.status === 'authorized' && apiKey) {
        const author = modelFromInferenceSelection(token.model)
        const existing = await loadCritiqueCodeRuntimeConfig({ ...env, CRITIQUE_CODE_HOME: input.home })
        const auth = await saveCritiqueCodeCredential({
          home: input.home,
          kind: 'critique',
          key: apiKey,
          auth: existing.auth,
        })
        applyStoredCritiqueCodeCredentials(env, auth)
        await saveCritiqueCodeRuntimeSettings({
          home: input.home,
          settings: settingsFromSelection({
            route: 'critique-inference',
            author,
            review: [author],
            ...(existing.settings?.exec_approval ? { exec_approval: existing.settings.exec_approval } : {}),
          }),
        })
        input.io.note(`Critique Inference is connected. Default model is ${piModelId(author)}. This machine is trusted until you remove the key with /keys.`)
        const { refreshCritiqueCodePiRuntimeAuth } = await import('./earendil-pi-driver.ts')
        await refreshCritiqueCodePiRuntimeAuth(env)
        return { apiKey, verificationUri: verifyUrl }
      }
    }
    throw new Error('Timed out waiting for website approval.')
  })()

  return {
    verificationUri: verifyUrl,
    userCode: authorization.user_code,
    finished,
  }
}

export async function connectCritiqueInference(input: {
  home: string
  env?: NodeJS.ProcessEnv
  io: CritiqueCodeDeviceLoginIo
}): Promise<{ apiKey: string; verificationUri: string }> {
  const started = await beginCritiqueInferenceLogin(input)
  return started.finished
}

export async function connectCritiqueInferenceFromEnv(input: {
  env?: NodeJS.ProcessEnv
  io: CritiqueCodeDeviceLoginIo
}) {
  const env = input.env ?? process.env
  const config = await loadCritiqueCodeRuntimeConfig(env)
  return connectCritiqueInference({ home: config.home, env, io: input.io })
}

/** True when the author kernel already has a model route (Inference or BYOK). */
export async function hasAuthorModelCredential(input: {
  env?: NodeJS.ProcessEnv
} = {}): Promise<boolean> {
  const env = input.env ?? process.env
  const config = await loadCritiqueCodeRuntimeConfig(env)
  const models = await resolveHarnessModels({ role: 'author', env, config })
  return models.length > 0
}

/**
 * Connect Critique Inference when no author model is configured.
 * Returns false when `defer` is set and login should happen in the web UI instead.
 */
export async function ensureCritiqueInferenceConnected(input: {
  env?: NodeJS.ProcessEnv
  io: CritiqueCodeDeviceLoginIo
  defer?: boolean
}): Promise<boolean> {
  const env = input.env ?? process.env
  if (await hasAuthorModelCredential({ env })) return true
  if (input.defer) return false
  await connectCritiqueInferenceFromEnv({ env, io: input.io })
  return true
}
