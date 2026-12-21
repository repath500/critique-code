import type { CritiqueCodeSettingsStart } from './critique-code-settings-tui.ts'
import type { AuthorReviewMode } from './critique-code-review-checkpoint.ts'
import { tokenizeCliArgv } from './critique-code-cli-sidecar.ts'
import { parseThinkingLevel, type CritiqueCodeThinkingLevel } from './critique-code-thinking.ts'

export type AuthorVoiceMode = 'once' | 'on' | 'off'
export type AuthorReviewSeverity = 'all' | 'critical' | 'warnings'
export type AuthorWatchMode = 'on' | 'off'
export type AuthorStashAction = 'push' | 'pop'
export type AuthorFilesAction = 'show' | 'add' | 'remove' | 'clear'
export type AuthorThemeTarget = 'picker' | 'color' | 'layout'
export type AuthorGoalAction = 'show' | 'set' | 'edit' | 'pause' | 'resume' | 'clear' | 'status'

export type AuthorCommand =
  | { kind: 'palette' }
  | { kind: 'help' }
  | { kind: 'review'; mode: AuthorReviewMode; severity: AuthorReviewSeverity }
  | { kind: 'cli'; argv: string[] }
  | { kind: 'done' }
  | { kind: 'ship' }
  | { kind: 'repair' }
  | { kind: 'voice'; mode: AuthorVoiceMode }
  | { kind: 'settings'; start: CritiqueCodeSettingsStart }
  | { kind: 'skills' }
  | { kind: 'skill'; id: string }
  | { kind: 'thread'; action: 'new' | 'open' | 'resume' | 'fork'; id?: string }
  | { kind: 'exec_approval'; mode: 'always' | 'prompt' }
  | { kind: 'checkpoint'; label?: string }
  | { kind: 'rollback'; id?: string }
  | { kind: 'export'; format: 'markdown' | 'html' }
  | { kind: 'compact' }
  | { kind: 'explain'; id?: string }
  | { kind: 'dismiss'; id?: string; reason?: string }
  | { kind: 'watch'; mode: AuthorWatchMode }
  | { kind: 'compare' }
  | { kind: 'commit'; message?: string }
  | { kind: 'diff'; path?: string }
  | { kind: 'pr' }
  | { kind: 'prs' | 'stats'; json: boolean }
  | { kind: 'pr_work'; number: number }
  | { kind: 'branch'; name?: string; create?: boolean }
  | { kind: 'stash'; action: AuthorStashAction }
  | { kind: 'ask'; prompt?: string }
  | { kind: 'search'; query?: string }
  | { kind: 'files'; action: AuthorFilesAction; path?: string }
  | { kind: 'context' }
  | { kind: 'status' }
  | { kind: 'logs' }
  | { kind: 'cost' }
  | { kind: 'doctor' }
  | { kind: 'undo' }
  | { kind: 'repeat' }
  | { kind: 'theme'; target: AuthorThemeTarget; value?: string }
  | { kind: 'alias'; name?: string; expansion?: string }
  | { kind: 'chain'; lines: string[] }
  | { kind: 'thinking'; level: CritiqueCodeThinkingLevel }
  | { kind: 'goal'; action: AuthorGoalAction; objective?: string }
  | { kind: 'remote'; anywhere?: boolean; lan?: boolean }
  | { kind: 'site'; offerCode?: string }
  | { kind: 'slack' }
  | { kind: 'telegram' }
  | { kind: 'work_connections'; action: 'status' | 'doctor' | 'connect' | 'map' | 'activity' | 'linear_comment_preview' | 'linear_status_preview' | 'slack_post_preview' | 'sentry_issue' | 'vercel_deployment'; provider?: 'linear' | 'sentry' | 'vercel' | 'slack'; team?: string; destination?: string; body?: string; threadTs?: string; issueIdentifier?: string; channel?: string; stateName?: string }
  | { kind: 'exit' }
  | { kind: 'unsupported'; message: string }

