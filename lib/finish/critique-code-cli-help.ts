// Help, version, and "did you mean" text for the `critique-code` binary.
//
// This module must stay dependency-free: the CLI entry loads it before any
// command module so `--version` and `help` return without paying for the
// harness, the author session, or the web UI.

export const CRITIQUE_CODE_COMMANDS = [
  'chat', 'review', 'repair', 'author', 'web', 'remote', 'connect', 'slack', 'telegram',
  'login', 'settings', 'keys', 'models', 'critique', 'capabilities', 'cache', 'connections',
  'skills', 'import-skills', 'completion', 'help', 'version',
] as const

export type CritiqueCodeCommandName = (typeof CRITIQUE_CODE_COMMANDS)[number]

type CommandHelp = {
  usage: string[]
  summary: string
  details?: string[]
  options?: Array<[flag: string, description: string]>
  examples?: string[]
}

const MODEL_OPTION: [string, string] = ['--models <list>', 'Specialist models: provider/model or provider:family:model_id, comma-separated']
const CWD_OPTION: [string, string] = ['--cwd <dir>', 'Repository to work in (default: current directory)']
const STORE_OPTION: [string, string] = ['--store <dir>', 'Where review runs and sessions are stored (default: ~/.critique/code)']
const JSON_OPTION: [string, string] = ['--json', 'Print the machine-readable JSON envelope on stdout']

