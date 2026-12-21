import { spawn as nodeSpawn, type SpawnOptions } from 'node:child_process'

/**
 * Cross-platform host primitives with injectable seams, so callers stop
 * hard-coding macOS `open` and POSIX process groups.
 */

export type HostPlatform = NodeJS.Platform

export type PlatformCommand = {
  command: string
  args: string[]
  /** Windows only: pass args to cmd.exe without Node's own quoting. */
  windowsVerbatimArguments?: boolean
}

type Spawner = (command: string, args: readonly string[], options: SpawnOptions) => {
  once?(event: 'error', listener: (error: Error) => void): unknown
  on?(event: 'error', listener: (error: Error) => void): unknown
  unref?(): void
}

/** Only web URLs are handed to the OS opener; anything else is refused. */
export function isOpenableUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

function escapeForCmd(value: string): string {
  // cmd.exe metacharacters are escaped with ^ so `&` in a query string does
  // not split the command line.
  return value.replace(/[\^&|<>()%!"]/g, (character) => `^${character}`)
}

export function buildOpenBrowserCommand(url: string, platform: HostPlatform = process.platform): PlatformCommand {
  if (!isOpenableUrl(url)) throw new Error('Only http(s) URLs can be opened in the browser.')
  if (platform === 'darwin') return { command: 'open', args: [url] }
  if (platform === 'win32') {
    return { command: 'cmd', args: ['/d', '/s', '/c', 'start', '""', '/b', escapeForCmd(url)], windowsVerbatimArguments: true }
  }
  return { command: 'xdg-open', args: [url] }
}

/**
 * Best-effort, detached browser open. Returns false when the URL is refused or
 * the opener could not be spawned; asynchronous spawn failures (for example a
 * missing `xdg-open`) are swallowed rather than crashing the process.
 */
export function openBrowser(url: string, options: {
  platform?: HostPlatform
  spawn?: Spawner
  onError?: (error: Error) => void
} = {}): boolean {
  let command: PlatformCommand
  try {
    command = buildOpenBrowserCommand(url, options.platform)
  } catch {
    return false
  }
  try {
    const child = (options.spawn ?? (nodeSpawn as unknown as Spawner))(command.command, command.args, {
      stdio: 'ignore',
      detached: true,
      windowsHide: true,
      ...(command.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    })
    const handler = (error: Error) => { options.onError?.(error) }
    if (child.once) child.once('error', handler)
    else child.on?.('error', handler)
    child.unref?.()
    return true
  } catch (error) {
    options.onError?.(error instanceof Error ? error : new Error(String(error)))
    return false
  }
}

export function buildKillProcessTreeCommand(pid: number, platform: HostPlatform = process.platform): PlatformCommand | undefined {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('A positive process id is required.')
  if (platform === 'win32') return { command: 'taskkill', args: ['/PID', String(pid), '/T', '/F'] }
  return undefined
}

export type KillProcessTreeOptions = {
  signal?: NodeJS.Signals
  platform?: HostPlatform
  /** Injectable `process.kill`. */
  kill?: (pid: number, signal?: NodeJS.Signals | number) => unknown
  spawn?: Spawner
}

/**
 * Terminate a process and its descendants. POSIX signals the process group
 * (`-pid`, requires the child to have been spawned detached) and falls back
 * to the single pid; Windows uses `taskkill /T /F`, which walks the tree.
 * Returns false when nothing could be signalled (usually: already exited).
 */
export function killProcessTree(pid: number, options: KillProcessTreeOptions = {}): boolean {
  const platform = options.platform ?? process.platform
  const kill = options.kill ?? ((target: number, signal?: NodeJS.Signals | number) => process.kill(target, signal))
  const signal = options.signal ?? 'SIGTERM'
  const windows = buildKillProcessTreeCommand(pid, platform)
  if (windows) {
    try {
      const child = (options.spawn ?? (nodeSpawn as unknown as Spawner))(windows.command, windows.args, { stdio: 'ignore', windowsHide: true })
      const fallback = () => { try { kill(pid, signal) } catch { /* already gone */ } }
      if (child.once) child.once('error', fallback)
      else child.on?.('error', fallback)
      return true
    } catch {
      try { kill(pid, signal); return true } catch { return false }
    }
  }
  try {
    kill(-pid, signal)
    return true
  } catch {
    try {
      kill(pid, signal)
      return true
    } catch {
      return false
    }
  }
}