export const AUTHOR_PALETTE_ITEMS = [
  { value: '/help', label: 'Help', description: 'What CritiqueCode can do, and this picker' },
  { value: '/voice', label: 'Voice', description: 'Talk to the author; Qwen3 ASR transcribes one prompt' },
  { value: '/voice on', label: 'Voice on', description: 'Keep listening after each reply' },
  { value: '/resume', label: 'Resume', description: 'Pick a recent session and jump back in' },
  { value: '/checkpoint', label: 'Checkpoint', description: 'Snapshot the working tree and conversation' },
  { value: '/rollback', label: 'Rollback', description: 'Restore a checkpoint if review or repair went sideways' },
  { value: '/fork', label: 'Fork', description: 'Branch this session to try another approach' },
  { value: '/export', label: 'Export', description: 'Dump transcript, diffs, and evidence to markdown' },
  { value: '/compact', label: 'Compact', description: 'Summarize older turns to reclaim context' },
  { value: '/goal', label: 'Goal', description: 'Show the durable objective and its review-gated state' },
  { value: '/goal <objective>', label: 'Set goal', description: 'Set one durable objective for this author session' },
  { value: '/goal pause', label: 'Pause goal', description: 'Keep the goal but stop injecting it into author turns' },
  { value: '/goal resume', label: 'Resume goal', description: 'Resume the durable objective in author turns' },
  { value: '/review', label: 'Review since', description: 'Evidence harness on changes since the last checkpoint' },
  { value: '/review all', label: 'Review all', description: 'Evidence harness on the current working tree' },
  { value: '/review critical', label: 'Review critical', description: 'Show critical and high findings from a since-review' },
  { value: '/review warnings', label: 'Review warnings', description: 'Show medium and low findings from a since-review' },
  { value: '/critique', label: 'Critique CLI', description: 'Spawn the installed critique sidecar (review --json by default)' },
  { value: '/critique finish', label: 'Critique CLI finish', description: 'Sidecar finish --repair pack --json; apply stays explicit' },
  { value: '/watch on', label: 'Watch', description: 'Review on file save; streaming findings while you type' },
  { value: '/compare', label: 'Compare models', description: 'Run the same review with two models and diff findings' },
  { value: '/explain', label: 'Explain', description: 'Deep-dive a finding: why it matters and the failure scenario' },
  { value: '/dismiss', label: 'Dismiss', description: 'Mark a finding false-positive or won\'t-fix so it stays gone' },
  { value: '/repair', label: 'Repair', description: 'Verified repair of promoted findings' },
  { value: '/ship', label: 'Ship', description: 'Review, then end if the controller allows' },
  { value: '/commit', label: 'Commit', description: 'Stage and commit from the diff plus review outcome' },
  { value: '/diff', label: 'Diff', description: 'Show staged and unstaged changes, optionally for one path' },
  { value: '/prs', label: 'PR queue', description: 'Your PRs and incoming review requests in this repository' },
  { value: '/stats', label: 'PR statistics', description: 'Review latency percentiles, PR size and overdue requests' },
  { value: '/pr', label: 'PR', description: 'Push and open a pull request with the review summary' },
  { value: '/branch', label: 'Branch', description: 'Create or switch git branches from the picker' },
  { value: '/stash', label: 'Stash', description: 'Stash the working tree, or restore the latest stash' },
  { value: '/ask', label: 'Ask', description: 'Q&A about the codebase without triggering a review' },
  { value: '/search', label: 'Search', description: 'Grep the project; hits can attach as review context' },
  { value: '/files', label: 'Files', description: 'Add or remove paths from the review scope' },
  { value: '/context', label: 'Context', description: 'Show loaded files, tokens used, and what was compacted' },
  { value: '/status', label: 'Status', description: 'Provider, model, spend, and working-tree health' },
  { value: '/logs', label: 'Logs', description: 'Tail evidence harness and tool-call activity' },
  { value: '/cost', label: 'Cost', description: 'Token usage per review and repair, by model' },
  { value: '/doctor', label: 'Doctor', description: 'Self-diagnostic before you file a bug' },
  { value: '/undo', label: 'Undo', description: 'Reverse the last agent file edit' },
  { value: '/repeat', label: 'Repeat', description: 'Re-run the last command' },
  { value: '/theme', label: 'Theme', description: 'Color and compact layout for this TUI' },
  { value: '/alias', label: 'Aliases', description: 'Bind shortcuts to command chains' },
  { value: '/remote', label: 'Remote', description: 'Attach critique.sh/connect via Critique Remote' },
  { value: '/connections', label: 'Connections', description: 'Show Linear, Sentry, Vercel, and Slack health for this repo' },
  { value: '/connect linear', label: 'Connect Linear', description: 'Sign in to Linear in the browser and resume this session' },
  { value: '/connect sentry', label: 'Connect Sentry', description: 'Sign in to Sentry in the browser and resume this session' },
  { value: '/connect vercel', label: 'Connect Vercel', description: 'Sign in to Vercel in the browser and resume this session' },
  { value: '/connections doctor', label: 'Connections doctor', description: 'Diagnose Linear, Sentry, or Vercel access, mapping, and a harmless read' },
  { value: '/slack', label: 'Slack', description: 'Attach Slack Socket Mode to this laptop session' },
  { value: '/telegram', label: 'Telegram', description: 'Attach a Telegram bot to this laptop session' },
  { value: '/login', label: 'Login', description: 'Connect Critique Inference in the browser' },
  { value: '/new', label: 'New session', description: 'Start a fresh author thread; earlier chats stay revisitable' },
  { value: '/always-approve', label: 'Always approve runs', description: 'critique_run proceeds without a prompt until /ask-approve' },
  { value: '/settings', label: 'Settings', description: 'Provider keys, route, models, and command approval' },
  { value: '/models', label: 'Models', description: 'Pick the author and review model' },
  { value: '/thinking medium', label: 'Thinking', description: 'Set model thinking: off, low, medium, high, extra high' },
  { value: '/keys', label: 'Keys', description: 'Store provider keys locally' },
  { value: '/skills', label: 'Skills', description: 'Built-in review skills plus Claude Code and other imports' },
  { value: '/done', label: 'Done', description: 'End after a review' },
  { value: '/exit', label: 'Exit', description: 'Leave the session' },
  { value: 'back', label: 'Cancel', description: 'Return to the prompt' },
] as const