const COMMAND_HELP: Record<string, CommandHelp> = {
  chat: {
    usage: ['critique-code [chat] [--intent <text>] [--new] [--models ...] [--voice] [--json]'],
    summary: 'Start an interactive author session. The author implements; the controller forces review + verified repair.',
    details: [
      'Type / for commands or @ for tracked files. Use ↑↓ and Tab to complete. Ctrl+J adds a line.',
      'Ctrl+R searches prompt history. Enter loads a result for editing.',
      'During an author turn, Enter queues, Ctrl+B recalls a queued prompt and Ctrl+G steers.',
      'Esc closes suggestions or stops a turn. Ctrl+C twice on an empty prompt exits.',
      'Set CRITIQUE_CODE_TUI=plain for the basic line editor.',
      'End a line with \\ to keep typing on the next line. Pasted multi-line text is sent as one prompt.',
      'Prompt history is kept in ~/.critique/code/history across sessions.',
      'The last session for this repository resumes automatically when the working tree still matches.',
    ],
    options: [
      ['--intent <text>', 'Seed the session with a task (also: critique-code LIN-482)'],
      ['--new', 'Start a fresh session instead of resuming the last one for this repository'],
      MODEL_OPTION, CWD_OPTION, STORE_OPTION,
      ['--voice', 'Start in voice mode (Qwen3 ASR, bundled ffmpeg)'],
      JSON_OPTION,
    ],
    examples: ['critique-code', 'critique-code --intent "add retry to the upload client"', 'critique-code LIN-482'],
  },
  review: {
    usage: ['critique-code review [--depth quick|standard|paranoid] [--focus general,security] [--base <ref>] [--fail-on <severity>] [--format text|json|markdown]'],
    summary: 'Run the evidence harness on the working tree (read-only). Findings are promoted only with Evidence.',
    details: [
      'In a terminal the report is printed for humans; when stdout is piped it is the JSON Outcome envelope.',
      'none_promoted is not a correctness proof.',
    ],
    options: [
      ['--depth <depth>', 'quick, standard, or paranoid'],
      ['--focus <list>', 'general, stress, security, performance, reliability'],
      ['--base <ref>', 'Review changes since this git ref'],
      ['--intent <text>', 'What the change is supposed to do'],
      ['--fail-on <severity>', 'Exit 1 when a promoted finding is at or above critical|high|medium|low (CI gate)'],
      ['--format <format>', 'text, json, or markdown (markdown suits $GITHUB_STEP_SUMMARY)'],
      MODEL_OPTION, CWD_OPTION, STORE_OPTION, JSON_OPTION,
    ],
    examples: [
      'critique-code review --depth quick',
      'critique-code review --base origin/main --fail-on high',
      'critique-code review --format markdown >> "$GITHUB_STEP_SUMMARY"',
    ],
  },
  repair: {
    usage: ['critique-code repair <review-run-id> [--models ...] [--cwd <dir>] [--store <dir>]'],
    summary: 'Run the Repair Portfolio on promoted findings from a stored review run.',
    options: [MODEL_OPTION, CWD_OPTION, STORE_OPTION, ['--format <format>', 'text or json'], JSON_OPTION],
    examples: ['critique-code repair review_3f9a…'],
  },
  author: {
    usage: ['critique-code author --headless --task <task.json> [--result <result.json>] [--cwd <dir>]'],
    summary: 'Run one author task without a terminal and write the result artifact.',
  },
  web: {
    usage: ['critique-code web [--port <n>] [--cwd <dir>] [--store <dir>] [--models ...]'],
    summary: 'Serve the loopback browser UI on 127.0.0.1. The author kernel still runs in this process.',
    options: [['--port <n>', 'Port to bind (0 picks a free one)'], MODEL_OPTION, CWD_OPTION, STORE_OPTION],
  },
  remote: {
    usage: ['critique-code remote [--lan] [--anywhere] [--slack] [--telegram] [--port <n>]'],
    summary: 'Attach Critique Remote: this laptop stays the agent, critique.sh/connect is the remote.',
    details: [
      'Browser sign-in runs in this terminal when needed; on --lan you can also approve from the phone with /login.',
    ],
    options: [
      ['--lan', 'Same-Wi-Fi PIN pairing instead of the cloud relay'],
      ['--anywhere', 'Expose through your cloudflared/ngrok tunnel'],
      ['--slack, --telegram', 'Also attach those bots'],
    ],
  },
  connect: {
    usage: ['critique-code connect [CODE] [--port <n>] [--cwd <dir>]'],
    summary: 'Register this PC on critique.sh/connect. The website is a remote; the kernel stays here.',
  },
  slack: { usage: ['critique-code slack [--port <n>] [--cwd <dir>]'], summary: 'Open an outbound Slack bot so you can DM the agent. The kernel stays here.' },
  telegram: { usage: ['critique-code telegram [--port <n>] [--cwd <dir>]'], summary: 'Open an outbound Telegram bot so you can DM the agent. The kernel stays here.' },
  login: { usage: ['critique-code login'], summary: 'Connect Critique Inference in the browser (no key paste).' },
  settings: { usage: ['critique-code settings'], summary: 'TUI for provider keys, route, and models.' },
  keys: { usage: ['critique-code keys'], summary: 'Store OpenAI, OpenRouter, Anthropic, or other BYOK keys in ~/.critique/code/auth.json.' },
  models: { usage: ['critique-code models'], summary: 'Pick the author and review models.' },
  critique: {
    usage: ['critique-code critique [sidecar argv...] [--cwd <dir>]'],
    summary: 'Spawn the installed Critique CLI sidecar (`critique`). Optional; not a substitute for /review.',
  },
  capabilities: { usage: ['critique-code capabilities [--cwd <dir>] [--json]'], summary: 'Show the checks and tools discovered in this repository.' },
  cache: {
    usage: ['critique-code cache [status] [--json]', 'critique-code cache clear [index|git] [--json]'],
    summary: 'Show or clear the opt-in local caches that speed up new sessions and reviews.',
    details: [
      'CRITIQUE_CODE_INDEX_CACHE=on keeps parsed symbol and import records between sessions, so a new session only re-parses changed files.',
      'CRITIQUE_CODE_GIT_CACHE=on keeps committed history between reviews and repairs, so each run skips copying the repository.',
      'Both are off by default. Every workspace stays temporary either way; clearing skips anything a running session is using.',
      'The Git cache can keep committed history after a branch or checkout is deleted. Leave it off for sensitive projects.',
    ],
  },
  connections: {
    usage: [
      'critique-code connections [status | activity | [search terms]]',
      'critique-code connections doctor [linear|sentry|vercel]',
      'critique-code connections connect linear|sentry|vercel',
      'critique-code connections map linear --team ENG [--repository owner/name]',
      'critique-code connections map sentry PROJECT [--repository owner/name]',
      'critique-code connections map vercel PROJECT [--repository owner/name]',
      'critique-code connections comment ISSUE "text" [--yes]',
      'critique-code connections set-status ISSUE STATE [--yes]',
      'critique-code connections slack-post CHANNEL "text" [--thread-ts TS] [--yes]',
      'critique-code connections preview slack_post|linear_comment|linear_status',
      'critique-code connections execute slack_post|linear_comment|linear_status --preview-hash HASH --yes',
    ],
    summary: 'Linear, Sentry, Vercel, and Slack for this repository. Writes preview first and need --yes.',
  },
  skills: { usage: ['critique-code skills [--cwd <dir>]'], summary: 'List author skills: built-in code-review plus Claude Code, Codex, Cursor, and OpenCode imports.' },
  'import-skills': { usage: ['critique-code import-skills [--cwd <dir>]'], summary: 'Copy discovered SKILL.md folders into ~/.critique/code/skills.' },
  completion: {
    usage: ['critique-code completion bash|zsh|fish'],
    summary: 'Print a shell completion script.',
    examples: [
      'critique-code completion zsh > "${fpath[1]}/_critique-code"',
      'critique-code completion bash >> ~/.bashrc',
      'critique-code completion fish > ~/.config/fish/completions/critique-code.fish',
    ],
  },
  help: { usage: ['critique-code help [command]'], summary: 'Show help for critique-code or one command.' },
  version: { usage: ['critique-code --version'], summary: 'Print the installed version.' },
}

