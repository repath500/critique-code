// Human-readable model and Inference errors, shared by the terminal UI and the
// browser UI. Kept dependency-free so the terminal never loads the web UI bundle.

function parseEmbeddedJsonObject(text: string): { message?: string; type?: string; code?: string } | null {
  const start = text.indexOf("{")
  const end = text.lastIndexOf("}")
  if (start < 0 || end <= start) return null
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>
    return {
      message: typeof parsed.message === "string" ? parsed.message : undefined,
      type: typeof parsed.type === "string" ? parsed.type : undefined,
      code: typeof parsed.code === "string" ? parsed.code : undefined,
    }
  } catch {
    return null
  }
}

export type HumanizeCritiqueCodeErrorOptions = {
  surface?: "cli" | "web"
  provider?: string
}

const BYOK_PROVIDERS = new Set([
  "openai",
  "anthropic",
  "openrouter",
  "google",
  "gemini",
  "xai",
  "groq",
  "mistral",
  "deepseek",
  "together",
  "fireworks",
  "cohere",
  "azure",
  "bedrock",
])

function isByokProvider(provider: string | undefined): boolean {
  if (!provider) return false
  const normalized = provider.trim().toLowerCase()
  if (!normalized || normalized.includes("critique")) return false
  const head = normalized.split("/")[0]?.trim() ?? ""
  return BYOK_PROVIDERS.has(head) || BYOK_PROVIDERS.has(normalized)
}

export function humanizeCritiqueCodeWebError(
  text: string,
  options?: HumanizeCritiqueCodeErrorOptions,
): string {
  const surface = options?.surface ?? "web"
  const byok = isByokProvider(options?.provider)
  const raw = text.replace(/\u001b\[[0-9;]*m/g, "").trim()
  const missing = raw.match(/No API key found for ([a-z0-9._-]+)/i)
  if (missing) {
    const provider = missing[1]?.replace(/\.+$/, "") || "this provider"
    if (surface === "cli") {
      return `No API key for ${provider}. Run /keys to store the ${provider} key, or /login to connect Critique Inference, then retry.`
    }
    return `No API key for ${provider}. Open Settings → Connections, add the provider key, then retry.`
  }
  if (!raw || /^session failed$/i.test(raw) || /^the model stopped with an error\.?$/i.test(raw)) {
    if (byok) {
      const provider = options?.provider?.trim() || "the provider"
      return surface === "cli"
        ? `The model call failed. Check the ${provider} key with /keys, then send the prompt again.`
        : `The model call failed. Check the ${provider} key in Settings → Connections, then send the prompt again.`
    }
    return 'The model call failed. If this machine already approved CritiqueCode, send the prompt again. Otherwise run /login once — the machine key is stored and reused.'
  }
  const embedded = parseEmbeddedJsonObject(raw)
  const detail = `${raw}\n${embedded?.message ?? ""}\n${embedded?.code ?? ""}\n${embedded?.type ?? ""}`
  if (/request cap reached/i.test(detail)) {
    return surface === "cli"
      ? "Inference's request limit was reached. Run /login to check your limits, or retry after the daily request cap resets."
      : "Inference's request limit was reached. Increase or remove the daily request cap in Account → Inference API, or retry after it resets."
  }
  if (/spend cap reached/i.test(detail)) {
    return surface === "cli"
      ? "Inference's spend limit was reached. Run /login to check your limits, or add credits and retry."
      : "Inference's spend limit was reached. Increase or remove the spend cap in Account → Inference API, or add credits and retry."
  }
  if (embedded?.code === "spend_cap") {
    return surface === "cli"
      ? "Inference rejected this request because an account limit was reached. Run /login to check your balance and limits, then retry."
      : "Inference rejected this request because an account limit was reached. Check your balance and limits in Account → Inference API, then retry."
  }
  if (/Inference API is disabled/i.test(detail)) {
    return surface === "cli"
      ? "Inference API is disabled on this account. Run /login, then enable it at https://critique.sh/settings/connections."
      : "Inference API is disabled on this account. Enable it at https://critique.sh/settings/connections."
  }
  if (/insufficient_quota|insufficient_credits/i.test(detail)) {
    return "Credits ran out. Add credits, then send the prompt again."
  }
  return raw
    .replace(/(?:file:\/\/)?\S+\.vendor\/node_modules\S+/g, "")
    .replace(/https?:\/\/\S+\/node_modules\/\S+/g, "")
    .replace(/\n[ \t]*\n[ \t]*\n+/g, "\n\n")
    .trim()
    .slice(0, 1_200)
}

export const humanizeCritiqueCodeError = humanizeCritiqueCodeWebError