export function formatAuthorHelp(): string {
  return [
    'CritiqueCode commands. Lines starting with / are never sent to the model.',
    '  /            pick a command or skill; keep typing to match spelling',
    '  /help        this list, then the picker',
    '  /voice       talk; Qwen3 ASR transcribes one prompt',
    '  /voice on    keep listening after each reply (empty clip returns to keyboard)',
    '  /voice off   stop listening',
    '  /resume      pick a recent session',
    '  /checkpoint  snapshot working tree + conversation',
    '  /rollback    restore a snapshot',
    '  /fork        branch this session',
    '  /export      markdown dump of transcript, diffs, findings',
    '  /compact     drop older prompts from the withheld transcript',
    '  /goal <objective>  set one durable objective; /goal shows its status',
    '  /goal edit|pause|resume|clear  control the durable objective',
    '  /review      evidence harness since the last checkpoint',
    '  /review all  evidence harness on the current tree',
    '  /review critical|warnings  triage findings after a since-review',
    '  /critique    spawn the Critique CLI sidecar (`critique review --json`)',
    '  /critique finish|findings|recheck|doctor   other allowlisted sidecar commands',
    '  /watch on    review on save',
    '  /compare     two review models, then diff findings',
    '  /explain     deep-dive a promoted finding',
    '  /dismiss     persist a false-positive / won\'t-fix',
    '  /repair      verified repair of promoted findings',
    '  /ship        review, then end if the controller allows',
    '  /commit      stage and commit',
    '  /diff [path] show staged and unstaged changes',
    '  /pr          push + gh pr create',
    '  /prs         your PRs and incoming reviews; /prs --json for structured output',
    '  /prs work <number>  address feedback on a PR already checked out at its current head',
    '  /stats       PR review and size percentiles; /stats --json for structured output',
    '  /branch      create or switch branches',
    '  /stash       stash or /stash pop',
    '  /ask         codebase Q&A, no review',
    '  /search      grep',
    '  /files       review scope',
    '  /context     tokens and loaded files',
    '  /status /logs /cost /doctor',
    '  /undo /repeat /theme /alias',
    '  /remote      attach critique.sh/connect (Critique Remote). /remote lan for Wi-Fi PIN',
    '  /connections status|doctor [linear|sentry|vercel]|connect linear|sentry|vercel|map linear TEAM|map sentry PROJECT|map vercel PROJECT|activity',
    '  /connections comment ISSUE text  preview a Linear comment (execute from CLI with --yes)',
    '  /connections slack-post CHANNEL text  preview a Slack post; optional thread:TS',
    '  /connect linear|sentry|vercel  sign in in the browser; this session stays alive',
    '  /connect     attach critique.sh/connect to this laptop (paste the website code)',
    '  /slack       attach Slack Socket Mode; DMs run on this laptop',
    '  /telegram    attach a Telegram bot; chats run on this laptop',
    '  /login       connect Critique Inference in the browser (no key paste)',
    '  /new         start a fresh author thread (earlier chats stay revisitable in the web UI)',
    '  /always-approve  let critique_run execute without asking each time',
    '  /ask-approve     prompt before each critique_run',
    '  /settings    keys, route, models, command approval',
    '  /models      pick models',
    '  /thinking    off | minimal | low | medium | high | xhigh',
    '  /keys        store BYOK keys (OpenAI, OpenRouter, …)',
    '  /skills      built-in code review plus imported Claude Code / Codex / Cursor skills',
    '  /done        end after a review',
    '  /exit        leave',
    'Named checks stay controller-owned. critique_task can fan out explore/general/implement workers. critique_run can execute a workspace command after approval; networked runs require an explicitly enforced sandbox and are disabled by default. critique_cli spawns the installed Critique CLI sidecar; that JSON is not Evidence. Promotion stays on /review and /ship.',
    '',
  ].join('\n')
}