const SESSION_COMMANDS = `Session commands (inside critique-code):
  / or /help        Command picker (slash lines are never sent to the model)
  /review [since]   Evidence harness on changes since the last review checkpoint
  /review all       Evidence harness on the current working tree even if unchanged
  /review critical  Since-review, then show critical and high findings
  /repair           Verified repair of promoted findings (not auto-applied chatter)
  /ship             Review, then end if the controller allows
  /critique         Spawn the Critique CLI sidecar (\`critique review --json\`)
  /checkpoint       Snapshot working tree + conversation; /rollback restores
  /status /doctor   Session health and self-diagnostic
  /dismiss          Persist a false-positive so it stays gone
  /watch on         Review on file save
  /voice [on]       Talk; Qwen3 ASR transcribes a prompt (bundled ffmpeg)
  /remote           Attach critique.sh/connect to this laptop (Critique Remote)
  /connect [CODE]   Attach critique.sh/connect to this laptop
  /connect linear   Sign in to Linear in the browser; this session stays alive
  /connect sentry   Sign in to Sentry in the browser; this session stays alive
  /connect vercel   Sign in to Vercel in the browser; this session stays alive
  /connections      Show Linear, Sentry, Vercel, and Slack health for this repo
  /slack /telegram  Attach a bot to this session
  /login            Connect Critique Inference in the browser (no key paste)
  /settings         TUI for provider keys, route, and models
  /models /keys     Pick the author/review model, or store BYOK keys
  /skills           Built-in code review plus Claude Code / Codex / Cursor imports
  /done /exit       End after a review, or leave now
`

