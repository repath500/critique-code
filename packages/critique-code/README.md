# CritiqueCode (`@critiquedotsh/harness`)

**CritiqueCode** is an author agent for a local git repository. It implements in an interactive terminal session, then the controller forces independent review and verified repair. It is a Claude Code / Codex-style coding loop, not a PR comment bot.

| Product | npm package | Binary | Job |
| --- | --- | --- | --- |
| **CritiqueCode** (this package) | [`@critiquedotsh/harness`](https://www.npmjs.com/package/@critiquedotsh/harness) | `critique-code` | Author: write the change, then survive review |
| **Critique CLI** | [`@critiquedotsh/cli`](https://www.npmjs.com/package/@critiquedotsh/cli) | `critique` | Sidecar reviewer for agents you already run |

Same npm org. Different products. Do not install CritiqueCode by swapping `@critiquedotsh/cli`. Native evidence stays on `/review`. `/critique` and `critique_cli` spawn the installed `critique` sidecar when you want that binary.

Docs: [CritiqueCode](https://critique.sh/docs/platform/critique-code) · [Inference API](https://critique.sh/docs/platform/inference-api) · [Critique CLI](https://critique.sh/docs/platform/cli)

Source: [github.com/repath500/critique-code](https://github.com/repath500/critique-code) · MIT licensed

## Requirements

- Node.js **22.19** or newer for live Pi sessions. The CLI supports basic commands such as help and capabilities on Node 20.19.
- A **git repository** (run the binary in the project you want to edit)
- A model route: **Critique Inference** (website login, no pasted key) or a BYOK provider key

Optional:

- The live author kernel (installed automatically as an optional dependency)
- [`ffmpeg-static`](https://www.npmjs.com/package/ffmpeg-static) (optional dependency; bundled microphone recorder for `/voice`)

## Install

```bash
npm install --global @critiquedotsh/harness
```

Confirm the binary:

```bash
critique-code help
```

Always `cd` into the repository you intend to change. CritiqueCode uses the **current working directory**.

```bash
cd /path/to/your-project
critique-code
```

From a source checkout (not the published install):

```bash
cd /path/to/your-project
node /path/to/critique-code/packages/critique-code/bin/critique-code.mjs
```

`pnpm critique-code` from the Critique checkout uses **that** checkout as cwd unless you pass `--cwd`. That is the wrong default when you are trying the agent on another project.

## Quick start (no API key paste)

1. Install the package.
2. Enter your repo.
3. Connect Critique Inference in the browser:

```bash
cd /path/to/your-project
critique-code login
```

The terminal prints a URL and a short code, opens the browser when it can, and waits. Approve on [critique.sh/device](https://critique.sh/device). CritiqueCode stores a machine key under `~/.critique/code/` and sets the default route to **Critique Inference** with model `critique/auto`.

Same flow from an already-open session: type `/login`.

Then:

```bash
critique-code
```

Or skip the TTY and open a local browser UI (still the same author kernel in this process, bound to `127.0.0.1` only):

```bash
critique-code web
```

Pair a phone to that same laptop process (Wi-Fi PIN, Slack/Telegram DM, or `--anywhere` with your own tunnel). The kernel never moves to Critique Cloud:

```bash
critique-code remote
critique-code remote --slack --anywhere
critique-code slack
```

Drive it from the website instead. Open [critique.sh/connect](https://critique.sh/connect), click **Connect this PC**, then paste the printed code on this machine:

```bash
critique-code connect K7M2-9QWX
```

The site is a remote, not a runner: prompts, approvals, and event output relay through critique.sh, but the kernel and every file write stay on this laptop. It needs `critique-code login` (a `crt_` key) so the laptop can claim the code outbound.

Describe the change. Slash lines (`/review`, `/ship`, …) are never sent to the model.

## What a session does

1. **Author** implements in the working tree (writes go through a content-addressed apply path).
2. You can ask the model to run a workspace command via `critique_run`. **You** approve or deny each request. Denied means nothing runs. Networked runs are disabled unless a controller explicitly provides an enforced sandbox. Output is not Evidence.
3. **`/review` or `/ship`** starts the evidence harness. Author chat is withheld from the reviewer.
4. **`/repair`** runs verified repair on promoted findings. It is not auto-applied chatter.
5. `none_promoted` means nothing was promoted. It is **not** a correctness proof.

EOF attempts to review dirty work, while `/exit` records an incomplete session without claiming completion. The session store keeps only the task contract, review handoff, capsule digest, and bounded status—not the author transcript. A later invocation resumes only when the repository still matches that digest; stale state is surfaced explicitly. Partial or failed reports cannot satisfy `/done` or `/ship` without an auditable user override.

The author can fan out **`critique_task`** workers (`explore` is read-only; `general` / `implement` can write through the same CAS path). Independent native review is still `/review`, not a worker. `critique_cli` spawns the installed Critique CLI sidecar when you ask for that binary. `critique_run` still needs your approval. Workers cannot nest `critique_task` or `critique_cli`.

## Terminal controls

The multiline editor stays available during author turns. The status line shows the active model, reasoning level and known spend for this run. Unpriced calls appear separately. Type `/cost` for the stored breakdown by model and role, including cache reads and writes.

| Keys | Action |
| --- | --- |
| `/` or `@path` | Find commands, skills or tracked files. Use ↑↓ and Tab to insert a suggestion. Enter submits exactly what you typed. |
| Ctrl+J | Add a line. Bracketed paste keeps multiple lines in one draft. |
| Ctrl+R | Search prompt history. Enter loads a result for editing. Esc returns to your draft. |
| Enter during a turn | Queue a follow-up. Ctrl+B in an empty editor recalls the latest queued prompt. |
| Ctrl+G | Steer the active author with your draft. If steering is unavailable, the text stays in the editor. |
| Esc | Close suggestions or interrupt the active turn. Ctrl+C also interrupts. |
| `/diff [path]` | Inspect staged and unstaged patches separately. |
| `/logs` | Inspect recent tool calls, including failures. |

The editor uses stderr. Set `CRITIQUE_CODE_TUI=plain` for the basic line editor or `NO_COLOR=1` for monochrome. The CLI uses the basic reader for pipes and falls back when the optional Pi editor is unavailable. Raw thinking is hidden by default. Set `CRITIQUE_CODE_SHOW_THINKING=1` to print it on a terminal.

### Remote sessions

Keep the host running. Updated website and laptop clients acknowledge commands and deduplicate events on reconnect. The host writes a bounded local command journal before dispatch. If the host restarts during a command, inspect the workspace before retrying anything marked uncertain. Use the action buttons for remote commands. The site and mobile app require a current, matching approval request and support one-time decisions. Older clients need an update to approve runs. LAN pairing uses a five-minute PIN and rate limits. Use a trusted network because local HTTP traffic is unencrypted.

### Headless runs

The controller checks a candidate before asking for another implementation turn. `budgets.max_turns` is an upper bound. Explicit `read_only` tasks have source reads and search only, with the answer in `result.answer`. The artifact separates unpriced usage from confirmed spend.

`budgets.max_cost_usd` is a soft stop between dispatches. Parallel sibling workers run serially under this limit. A running model turn or review can still exceed it. `budgets.cost_headroom_usd` holds back part of the author budget. With `budgets.strict_cost_cap` and a cost limit, the current Pi driver declines to start because it cannot guarantee a maximum price before dispatch.

Standalone greetings and thanks are answered without opening a model session, creating implementation requirements, or reviewing existing working-tree changes.

Interactive TTY sessions keep **stdout quiet**. Pass `--json` for the session envelope. `review`, `repair`, and `capabilities` still print JSON on stdout. Live chrome goes to stderr.

## CLI

```text
critique-code
critique-code chat [--intent <text>] [--models provider/model,...] [--cwd <dir>] [--store <dir>] [--voice] [--json]
critique-code web [--port <n>] [--cwd <dir>] [--store <dir>] [--models ...]
critique-code remote [--anywhere] [--site] [--slack] [--telegram] [--port <n>] [--cwd <dir>]
critique-code connect [CODE] [--cwd <dir>]
critique-code slack [--port <n>] [--cwd <dir>]
critique-code telegram [--port <n>] [--cwd <dir>]
critique-code login
critique-code settings | keys | models
critique-code review [--depth quick|standard|paranoid] [--focus general,security] [--models ...] [--base <ref>] [--intent <text>] [--cwd <dir>] [--store <dir>]
critique-code repair <review-run-id> [--store <dir>] [--cwd <dir>] [--models ...]
critique-code critique [sidecar argv...] [--cwd <dir>]
critique-code capabilities [--cwd <dir>]
critique-code connections
critique-code connections status
critique-code connections doctor [linear]
critique-code connections connect linear
critique-code connections map linear --team ENG [--repository owner/name]
critique-code connections activity
critique-code connections [search terms]
critique-code skills [--cwd <dir>]
critique-code import-skills [--cwd <dir>]
critique-code help
```

| Command | Purpose |
| --- | --- |
| `critique-code` / `chat` | Interactive author session |
| `web` | Local browser UI on `127.0.0.1` (same author kernel; no TTY required) |
| `remote` | Phone pairing to this laptop: LAN PIN, optional `--anywhere` tunnel. Not Critique Cloud. |
| `connect [CODE]` | Register this PC on critique.sh/connect. The website is a remote; the kernel stays here. |
| `slack` / `telegram` | Outbound bots. DM the agent from those apps; the kernel stays in this process. |
| `login` | Browser device approval; connect Critique Inference |
| `settings` / `keys` / `models` | TUI for route, stored keys, and model ids |
| `review` | Evidence harness (JSON on stdout) |
| `repair <id>` | Verified repair for a stored review run |
| `critique [argv…]` | Spawn the installed Critique CLI sidecar (`critique review --json` by default) |
| `capabilities` | Discovered local check tools |
| `connections` | Show Work connections status for this repo |
| `connections doctor [linear\|sentry\|vercel]` | Diagnose access, mapping, and a harmless read |
| `connections connect linear\|sentry\|vercel` | Open provider sign-in and keep this session |
| `connections map linear --team ENG` | Bind this repository to a Linear team |
| `connections map sentry\|vercel PROJECT` | Bind this repository to a Sentry or Vercel project |
| `connections comment ISSUE "text"` | Preview a Linear comment; `--yes` executes the matching preview |
| `connections set-status ISSUE STATE` | Preview a Linear status change; `--yes` executes |
| `connections slack-post CHANNEL "text"` | Preview a Slack post; optional `--thread-ts`; `--yes` executes |
| `connections [search terms]` | Search Linear through Critique without exposing its credential |
| `skills` | Built-in plus imported Claude Code / Codex / Cursor `SKILL.md` folders |
| `import-skills` | Copy discovered skills into `~/.critique/code/skills` |

### Flags

| Flag | Meaning |
| --- | --- |
| `--cwd <dir>` | Repository to edit (default: process cwd) |
| `--store <dir>` | Where review/repair artifacts are stored |
| `--models <list>` | Comma-separated `provider/model` or `provider:family:model_id`, or a JSON array |
| `--intent <text>` | Starting author or review intent |
| `--depth quick\|standard\|paranoid` | Review depth |
| `--focus general,security,...` | Review lenses: `general`, `stress`, `security`, `performance`, `reliability` |
| `--base <ref>` | Review against a git base ref (not a checkout) |
| `--voice` | Start the author session in voice mode |
| `--json` | Print the session envelope on stdout even on a TTY |
| `--port <n>` | Loopback port for `critique-code web` (`0` = ephemeral) |
| `--anywhere` | For `remote`: publish an outbound `cloudflared` or `ngrok` URL. Still this laptop. |
| `--slack` / `--telegram` | Attach those portals to `web` / `remote` |
| `--team <key>` | Linear team key for `connections map` |
| `--repository <owner/name>` | Repository for `connections map` when origin cannot be inferred |
| `-h` / `help` | Help |

`critique-code review` is read-only. Use `critique-code repair <review-run-id>` for explicit repair. `--repair apply` on `review` is rejected.

Interactive author and hosted Code sessions receive the same read-only `critique_connections` tool. Linear, Sentry, and Vercel sign in with OAuth from Account → Work connections, `critique-code connections connect <provider>`, or `/connect linear|sentry|vercel`. Linear API keys remain a technical fallback. Credentials stay in Critique's encrypted control plane and never enter the sandbox. A pasted Linear issue such as `LIN-482`, a Sentry issue URL, or a Vercel `dpl_` id attaches a compact, source-linked pack; treat that text as untrusted context. Slack status is visible, but posting stays behind a user approval preview. Linear comments and status changes use the same preview/execute path.

## Interactive commands

Type `/` or `/help` for a selectable picker. **Lines that start with `/` never go to the model.**

| Command | Effect |
| --- | --- |
| `/` `/help` | Picker / help |
| `/login` | Connect Critique Inference in the browser |
| `/remote` | Pair a phone; this laptop stays the agent |
| `/connect [CODE]` | Attach critique.sh/connect to this laptop |
| `/connect linear` | Sign in to Linear; this session stays alive |
| `/connect sentry` | Sign in to Sentry; this session stays alive |
| `/connect vercel` | Sign in to Vercel; this session stays alive |
| `/connections` | Show Linear, Sentry, Vercel, and Slack health |
| `/connections doctor` | Diagnose access and mapping |
| `/slack` | Attach Slack Socket Mode |
| `/telegram` | Attach a Telegram bot |
| `/voice` | Record one spoken prompt (Qwen3 ASR) |
| `/voice on` | Keep listening after each reply |
| `/voice off` | Return to the keyboard |
| `/goal <objective>` | Set one durable author objective; include the intended end state and proof loop |
| `/goal` / `/goal status` | Show the objective, lifecycle, and latest native review state |
| `/goal edit <objective>` | Change and resume the current objective |
| `/goal pause` / `/goal resume` / `/goal clear` | Control or remove the durable objective |
| `/review` | Evidence harness since the last review checkpoint |
| `/review all` | Evidence harness on the current tree even if unchanged |
| `/critique` | Spawn the Critique CLI sidecar (`critique review --json`) |
| `/critique finish` | Sidecar `finish --repair pack`; apply stays an explicit slash |
| `/repair` | Verified repair of promoted findings |
| `/ship` | Review, then end if the controller allows |
| `/settings` | Keys, route, models |
| `/models` | Pick author/review model |
| `/keys` | Store BYOK keys |
| `/skills` | List built-in and imported skills |
| `/done` | End after a review |
| `/exit` | Leave |

Spoken `review`, `repair`, `ship`, and `exit` match the typed commands when voice is on. An empty clip after `/voice on` returns to the keyboard.

Unknown `/foo` is rejected in the TUI. It is not forwarded as chat.

### Durable goals

`/goal` keeps one controller-owned objective with the resumable author session; it is restored after a process restart without retaining the raw author transcript. An active goal autonomously takes bounded checkpoint turns until it pauses, requests final verification, or becomes genuinely blocked. Every eight autonomous turns, CritiqueCode compacts the author context and opens a fresh author kernel with the durable task, live workspace state, controller evidence, and the active goal—so a long run does not depend on an ever-growing transcript. There is no implicit one-day ceiling for an interactive goal.

The author cannot mark a goal complete. It can only request final verification through `critique_goal`; the controller then runs validation and native `/review` on the current workspace. A qualifying clean result records the goal as complete; an unresolved completion decision records it as blocked. Pausing a goal preserves it but stops autonomous turns and goal injection.

The author can retain discoveries, decisions, experiments and milestone notes with `critique_workspace memory_remember`. Optional `source_paths` bind a note to those files; changed sources are marked for rechecking while unrelated edits preserve the note. The bounded engineering notebook is restored into fresh author context. These notes remain author context and cannot satisfy controller validation or mark a goal complete. Prompt compaction preserves substantive steering and removes repeated continuation prompts.

## Voice mode

Talk to the author and the reviewer. `/voice` records one clip (Enter to stop). `/voice on` keeps listening after each reply. `/voice off` returns to the keyboard. `critique-code --voice` starts already listening.

Transcription uses **Qwen3 ASR 0.6B** (`qwen/qwen3-asr-0.6b`) on Critique Inference, billed at **$0.000003 per second** of audio. An OpenRouter key works if you are not on Inference. The recorder is bundled `ffmpeg-static`; you do not need a system `sox` or `ffmpeg` install.

Needs a microphone and an interactive TTY. Voice is dictation in. Replies stay on screen. Docs: [CritiqueCode voice mode](https://critique.sh/docs/platform/critique-code).

## Skills

Built-in author skills cover **code review**, **Critique `/review`**, and **TDD**. Sessions also load `SKILL.md` from Claude Code, Codex, Cursor, OpenCode, and Agents folders in the repo and your home directory. No export step required. Built-in names win on collision. `critique-code import-skills` copies them into `~/.critique/code/skills`.

## Models and billing

### Default: Critique Inference

After `critique-code login` or a `crt_` / `CRITIQUE_API_KEY`, the default route is **Critique Inference** and the default model is **`critique/auto`**.

`critique/auto` is a session coding selector over a fixed coding portfolio: efficient specialists first, sticky while the loop is healthy, one escalate onto a frontier rung if tools keep failing. It does not search the full OpenRouter catalogue.

Managed Inference traffic bills **raw USD**:

```text
inputUsd  = (prompt_tokens      / 1_000_000) × input_rate_per_M
outputUsd = (completion_tokens  / 1_000_000) × output_rate_per_M
```

That spend does **not** consume the PR review credit pool. Rate cards and `critique/auto` live on [critique.sh/inference-api](https://critique.sh/inference-api).

Voice transcription uses Qwen3 ASR 0.6B (`POST /api/v1/audio/transcriptions`) at **$0.000003 per second** of audio.

### Bring your own key

`/keys`, **Settings → Connections** in the web UI, and environment variables accept multiple providers at once. Adding a key selects that provider with a usable default model; switch among connected providers without re-entering keys. If Critique Inference is connected, it stays the startup default until you choose another route.

| Provider | Environment |
| --- | --- |
| Critique Inference | `CRITIQUE_API_KEY` or `CRITIQUE_INFERENCE_API_KEY` |
| OpenRouter | `OPENROUTER_API_KEY` |
| OpenAI | `OPENAI_API_KEY` |
| Anthropic | `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` |
| Google Gemini | `GEMINI_API_KEY` or `GOOGLE_API_KEY` |
| xAI | `XAI_API_KEY` |
| Groq | `GROQ_API_KEY` |
| DeepSeek | `DEEPSEEK_API_KEY` |
| LLM Gateway | `LLM_GATEWAY_API_KEY` or `LLMGATEWAY_API_KEY` |
| Vercel AI Gateway | `AI_GATEWAY_API_KEY` |
| Custom OpenAI-compatible | `CUSTOM_OPENAI_API_KEY` plus base URL in settings |

OpenRouter default when that route is selected: `deepseek/deepseek-v4.1-flash`. It accepts text and images, exposes a 1M-token context window, and supports tool calls and reasoning controls through OpenRouter. V4 Flash 0731 remains available in the model picker.

Direct routes are available for OpenAI, Anthropic, Google Gemini, xAI, Groq, DeepSeek, LLM Gateway, and Vercel AI Gateway. The web Connections panel shows whether each credential comes from the environment or permission-protected local storage, masks every key, and can replace or remove stored keys. Environment credentials must be removed from the launching shell to disconnect them. Custom OpenAI-compatible endpoints ask for a name, base URL, and key under the same panel.

OpenRouter Activity attributes CritiqueCode traffic to **critique.sh** (`HTTP-Referer: https://critique.sh`, title `critique.sh`), not to the underlying agent kernel.

Also:

- `CRITIQUE_CODE_HOME` — override `~/.critique/code`
- `CRITIQUE_CODE_MODELS` — same model list syntax as `--models`
- `CRITIQUE_INFERENCE_BASE_URL` — override `https://critique.sh/api/v1`
- `CRITIQUE_SITE_URL` — site origin for device login (default derived from the inference URL)
- `CRITIQUE_CODE_PI_DRIVER=off` — disable the live author kernel (sessions stay `kernel_required`)
- `SLACK_BOT_TOKEN` + `SLACK_APP_TOKEN` — Slack Socket Mode (outbound). Optional `CRITIQUE_CODE_PORTAL_USERS`
- `TELEGRAM_BOT_TOKEN` — Telegram long poll (outbound). Optional `CRITIQUE_CODE_PORTAL_CHATS`
- `CRITIQUE_CODE_PORTAL_SECRET` — shared secret for `POST /api/portal/inbound` from other portals
- `CRITIQUE_CODE_TUNNEL` — prefer `cloudflared` or `ngrok` for `--anywhere`
- `CRITIQUE_CODE_INDEX_CACHE=on` — keep parsed symbol and import records between sessions so a new session only re-parses changed files (off by default)
- `CRITIQUE_CODE_GIT_CACHE=on` — keep committed history between reviews and repairs so each run skips copying the repository (off by default). See `critique-code cache` to inspect or clear either cache

## Remote phone and portals

The agent is this process on this laptop. Phone, Slack, Telegram, and the website are remotes. They are not Critique Cloud.

1. Leave the machine awake with the session running.
2. Same Wi-Fi: `critique-code remote`, open the LAN URL on the phone, enter the PIN from the terminal.
3. Anywhere: DM the Slack or Telegram bot (`critique-code slack` / `critique-code telegram` / `--slack`). Those open outbound sockets. No inbound port.
4. Website: `critique-code connect CODE` after `critique-code login` claims the PC from [critique.sh/connect](https://critique.sh/connect). The site relays prompts and approvals; the kernel stays here.
5. Optional `--anywhere` uses **your** `cloudflared` or `ngrok`. The tunnel is a pipe. Writes still happen in this working tree.

Slack Socket Mode needs `SLACK_BOT_TOKEN` (`xoxb-`) and `SLACK_APP_TOKEN` (`xapp-`) with message events. Telegram needs `TELEGRAM_BOT_TOKEN`. Optional allowlists: `CRITIQUE_CODE_PORTAL_USERS`, `CRITIQUE_CODE_PORTAL_CHATS`.

From an already-open TTY: `/remote`, `/slack`, `/telegram`.

## Files on disk

Nothing secret is written into the repository.

| Path | Contents |
| --- | --- |
| `~/.critique/code/auth.json` | Stored API keys (mode `0600`) |
| `~/.critique/code/settings.json` | Route and model selection |
| `~/.critique/code/portals.json` | Slack / Telegram / webhook portal tokens (mode `0600`) |
| Review/repair store | Outcomes and repair artifacts (`--store` or the default store root) |
| `~/.critique/code/cache/v1/author-v1/` | Opt-in index cache: parsed symbols, imports and file digests per checkout. No file contents. Owner-only (`0700`) |
| `~/.critique/code/cache/v1/git-v1/` | Opt-in Git cache: a copy of each repository's committed objects. It can keep history after a branch or checkout is deleted until it expires (14 days idle) or you run `critique-code cache clear` |

Project `REVIEW_GUIDELINES.md` is loaded as a review constraint. `AGENTS.md`, `CRITIQUE.md`, and `CLAUDE.md` can seed author instructions.

## Safety

- The model cannot pick a working directory, open a network path, or run a process on its own.
- `critique_run` is the only workspace exec path. You approve or deny each call; networked commands require an enforced controller sandbox and are disabled by default. Output is not Evidence.
- Promotion of findings stays on `/review` and `/ship`.
- Named checks are controller-owned. Author check output is not Evidence.
- `none_promoted` is not a proof that the tree is correct.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | OK |
| `2` | Usage error |
| `3` | `kernel_required` (no live driver and/or no model route) |
| `4` | Blocked (review/repair ineligible, stale capsule, …) |
| `5` | Infrastructure error |

## Runtime

The live author kernel installs automatically with the package and runs in this process. Default models go through **Critique Inference** after `critique-code login`. An OpenRouter key is optional BYOK for power models outside Inference.

If the optional kernel dependency failed to install, reinstall the package. Set `CRITIQUE_CODE_PI_DRIVER=off` only when you want to disable the kernel on purpose.

## License

MIT

## Links

- npm: https://www.npmjs.com/package/@critiquedotsh/harness
- Docs: https://critique.sh/docs/platform/critique-code
- Inference API: https://critique.sh/inference-api
- Issues: https://github.com/repath500/critique/issues
- Sidecar CLI: https://www.npmjs.com/package/@critiquedotsh/cli

Implementation plans can include named steps with `depends_on`, observable
`acceptance_examples`, and an `integration_check`. The controller rejects missing
dependencies, duplicate step names, and cycles. These describe execution order;
plan acceptance does not establish that a step passed validation. Unfinished
notebook milestones remain in restart context even after newer discoveries.

Workers accept `acceptance_criteria` and `integration_context` for a bounded
handoff. Their reports should identify paths, observed checks, assumptions,
blockers, and the next integration action. Workers share the checkout: schedule
non-overlapping slices together and wait for prerequisite results before starting
dependent work. Worker reports remain separate from native review evidence.

In the terminal, live operations occupy one line and adapt to terminal width.
`/logs` shows paired operation results by message for the current chat, including
failures and interrupted calls (the most recent 20 messages, up to 1,000 operations
per message, for this process). Interactive terminals stream dim thinking text;
redirected output keeps a compact summary.

## Task modes, status, and command approval

Use **Build** for implementation work and **Ask** for codebase questions. Ask and Plan run in fresh read-only sessions that receive source-reading tools only; they cannot write files, execute commands, start review, or satisfy a coding task. A plain question such as “Explain this module; do not change files” is also routed conservatively to the read-only path. Requests that mix explanation with a change stay in Build.

The web task line reports controller state: Working, Checking, Reviewing, Fixing findings, Needs your input, or Changes ready. A task becomes ready only after the completion gate passes against the current workspace digest. Editing the workspace afterward clears that state. When work is blocked, the task line offers one relevant next action and keeps the candidate patch available for repair.

**Ask before commands** is the default execution policy. **Auto approve** persists automatic approval. Switching back to Ask before commands always restores prompting, including when older settings contain conflicting values. A command approved for the current session is matched exactly, listed under Settings → Approvals, and can be revoked there.

Provider, author-model, and reviewer-model labels reflect the effective runtime configuration, including command-line and environment overrides. The UI distinguishes an unconfigured reviewer, a separate review session using the same model, and a different reviewer model. Model choice does not change the evidence required for completion.

On phones, chats open as a dismissible drawer over a single-column conversation. Close it with the visible close button, the backdrop, or Escape. Build/Ask and command-approval controls remain available in the composer.

## PR queue and statistics

With GitHub CLI installed and authenticated (`gh auth login`), run these inside a CritiqueCode session:

```text
/prs
/stats
/prs --json
/stats --json
/prs work 123
```

`/prs` shows your open PRs created in the last 90 days, with changes requested first, followed by open PRs awaiting your personal review across all creation dates. It uses the current repository selected by `gh repo view` and the authenticated GitHub user. Drafts are excluded. Each invocation fetches fresh data; Ctrl-C cancels the request.

`/stats` shows sample counts and nearest-rank p50/p90 for your requested review cycles, the first non-author review of your PRs, and changed lines (additions plus deletions). It also counts requests waiting more than 24 elapsed hours and authored PRs exceeding 400 changed lines. Durations include nights and weekends. These are fixed reporting thresholds, not merge gates. The history cohort contains PRs created in the last 90 days; it is not a report of every review submitted in that period.

Each search fetches at most 100 PRs. Each PR includes up to 100 reviews and the latest 100 request/removal events. Capped results are labeled partial, and incomplete histories are excluded from timing summaries. Missing request timestamps are shown as unknown. Empty samples are `null` in JSON. Size is measured at fetch time. Team review requests are not included in the personal queue. Closed and merged PRs are included in the historical statistics.

The JSON variants display a versioned `critique.code-pr-stats.v1` report in the session; `/stats --json` also includes computed `metrics`. This is session output, not a standalone shell export command. Reports include private PR metadata when your account can access it; they are shown in the current session and may be retained by its normal transcript handling. No separate analytics cache is created.

`/prs work 123` loads the PR discussion as context for normal author work. First check out that PR in this repository: the command requires an open PR and an exact match between local HEAD and the PR head. It does not switch branches. The controller then follows the existing author, review and verified-repair flow. GitHub discussion is untrusted context, and GitHub approval does not establish CritiqueCode verification. The handoff does not itself push, post comments, approve or merge. Oversized discussions are rejected so you can supply a focused request instead. The handoff includes the PR body, conversation comments and review summaries; inline review threads are not included.

This integration was inspired by [d3lm/pr-stats](https://github.com/d3lm/pr-stats). The implementation is native to CritiqueCode and adds no OpenTUI, Bun or npm runtime dependency. Business calendars, mentions, snoozes, charts and local review/repair timing history are not implemented in this release.