function parseReview(lower: string): AuthorCommand | undefined {
  const slashed = lower.match(/^\/review(?:\s+(\S+))?(?:\s+(\S+))?$/)
  if (!slashed) return undefined
  const a = slashed[1] ?? ''
  const b = slashed[2] ?? ''
  const token = (value: string) => value === 'all' || value === 'uncommitted' || value === 'tree'
    ? 'all' as const
    : value === 'since' || value === ''
      ? 'since' as const
      : value === 'critical' || value === 'warnings'
        ? value
        : undefined
  const first = token(a)
  const second = token(b)
  if (a && first === undefined) {
    return {
      kind: 'unsupported',
      message: `/${a} review is not a git checkout. Use \`critique-code review --base <ref>\` for a base-branch harness run, or /review all for the current tree.`,
    }
  }
  const mode: AuthorReviewMode = first === 'all' || second === 'all' ? 'all' : 'since'
  const severity: AuthorReviewSeverity = first === 'critical' || second === 'critical'
    ? 'critical'
    : first === 'warnings' || second === 'warnings'
      ? 'warnings'
      : 'all'
  return { kind: 'review', mode, severity }
}

function parseCritique(trimmed: string): AuthorCommand {
  const rest = trimmed.replace(/^\/critique\s*/i, '').trim()
  if (!rest) return { kind: 'cli', argv: [] }
  try {
    return { kind: 'cli', argv: tokenizeCliArgv(rest) }
  } catch (error) {
    return {
      kind: 'unsupported',
      message: error instanceof Error ? error.message : String(error),
    }
  }
}