const OVERVIEW_COMMANDS: Array<[string, string]> = [
  ['critique-code', 'Interactive author session (same as `chat`)'],
  ['review', 'Evidence harness on the working tree; human report in a terminal'],
  ['repair <run-id>', 'Verified repair of a stored review run'],
  ['web', 'Loopback browser UI on 127.0.0.1'],
  ['remote | connect', 'Drive this laptop from critique.sh/connect'],
  ['slack | telegram', 'DM the agent from those apps'],
  ['login | settings | keys | models', 'Credentials, route, and models'],
  ['capabilities', 'Checks and tools discovered in this repository'],
  ['cache', 'Show or clear the opt-in local caches'],
  ['connections', 'Linear, Sentry, Vercel, and Slack'],
  ['skills | import-skills', 'Author skills'],
  ['critique', 'Spawn the Critique CLI sidecar'],
  ['author --headless', 'One task, no terminal; writes a result artifact'],
  ['completion <shell>', 'Shell completion for bash, zsh, or fish'],
]

function table(rows: Array<[string, string]>, indent = 2): string {
  const width = Math.min(34, Math.max(...rows.map(([left]) => left.length)) + 2)
  return rows.map(([left, right]) => `${' '.repeat(indent)}${left.padEnd(width)}${right}`).join('\n')
}

export function critiqueCodeHelpText(version: string): string {
  return `critique-code ${version} — CritiqueCode author agent

Implement with any model, then the controller forces evidence review and
verified repair before the work is done.

This is not the Critique CLI (\`critique\`). That sidecar stays on its own
package and binary (\`@critiquedotsh/cli\`). CritiqueCode is \`@critiquedotsh/harness\`.
From a session, \`/critique\` and \`critique_cli\` spawn the installed \`critique\`
binary. That is optional sidecar review, not a substitute for \`/review\`.

Usage:
  critique-code [command] [options]
  critique-code help <command>      Details and examples for one command

Commands:
${table(OVERVIEW_COMMANDS)}

Examples:
  critique-code review --base origin/main --fail-on high
  critique-code remote --lan                   Pair a phone on the same Wi-Fi
  critique-code connect ABCD-1234              Claim a critique.sh/connect offer
  critique-code connections map sentry PROJECT --repository owner/name
  critique-code critique review --json         Spawn the Critique CLI sidecar

Common options:
${table([
    ['--cwd <dir>', 'Repository to work in'],
    ['--models <list>', 'provider/model or provider:family:model_id, comma-separated'],
    ['--store <dir>', 'Run and session store (default: ~/.critique/code)'],
    ['--json', 'Machine-readable JSON envelope on stdout'],
    ['-h, --help', 'Help; -v, --version prints the version'],
  ])}

${SESSION_COMMANDS}
Models and keys:
  Default route is Critique Inference (critique/auto) after website approval or a crt_ / CRITIQUE_API_KEY.
  Connect several BYOK providers with /keys or Settings → Connections, then switch routes without pasting keys again.
  OpenRouter default is deepseek/deepseek-v4.1-flash.
  Direct routes: OpenRouter, Anthropic, OpenAI, Google Gemini, xAI, Groq, DeepSeek, LLM Gateway,
  Vercel AI Gateway, and custom OpenAI-compatible endpoints.
  Environment keys are detected: OPENROUTER_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY,
  GOOGLE_API_KEY, XAI_API_KEY, GROQ_API_KEY, DEEPSEEK_API_KEY, AI_GATEWAY_API_KEY, LLM_GATEWAY_API_KEY,
  or CUSTOM_OPENAI_API_KEY. Stored keys live in ~/.critique/code/auth.json, not the repository.
  Specialist models may also be set with CRITIQUE_CODE_MODELS or --models.

Runtime:
  Live Pi uses the open-source Pi coding agent library (@earendil-works/pi-coding-agent) from
  earendil-works. CritiqueCode imports that library instead of spawning \`pi\`.
  Set CRITIQUE_CODE_PI_DRIVER=off to disable. If the package is not in this workspace's pnpm store,
  install it with \`npm install --prefix packages/critique-code/.vendor\`.
  Project REVIEW_GUIDELINES.md is loaded as a review constraint, not as a Pi extension.
  Author skills: built-in code-review, plus SKILL.md folders from Claude Code, Codex, Cursor,
  OpenCode, and ~/.critique/code/skills.

Output:
  Interactive TTY author sessions keep stdout quiet; pass --json for the session envelope.
  \`review\`, \`repair\`, and \`capabilities\` print a human report in a terminal and JSON when piped.
  Live chrome goes to stderr. none_promoted is not a correctness proof.

Exit codes:
  0 ok · 1 findings at or above --fail-on · 2 usage · 3 kernel_required · 4 blocked/partial
  5 infrastructure_error/failed review
`
}