function parseFiles(trimmed: string, lower: string): AuthorCommand {
  if (lower === '/files') return { kind: 'files', action: 'show' }
  if (lower === '/files clear') return { kind: 'files', action: 'clear' }
  const add = trimmed.match(/^\/files\s+(add|remove)\s+(.+)$/i)
  if (add) {
    return {
      kind: 'files',
      action: add[1]!.toLowerCase() as AuthorFilesAction,
      path: add[2]!.trim(),
    }
  }
  const path = trimmed.replace(/^\/files\s+/i, '').trim()
  return { kind: 'files', action: 'add', path }
}

function parseAlias(trimmed: string): AuthorCommand {
  const rest = trimmed.replace(/^\/alias\s*/i, '').trim()
  if (!rest) return { kind: 'alias' }
  const eq = rest.match(/^([A-Za-z][\w-]*)=(.+)$/)
  if (!eq) return { kind: 'unsupported', message: 'Use /alias name=/review+/repair. Type /alias to list.' }
  return { kind: 'alias', name: eq[1], expansion: eq[2]!.trim() }
}

function parseGoal(trimmed: string): AuthorCommand {
  const rest = trimmed.replace(/^\/goal\s*/i, '').trim()
  if (!rest || rest === 'status') return { kind: 'goal', action: rest === 'status' ? 'status' : 'show' }
  if (rest === 'pause' || rest === 'resume' || rest === 'clear') return { kind: 'goal', action: rest }
  const edit = rest.match(/^edit\s+(.+)$/i)
  if (edit) return { kind: 'goal', action: 'edit', objective: edit[1]!.trim() }
  return { kind: 'goal', action: 'set', objective: rest }
}

function parseWorkConnections(lower: string, expanded: string): AuthorCommand | undefined {
  const providers = new Set(['linear', 'sentry', 'vercel', 'slack'])
  const providerOf = (value?: string) => (value && providers.has(value) ? value as 'linear' | 'sentry' | 'vercel' | 'slack' : undefined)
  if (lower === '/connect linear' || lower === '/connect sentry' || lower === '/connect vercel' || lower === '/connect slack') {
    return { kind: 'work_connections', action: 'connect', provider: providerOf(lower.slice('/connect '.length)) }
  }
  if (lower === '/connections' || lower === '/connections status') {
    return { kind: 'work_connections', action: 'status' }
  }
  if (lower === '/connections doctor' || lower.startsWith('/connections doctor ')) {
    return { kind: 'work_connections', action: 'doctor', provider: providerOf(lower.slice('/connections doctor'.length).trim()) ?? 'linear' }
  }
  if (lower === '/connections connect' || lower.startsWith('/connections connect ')) {
    return { kind: 'work_connections', action: 'connect', provider: providerOf(lower.slice('/connections connect'.length).trim()) ?? 'linear' }
  }
  if (lower.startsWith('/connections map ')) {
    const rest = expanded.slice('/connections map '.length).trim()
    const parts = rest.split(/\s+/)
    const provider = providerOf(parts[0]?.toLowerCase()) ?? 'linear'
    const team = parts[0]?.toLowerCase() === provider ? parts.slice(1).join(' ') : rest
    return { kind: 'work_connections', action: 'map', provider, ...(team ? { team } : {}) }
  }
  if (lower === '/connections activity') return { kind: 'work_connections', action: 'activity' }
  if (lower.startsWith('/connections sentry ')) {
    return { kind: 'work_connections', action: 'sentry_issue', provider: 'sentry', team: expanded.slice('/connections sentry '.length).trim() }
  }
  if (lower.startsWith('/connections vercel ')) {
    return { kind: 'work_connections', action: 'vercel_deployment', provider: 'vercel', team: expanded.slice('/connections vercel '.length).trim() }
  }
  if (lower.startsWith('/connections comment ')) {
    const rest = expanded.slice('/connections comment '.length).trim()
    const [issueIdentifier, ...bodyParts] = rest.split(/\s+/)
    const body = bodyParts.join(' ')
    return {
      kind: 'work_connections',
      action: 'linear_comment_preview',
      provider: 'linear',
      ...(issueIdentifier ? { issueIdentifier, destination: issueIdentifier } : {}),
      ...(body ? { body } : {}),
    }
  }
  if (lower.startsWith('/connections slack-post ')) {
    const rest = expanded.slice('/connections slack-post '.length).trim()
    const parts = rest.split(/\s+/)
    const channel = parts[0]
    let threadTs: string | undefined
    const bodyParts: string[] = []
    for (const part of parts.slice(1)) {
      if (part.toLowerCase().startsWith('thread:')) threadTs = part.slice('thread:'.length)
      else bodyParts.push(part)
    }
    const body = bodyParts.join(' ')
    return {
      kind: 'work_connections',
      action: 'slack_post_preview',
      provider: 'slack',
      ...(channel ? { channel, destination: channel } : {}),
      ...(body ? { body } : {}),
      ...(threadTs ? { threadTs } : {}),
    }
  }
  return undefined
}