export function critiqueCodeCommandHelp(command: string, version: string): string | undefined {
  const help = COMMAND_HELP[command]
  if (!help) return undefined
  const lines = [`critique-code ${command} — ${help.summary}`, '', 'Usage:', ...help.usage.map((line) => `  ${line}`)]
  if (help.details?.length) lines.push('', ...help.details)
  if (help.options?.length) lines.push('', 'Options:', table(help.options))
  if (help.examples?.length) lines.push('', 'Examples:', ...help.examples.map((line) => `  ${line}`))
  lines.push('', `critique-code ${version} · critique-code help for every command`, '')
  return lines.join('\n')
}

function editDistance(left: string, right: string): number {
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index)
  for (let i = 1; i <= left.length; i += 1) {
    let diagonal = previous[0]!
    previous[0] = i
    for (let j = 1; j <= right.length; j += 1) {
      const above = previous[j]!
      previous[j] = Math.min(above + 1, previous[j - 1]! + 1, diagonal + (left[i - 1] === right[j - 1] ? 0 : 1))
      diagonal = above
    }
  }
  return previous[right.length]!
}

/** Closest known command for a typo, or undefined when nothing is plausibly meant. */
export function suggestCritiqueCodeCommand(input: string): string | undefined {
  const query = input.trim().toLowerCase()
  if (!query) return undefined
  const prefix = CRITIQUE_CODE_COMMANDS.find((command) => command.startsWith(query) && query.length >= 2)
  if (prefix) return prefix
  let best: { command: string; distance: number } | undefined
  for (const command of CRITIQUE_CODE_COMMANDS) {
    const distance = editDistance(query, command)
    if (!best || distance < best.distance) best = { command, distance }
  }
  if (!best) return undefined
  const limit = Math.max(1, Math.floor(best.command.length / 3))
  return best.distance <= limit ? best.command : undefined
}

export function formatCritiqueCodeUsageError(error: string, input?: { command?: string; unknown?: string }): string {
  const lines = [`critique-code: ${error}`]
  const suggestion = input?.unknown ? suggestCritiqueCodeCommand(input.unknown) : undefined
  if (suggestion) lines.push(`Did you mean \`critique-code ${suggestion}\`?`)
  const usage = input?.command ? COMMAND_HELP[input.command]?.usage : undefined
  if (usage?.length) lines.push('', 'Usage:', ...usage.map((line) => `  ${line}`))
  lines.push(`Run \`critique-code help${input?.command && COMMAND_HELP[input.command] ? ` ${input.command}` : ''}\` for more.`)
  return `${lines.join('\n')}\n`
}

const COMPLETION_FLAGS = [
  '--cwd', '--store', '--models', '--json', '--help', '--version', '--intent', '--depth', '--focus', '--base',
  '--fail-on', '--format', '--port', '--lan', '--anywhere', '--slack', '--telegram', '--voice', '--new',
  '--headless', '--task', '--result', '--yes',
]

export function critiqueCodeCompletionScript(shell: string): string | undefined {
  const commands = CRITIQUE_CODE_COMMANDS.join(' ')
  const flags = COMPLETION_FLAGS.join(' ')
  if (shell === 'bash') {
    return `# critique-code bash completion
_critique_code() {
  local cur prev
  cur="\${COMP_WORDS[COMP_CWORD]}"
  prev="\${COMP_WORDS[COMP_CWORD-1]}"
  case "$prev" in
    --depth) COMPREPLY=( $(compgen -W "quick standard paranoid" -- "$cur") ); return ;;
    --fail-on) COMPREPLY=( $(compgen -W "critical high medium low" -- "$cur") ); return ;;
    --format) COMPREPLY=( $(compgen -W "text json markdown" -- "$cur") ); return ;;
    --focus) COMPREPLY=( $(compgen -W "general stress security performance reliability" -- "$cur") ); return ;;
    --cwd|--store) COMPREPLY=( $(compgen -d -- "$cur") ); return ;;
    completion) COMPREPLY=( $(compgen -W "bash zsh fish" -- "$cur") ); return ;;
  esac
  if [[ "$cur" == -* ]]; then
    COMPREPLY=( $(compgen -W "${flags}" -- "$cur") )
  elif [[ $COMP_CWORD -eq 1 ]]; then
    COMPREPLY=( $(compgen -W "${commands}" -- "$cur") )
  fi
}
complete -F _critique_code critique-code
`
  }
  if (shell === 'zsh') {
    return `#compdef critique-code
# critique-code zsh completion
_critique_code() {
  local -a commands
  commands=(${CRITIQUE_CODE_COMMANDS.map((command) => `'${command}:${(COMMAND_HELP[command]?.summary ?? '').replace(/'/g, '').replace(/:/g, ' -').slice(0, 70)}'`).join(' ')})
  _arguments -C \\
    '--cwd[Repository to work in]:directory:_files -/' \\
    '--store[Run and session store]:directory:_files -/' \\
    '--models[Specialist models]:models:' \\
    '--depth[Review depth]:depth:(quick standard paranoid)' \\
    '--focus[Review focus]:focus:(general stress security performance reliability)' \\
    '--fail-on[CI gate severity]:severity:(critical high medium low)' \\
    '--format[Output format]:format:(text json markdown)' \\
    '--base[Base git ref]:ref:' \\
    '--intent[Task intent]:intent:' \\
    '--port[Port]:port:' \\
    '--json[JSON envelope on stdout]' \\
    '--new[Start a fresh session]' \\
    '(-h --help)'{-h,--help}'[Show help]' \\
    '(-v --version)'{-v,--version}'[Show version]' \\
    '1:command:->command' \\
    '*::arg:->args'
  case $state in
    command) _describe 'command' commands ;;
    args) [[ $words[1] == completion ]] && _values 'shell' bash zsh fish ;;
  esac
}
_critique_code "$@"
`
  }
  if (shell === 'fish') {
    const lines = ['# critique-code fish completion', 'complete -c critique-code -f']
    for (const command of CRITIQUE_CODE_COMMANDS) {
      const summary = (COMMAND_HELP[command]?.summary ?? '').replace(/'/g, '').slice(0, 70)
      lines.push(`complete -c critique-code -n '__fish_use_subcommand' -a '${command}' -d '${summary}'`)
    }
    lines.push(
      "complete -c critique-code -l depth -xa 'quick standard paranoid'",
      "complete -c critique-code -l fail-on -xa 'critical high medium low'",
      "complete -c critique-code -l format -xa 'text json markdown'",
      "complete -c critique-code -l focus -xa 'general stress security performance reliability'",
      "complete -c critique-code -l cwd -xa '(__fish_complete_directories)'",
      "complete -c critique-code -l store -xa '(__fish_complete_directories)'",
      "complete -c critique-code -l models -x",
      "complete -c critique-code -l json",
      "complete -c critique-code -l new",
      "complete -c critique-code -s h -l help",
      "complete -c critique-code -s v -l version",
      "complete -c critique-code -n '__fish_seen_subcommand_from completion' -xa 'bash zsh fish'",
    )
    return `${lines.join('\n')}\n`
  }
  return undefined
}