function expandAliases(line: string, aliases: Record<string, string>): string {
  const trimmed = line.trim()
  if (!trimmed.startsWith('/')) return trimmed
  const key = trimmed.replace(/^\//, '').split(/\s/)[0]?.toLowerCase() ?? ''
  const expansion = aliases[key]
  if (!expansion) return trimmed
  const rest = trimmed.replace(/^\S+\s*/, '').trim()
  return rest ? `${expansion} ${rest}`.trim() : expansion
}

export function parseAuthorCommand(
  line: string,
  aliases: Record<string, string> = {},
): AuthorCommand | undefined {
  const trimmed = line.trim()
  if (!trimmed) return undefined
  // Only exact bare `exit`/`quit` are commands; every other unslashed line is
  // a natural-language prompt, never a command.
  const bareLower = trimmed.toLowerCase()
  if (bareLower === 'exit' || bareLower === 'quit') return { kind: 'exit' }
  if (!trimmed.startsWith('/')) return undefined
  const expanded = expandAliases(trimmed, aliases)
  if (expanded.includes('+') && expanded.startsWith('/')) {
    const parts = expanded.split('+').map((part) => part.trim()).filter(Boolean)
    if (parts.length > 1) {
      return { kind: 'chain', lines: parts.map((part) => part.startsWith('/') ? part : `/${part}`) }
    }
  }
  const lower = expanded.toLowerCase()
  if (lower === '/' || lower === '/commands') return { kind: 'palette' }
  if (lower === '/help') return { kind: 'help' }
  if (lower === '/exit' || lower === '/quit') return { kind: 'exit' }
  if (lower === '/done') return { kind: 'done' }
  if (lower === '/ship') return { kind: 'ship' }
  if (lower === '/repair') return { kind: 'repair' }
  if (lower === '/voice') return { kind: 'voice', mode: 'once' }
  if (lower === '/voice on') return { kind: 'voice', mode: 'on' }
  if (lower === '/voice off') return { kind: 'voice', mode: 'off' }
  if (lower === '/login') return { kind: 'settings', start: 'login' }
  if (lower === '/settings') return { kind: 'settings', start: 'home' }
  if (lower === '/keys') return { kind: 'settings', start: 'keys' }
  if (lower === '/models' || lower === '/model') {
    return { kind: 'settings', start: 'models' }
  }
  if (lower === '/thinking' || lower.startsWith('/thinking ')) {
    const rest = expanded.replace(/^\/thinking\s*/i, '').trim()
    const level = parseThinkingLevel(rest || 'medium')
    if (!level) {
      return { kind: 'unsupported', message: 'Use /thinking off|minimal|low|medium|high|xhigh' }
    }
    return { kind: 'thinking', level }
  }
  if (lower === '/goal' || lower.startsWith('/goal ')) return parseGoal(expanded)
  if (lower === '/skills' || lower === '/skill') return { kind: 'skills' }
  if (lower === '/new') return { kind: 'thread', action: 'new' }
  if (lower.startsWith('/new ')) {
    const id = expanded.slice(4).trim()
    return { kind: 'thread', action: 'new', ...(id ? { id } : {}) }
  }
  if (lower === '/resume') return { kind: 'thread', action: 'resume' }
  if (lower.startsWith('/resume ')) {
    return { kind: 'thread', action: 'open', id: expanded.slice(8).trim() }
  }
  if (lower === '/open' || lower === 'open') return { kind: 'thread', action: 'resume' }
  if (lower.startsWith('/open ')) {
    const id = expanded.slice(6).trim()
    if (!id) return { kind: 'unsupported', message: 'Use /open <session-id> to revisit a chat.' }
    return { kind: 'thread', action: 'open', id }
  }
  if (lower === '/fork' || lower === 'fork') return { kind: 'thread', action: 'fork' }
  if (lower === '/approval' || lower === '/exec') return { kind: 'settings', start: 'exec' }
  if (lower === '/always-approve' || lower === 'always-approve') return { kind: 'exec_approval', mode: 'always' }
  if (lower === '/ask-approve' || lower === 'ask-approve') return { kind: 'exec_approval', mode: 'prompt' }
  if (lower === 'review' || lower.startsWith('review ') || lower === '/review' || lower.startsWith('/review ')) {
    return parseReview(lower)
  }
  if (lower === '/critique' || lower.startsWith('/critique ')) {
    return parseCritique(expanded)
  }
  if (lower === '/checkpoint' || lower === 'checkpoint') return { kind: 'checkpoint' }
  if (lower.startsWith('/checkpoint ')) return { kind: 'checkpoint', label: expanded.slice(12).trim() }
  if (lower === '/rollback' || lower === 'rollback') return { kind: 'rollback' }
  if (lower.startsWith('/rollback ')) return { kind: 'rollback', id: expanded.slice(10).trim() }
  if (lower === '/export html' || lower === '/export --html') return { kind: 'export', format: 'html' }
  if (lower === '/export' || lower === 'export' || lower === '/export md') return { kind: 'export', format: 'markdown' }
  if (lower === '/compact' || lower === 'compact') return { kind: 'compact' }
  if (lower === '/explain' || lower === 'explain') return { kind: 'explain' }
  if (lower.startsWith('/explain ')) return { kind: 'explain', id: expanded.slice(9).trim() }
  if (lower === '/dismiss' || lower === 'dismiss' || lower === '/suppress') return { kind: 'dismiss' }
  if (lower.startsWith('/dismiss ') || lower.startsWith('/suppress ')) {
    const rest = expanded.replace(/^\/?(dismiss|suppress)\s+/i, '').trim()
    const [id, ...reason] = rest.split(/\s+/)
    return { kind: 'dismiss', id, ...(reason.length ? { reason: reason.join(' ') } : {}) }
  }
  if (lower === '/watch' || lower === '/watch on' || lower === 'watch on') return { kind: 'watch', mode: 'on' }
  if (lower === '/watch off' || lower === 'watch off') return { kind: 'watch', mode: 'off' }
  if (lower === '/compare' || lower === 'compare') return { kind: 'compare' }
  if (lower === '/commit' || lower === 'commit') return { kind: 'commit' }
  if (lower.startsWith('/commit ')) return { kind: 'commit', message: expanded.slice(8).trim() }
  if (lower === '/diff') return { kind: 'diff' }
  if (lower.startsWith('/diff ')) return { kind: 'diff', path: expanded.slice(6).trim() }
  if (/^\/prs work [1-9]\d{0,8}$/.test(lower)) return { kind: 'pr_work', number: Number(lower.split(' ')[2]) }
  if (/^\/(prs|stats)(?: --json)?$/.test(lower)) return { kind: lower.startsWith('/prs') ? 'prs' : 'stats', json: lower.endsWith(' --json') }
  if (lower === '/pr' || lower === 'pr') return { kind: 'pr' }
  if (lower === '/branch' || lower === 'branch') return { kind: 'branch' }
  if (lower.startsWith('/branch ')) {
    const name = expanded.slice(8).trim()
    return { kind: 'branch', name, create: true }
  }
  if (lower === '/stash pop' || lower === 'stash pop') return { kind: 'stash', action: 'pop' }
  if (lower === '/stash' || lower === 'stash') return { kind: 'stash', action: 'push' }
  if (lower === '/ask' || lower === 'ask') return { kind: 'ask' }
  if (lower.startsWith('/ask ')) return { kind: 'ask', prompt: expanded.slice(5).trim() }
  if (lower === '/search' || lower === 'search') return { kind: 'search' }
  if (lower.startsWith('/search ')) return { kind: 'search', query: expanded.slice(8).trim() }
  if (lower === '/files' || lower.startsWith('/files ') || lower === 'files' || lower.startsWith('files ')) {
    return parseFiles(expanded, lower)
  }
  if (lower === '/context' || lower === 'context') return { kind: 'context' }
  if (lower === '/status' || lower === 'status') return { kind: 'status' }
  if (lower === '/logs' || lower === 'logs') return { kind: 'logs' }
  if (lower === '/cost' || lower === 'cost') return { kind: 'cost' }
  if (lower === '/doctor' || lower === 'doctor') return { kind: 'doctor' }
  if (lower === '/undo' || lower === 'undo') return { kind: 'undo' }
  if (lower === '/repeat' || lower === 'repeat' || lower === '/!!') return { kind: 'repeat' }
  if (lower === '/theme' || lower === 'theme') return { kind: 'theme', target: 'picker' }
  if (lower === '/theme compact' || lower === '/layout compact') return { kind: 'theme', target: 'layout', value: 'compact' }
  if (lower === '/theme full' || lower === '/layout full') return { kind: 'theme', target: 'layout', value: 'full' }
  if (lower === '/theme color' || lower === '/theme on') return { kind: 'theme', target: 'color', value: 'on' }
  if (lower === '/theme mono' || lower === '/theme off') return { kind: 'theme', target: 'color', value: 'off' }
  if (lower === '/alias' || lower === 'alias') return { kind: 'alias' }
  if (lower.startsWith('/alias ')) return parseAlias(expanded)
  if (lower === '/remote' || lower === 'remote') return { kind: 'remote' }
  if (lower === '/remote anywhere' || lower === '/remote --anywhere') return { kind: 'remote', anywhere: true }
  if (lower === '/remote lan' || lower === '/remote --lan') return { kind: 'remote', lan: true }
  const workConnections = parseWorkConnections(lower, expanded)
  if (workConnections) return workConnections
  if (lower === '/connect' || lower === 'connect' || lower === '/site' || lower === 'site') return { kind: 'site' }
  if (lower.startsWith('/connect ')) return { kind: 'site', offerCode: expanded.slice(9).trim() }
  if (lower === '/slack' || lower === 'slack') return { kind: 'slack' }
  if (lower === '/telegram' || lower === 'telegram') return { kind: 'telegram' }
  if (trimmed.startsWith('/')) {
    return {
      kind: 'unsupported',
      message: `Unknown command ${trimmed.split(/\s/)[0]}. Type / to pick one, or /help.`,
    }
  }
  return undefined
}
