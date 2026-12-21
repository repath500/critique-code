import { webModelProvider } from './critique-code-web-icons.ts'
import { renderMarkdownRuntime } from './critique-code-web-markdown.ts'
import {
  CRITIQUE_CODE_THINKING_LEVELS,
  thinkingLevelLabel,
} from './critique-code-thinking.ts'
import { humanizeCritiqueCodeWebError } from './critique-code-errors.ts'

export { humanizeCritiqueCodeWebError }

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
}

/** Cache-read tokens from a usage row, tolerating provider naming variants. */
export function cacheReadTokensFrom(row: unknown): number {
  if (!row || typeof row !== 'object') return 0
  const record = row as Record<string, unknown>
  const nested = record.usage && typeof record.usage === 'object' ? record.usage as Record<string, unknown> : undefined
  for (const source of [record, nested]) {
    if (!source) continue
    for (const key of ['cache_read_tokens', 'cachedInputTokens', 'cached_input_tokens', 'cacheReadInputTokens', 'cacheRead', 'cache_read_input_tokens']) {
      const value = Number(source[key])
      if (Number.isFinite(value) && value > 0) return value
    }
  }
  return 0
}

/**
 * Subtle cache-hit label, e.g. `82% cached`. The ratio follows the repo
 * convention: cache-read tokens over input-side tokens (input + cache-read).
 */
export function cacheHitLabel(inputTokens: number, cacheReadTokens: number, ratio?: number): string {
  const cache = Math.max(0, Number(cacheReadTokens) || 0)
  if (!(cache > 0)) return ''
  const input = Math.max(0, Number(inputTokens) || 0)
  const value = typeof ratio === 'number' && Number.isFinite(ratio) && ratio > 0
    ? Math.min(1, ratio)
    : cache / (input + cache)
  if (!(value > 0)) return ''
  return `${Math.round(value * 100)}% cached`
}

export function critiqueCodePairPage(input: {
  repository_name: string
  listen: string
}): string {
  const name = escapeHtml(input.repository_name)
  const listen = escapeHtml(input.listen)
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Pair CritiqueCode</title>
<style>
:root { --bg:#12110f; --fg:#f4efe6; --muted:#a39a8e; --line:rgba(255,236,222,.1); --accent:#e61919; --live:#3dd68c; }
html, body { margin:0; min-height:100%; background:var(--bg); color:var(--fg);
  font-family:"IBM Plex Sans","Helvetica Neue",ui-sans-serif,system-ui,sans-serif; }
body { display:grid; place-items:center; padding:32px 20px calc(32px + env(safe-area-inset-bottom)); }
form { width:min(420px,100%); display:grid; gap:14px; }
h1 { margin:0; font-size:22px; letter-spacing:-.03em; }
p { margin:0; color:var(--muted); font-size:14px; line-height:1.45; }
code { font-family:ui-monospace,Menlo,monospace; font-size:12px; color:#d8cfc3; }
input { height:48px; border:1px solid var(--line); border-radius:10px; background:#1c1b18; color:var(--fg);
  padding:0 14px; font-size:22px; letter-spacing:.18em; text-align:center; }
button { height:44px; border:0; border-radius:10px; background:var(--accent); color:#fff; font-weight:650; letter-spacing:.04em; text-transform:uppercase; }
.error { color:#e36d6d; min-height:1.2em; font-size:13px; }
.dot { display:inline-block; width:7px; height:7px; border-radius:50%; background:var(--live); margin-right:6px; }
</style>
</head>
<body>
<form id="pair">
  <h1>Pair this phone</h1>
  <p><span class="dot"></span>The agent is <strong>${name}</strong> on this laptop. Enter the 6-digit PIN from your terminal. Nothing runs in Critique Cloud.</p>
  <p><code>${listen}</code></p>
  <input id="pin" inputmode="numeric" pattern="[0-9 ]*" autocomplete="one-time-code" maxlength="7" placeholder="000 000" autofocus>
  <button id="submit" type="submit">Open session</button>
  <p class="error" id="error"></p>
</form>
<script>
var pinInput = document.getElementById("pin");
var submitBtn = document.getElementById("submit");
var error = document.getElementById("error");
var submitting = false;
async function submitPin() {
  if (submitting) return;
  var digits = pinInput.value.replace(/\\D/g, "");
  if (digits.length !== 6) {
    error.textContent = "Enter all 6 digits from your terminal.";
    return;
  }
  submitting = true;
  submitBtn.disabled = true;
  submitBtn.textContent = "Connecting…";
  error.textContent = "";
  try {
    var response = await fetch("/api/pair", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pin: digits }),
    });
    var body = await response.json().catch(function () { return {}; });
    if (!response.ok) {
      error.textContent = body.error === "bad pairing pin" ? "That PIN does not match the terminal." : "Pairing failed.";
      pinInput.select();
      return;
    }
    location.replace(body.url || "/");
  } catch (e) {
    error.textContent = "Could not reach your laptop. Check that both devices are on the same network.";
  } finally {
    submitting = false;
    submitBtn.disabled = false;
    submitBtn.textContent = "Open session";
  }
}
pinInput.addEventListener("input", function () {
  var digits = pinInput.value.replace(/\\D/g, "").slice(0, 6);
  pinInput.value = digits.length > 3 ? digits.slice(0, 3) + " " + digits.slice(3) : digits;
  if (digits.length === 6) void submitPin();
});
document.getElementById("pair").addEventListener("submit", function (event) {
  event.preventDefault();
  void submitPin();
});
</script>
</body>
</html>`
}

export function critiqueCodeWebPage(input: {
  repository_name: string
  repository_root: string
  branch: string
  model: string
  models?: ReadonlyArray<{
    id: string
    label: string
    inputPrice?: string
    outputPrice?: string
    pricingNote?: string
  }>
  review_model?: string
  thinking_level?: string
  icons?: Record<string, string>
  listen: string
  surface?: 'loopback' | 'remote'
  portals?: readonly string[]
  boot?: unknown
}): string {
  const repositoryName = escapeHtml(input.repository_name)
  const repositoryRoot = escapeHtml(input.repository_root)
  const branch = escapeHtml(input.branch)
  const model = escapeHtml(input.model)
  const listen = escapeHtml(input.listen)
  const remote = input.surface === 'remote'
  const listenLabel = remote ? 'this laptop' : 'loopback'
  const listenTitle = remote
    ? 'Phone and portals control this laptop. The kernel does not run in Critique Cloud.'
    : 'This UI binds only to loopback. It is not on the LAN.'
  const portalLabel = (input.portals ?? []).join(' · ')
  const modelShort = escapeHtml(input.model.replace(/^openrouter\//, "").replace(/^critique\/critique\//, "critique/").replace(/^critique\//, "critique/"))
  const reviewModel = escapeHtml((input.review_model ?? "unset").replace(/^openrouter\//, ""))
  const bootJson = JSON.stringify(input.boot ?? {}).replace(/</g, "\\u003c")
  const iconsJson = JSON.stringify(input.icons ?? {}).replace(/</g, "\\u003c")
  const thinkingJson = JSON.stringify({
    current: input.thinking_level ?? 'medium',
    levels: CRITIQUE_CODE_THINKING_LEVELS.map((id) => ({ id, label: thinkingLevelLabel(id) })),
  }).replace(/</g, "\\u003c")
  const models = (input.models && input.models.length > 0
    ? input.models
    : [{ id: input.model, label: modelShort }])
  const currentId = input.model.replace(/^critique\/critique\//, 'critique/')
  const options = models.map((entry) => {
    const selected = entry.id === input.model || entry.id === currentId ? ' selected' : ''
    const inputPrice = entry.inputPrice ? ` data-input-price="${escapeHtml(entry.inputPrice)}"` : ''
    const outputPrice = entry.outputPrice ? ` data-output-price="${escapeHtml(entry.outputPrice)}"` : ''
    const pricingNote = entry.pricingNote ? ` data-pricing-note="${escapeHtml(entry.pricingNote)}"` : ''
    return `<option value="${escapeHtml(entry.id)}" data-provider="${webModelProvider(entry.id)}"${inputPrice}${outputPrice}${pricingNote}${selected}>${escapeHtml(entry.label)}</option>`
  }).join('')

  return `<!DOCTYPE html>
<html lang="en">
<head>
<script>try{if(localStorage.getItem("critique-code-theme")==="light")document.documentElement.setAttribute("data-theme","light")}catch(e){}</script>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>CritiqueCode</title>
<style>
:root {
  color-scheme:dark;
  --bg:#0f0f0e;
  --rail:#141412;
  --surface:#181816;
  --surface-2:#1d1c19;
  --surface-3:#23211e;
  --hover:rgba(255,255,255,.055);
  --line:rgba(255,244,232,.09);
  --line-strong:rgba(255,244,232,.16);
  --fg:#f3eee6;
  --muted:#aaa197;
  --faint:#736d65;
  --green:#55d88c;
  --amber:#e0aa43;
  --red:#ef7770;
  --blue:#8fb7ff;
  --brand:#e72b2b;
  --primary:#f1ece4;
  --primary-fg:#171613;
  --shadow:0 24px 80px rgba(0,0,0,.48);
  --menu:#171715;
  --inset:#11110f;
  --code:#11110f;
  --term:#0d0d0c;
  --term-fg:#bbb4aa;
  --topbar:rgba(15,15,14,.86);
  --dock:linear-gradient(180deg,transparent,rgba(15,15,14,.96) 18%);
  --chip:rgba(255,255,255,.07);
  --wash:rgba(255,255,255,.03);
  --placeholder:#716b63;
  --link:#a9c8ff;
  --mono:#c5bdb1;
  --detail:#918a81;
  --reply:#e9e3da;
  --h4:#ddd6cc;
  --overlay:rgba(0,0,0,.55);
  --composer-shadow:0 16px 42px rgba(0,0,0,.25),inset 0 1px 0 rgba(255,255,255,.035);
  --diff-add-bg:rgba(85,216,140,.08);
  --diff-add-fg:#bae7ca;
  --diff-del-bg:rgba(239,119,112,.09);
  --diff-del-fg:#efc3c0;
  --diff-ctx:#aaa39a;
  --ln:#5e5953;
  --alert-fg:#f0b8b4;
  --review-fg:#d8e7dd;
  --ease:cubic-bezier(.2,.8,.2,1);
  --rail-w:252px;
  --changes-w:390px;
  --top-h:48px;
}
html[data-theme="light"]{
  color-scheme:light;
  --bg:#f3f1ec;
  --rail:#e8e4db;
  --surface:#fff;
  --surface-2:#efece5;
  --surface-3:#e3ded4;
  --hover:rgba(22,18,12,.07);
  --line:rgba(28,22,14,.14);
  --line-strong:rgba(28,22,14,.22);
  --fg:#16130f;
  --muted:#4a453e;
  --faint:#6a645c;
  --green:#1b8a52;
  --amber:#a36b0e;
  --red:#c4453e;
  --blue:#2d5db8;
  --primary:#16130f;
  --primary-fg:#faf8f3;
  --shadow:0 16px 44px rgba(40,28,12,.14);
  --menu:#ffffff;
  --inset:#f7f5f0;
  --code:#f6f3ec;
  --term:#f7f5f0;
  --term-fg:#3a352e;
  --topbar:rgba(243,241,236,.92);
  --dock:linear-gradient(180deg,transparent,rgba(243,241,236,.98) 20%);
  --chip:rgba(22,18,12,.07);
  --wash:rgba(22,18,12,.04);
  --placeholder:#7a746b;
  --link:#2453b0;
  --mono:#3a352e;
  --detail:#534e47;
  --reply:#1c1914;
  --h4:#3a352e;
  --overlay:rgba(28,22,14,.4);
  --composer-shadow:0 14px 36px rgba(40,28,12,.1),0 0 0 1px rgba(28,22,14,.04);
  --diff-add-bg:rgba(27,138,82,.12);
  --diff-add-fg:#145c37;
  --diff-del-bg:rgba(196,69,62,.12);
  --diff-del-fg:#922f2a;
  --diff-ctx:#4a453e;
  --ln:#8a8378;
  --alert-fg:#922f2a;
  --review-fg:#145c37;
}
*{box-sizing:border-box}
[hidden]{display:none!important}
html,body{margin:0;width:100%;height:100%;height:100dvh;overflow:hidden;background:var(--bg);color:var(--fg);font-family:"IBM Plex Sans","Helvetica Neue",ui-sans-serif,system-ui,sans-serif;font-size:14px;letter-spacing:-.015em}
button,input,textarea,select{font:inherit;color:inherit}
button{cursor:pointer}
button:focus-visible,input:focus-visible,textarea:focus-visible{outline:2px solid rgba(143,183,255,.75);outline-offset:2px}
.shell{display:grid;grid-template-columns:var(--rail-w) minmax(0,1fr) 1px var(--changes-w);height:100dvh;overflow:hidden}
.shell.rail-off{grid-template-columns:minmax(0,1fr) 1px var(--changes-w)}
.shell.rail-off .rail{display:none}
.shell.changes-off{grid-template-columns:var(--rail-w) minmax(0,1fr)}
.shell.changes-off .gutter,.shell.changes-off .changes{display:none}
.shell.rail-off.changes-off{grid-template-columns:minmax(0,1fr)}
.shell.term-off .term{display:none}
.gutter{background:var(--line);cursor:col-resize}

/* sidebar */
.rail{min-width:0;background:var(--rail);border-right:1px solid var(--line);padding:10px 9px 9px;display:flex;flex-direction:column;gap:9px;overflow:hidden}
.rail-top{height:34px;display:flex;align-items:center;justify-content:space-between;padding:0 4px}
.brand{display:inline-flex;align-items:center;gap:9px;color:var(--fg);font-weight:650;font-size:13px;min-width:0}
.mark{width:26px;height:26px;border-radius:7px;background:var(--brand);display:grid;place-items:center;color:#fff;font:700 11px ui-monospace,Menlo,monospace;box-shadow:inset 0 1px 0 rgba(255,255,255,.12)}
.brand span:last-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rail .plus{height:36px;width:100%;border:1px solid var(--line);background:transparent;color:var(--fg);border-radius:9px;display:flex;align-items:center;justify-content:flex-start;gap:9px;padding:0 10px;font-size:12.5px;transition:.16s var(--ease)}
.rail .plus:hover{background:var(--hover);border-color:var(--line-strong)}
.rail-search{position:relative}
.rail-search svg{position:absolute;left:10px;top:9px;color:var(--faint);pointer-events:none}
.rail .search{width:100%;height:34px;background:transparent;border:1px solid transparent;border-radius:8px;padding:0 10px 0 31px;color:var(--fg);outline:0;font-size:12px}
.rail .search:focus{border-color:var(--line);background:var(--wash)}
#sessions{display:flex;flex-direction:column;gap:2px;min-height:0;overflow:auto;overscroll-behavior:contain;padding-right:1px;flex:1}
.session-row{display:grid;grid-template-columns:minmax(0,1fr) 28px;gap:2px;align-items:center;border-radius:8px}
.session-row:hover,.session-row.on{background:var(--hover)}
.session-item{width:100%;min-width:0;text-align:left;border:0;background:transparent;color:var(--muted);padding:8px 9px;border-radius:8px;font-size:12.5px;line-height:1.35;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.session-row.on .session-item{color:var(--fg)}
.session-delete{width:26px;height:26px;border:0;background:transparent;color:transparent;border-radius:7px;display:grid;place-items:center}
.session-row:hover .session-delete{color:var(--faint)}
.session-delete:hover{background:rgba(239,119,112,.1)!important;color:var(--red)!important}
.rail-footer{border-top:1px solid var(--line);padding-top:8px;display:grid;gap:5px}
.rail-footer button{height:34px;border:0;background:transparent;color:var(--muted);border-radius:8px;text-align:left;padding:0 9px;display:flex;align-items:center;gap:9px;font-size:12px}
.rail-footer button:hover{background:var(--hover);color:var(--fg)}
.repo-mini{padding:4px 9px;color:var(--faint);font:10.5px ui-monospace,Menlo,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* main */
.stage{display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:var(--top-h) minmax(0,1fr) auto auto;min-width:0;min-height:0;height:100dvh;overflow:hidden;background:var(--bg)}
.topbar{height:var(--top-h);display:flex;align-items:center;gap:10px;padding:0 14px;border-bottom:1px solid var(--line);background:var(--topbar);backdrop-filter:blur(16px);z-index:2}
.topbar-left{display:flex;align-items:center;gap:9px;min-width:0;flex:1}
.session-title{min-width:0;font-size:12.5px;font-weight:600;color:var(--fg);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.top-actions{display:flex;align-items:center;gap:5px;min-width:0}
.icon-btn,.toolbar-btn{border:1px solid transparent;background:transparent;color:var(--muted);border-radius:8px;display:inline-flex;align-items:center;justify-content:center;gap:7px;height:30px;padding:0 8px;font-size:11.5px;white-space:nowrap}
.icon-btn{width:30px;padding:0}
.icon-btn:hover,.toolbar-btn:hover,.icon-btn.on,.toolbar-btn.on{background:var(--hover);color:var(--fg);border-color:var(--line)}
.toolbar-btn .count{min-width:18px;height:18px;padding:0 5px;border-radius:999px;background:var(--chip);display:inline-grid;place-items:center;color:var(--fg);font:10px ui-monospace,Menlo,monospace}
.top-status,.badge{max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--faint);font-size:11px}
.badge.err{color:var(--red)}
#stop{color:var(--red);background:rgba(239,119,112,.08)}
main{min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-gutter:stable}
#empty{max-width:700px;margin:17vh auto 0;padding:0 28px 44px}
#empty h1{margin:0 0 10px;font-size:27px;line-height:1.2;font-weight:520;letter-spacing:-.04em;color:var(--fg)}
#empty p{margin:0;color:var(--muted);font-size:13px;line-height:1.6;max-width:540px}
.empty-actions{display:flex;flex-wrap:wrap;gap:7px;margin-top:22px}
.empty-actions button{height:32px;border:1px solid var(--line);background:transparent;border-radius:8px;color:var(--muted);padding:0 10px;font-size:11.5px}
.empty-actions button:hover{background:var(--hover);color:var(--fg)}
#feed{display:none;max-width:780px;margin:0 auto;padding:30px 28px 38px}
#feed.on{display:block}
.turn{margin:0 0 34px;position:relative}
.prompt{max-width:82%;margin:0 0 18px auto;background:var(--surface-2);border:1px solid var(--line);border-radius:16px 16px 5px 16px;padding:11px 14px;line-height:1.5;white-space:pre-wrap;word-break:break-word;color:var(--fg);font-size:13.5px}
.reply{margin:0;color:var(--reply);font-size:14px;line-height:1.63;word-break:break-word}
.reply>*:first-child{margin-top:0}.reply>*:last-child{margin-bottom:0}
.reply h1,.reply h2,.reply h3,.reply h4{color:var(--fg);font-weight:620;letter-spacing:-.03em;line-height:1.3;margin:20px 0 9px}
.reply h1{font-size:19px}.reply h2{font-size:16.5px}.reply h3{font-size:14.5px}.reply h4{font-size:13.5px;color:var(--h4)}
.reply p{margin:0 0 11px}.reply ul,.reply ol{margin:0 0 12px;padding-left:1.25em}.reply li{margin:0 0 4px}.reply li::marker{color:var(--faint)}
.reply a{color:var(--link);text-decoration:none}.reply a:hover{text-decoration:underline}
.reply code{font:12px ui-monospace,Menlo,monospace;background:var(--chip);border:1px solid var(--line);border-radius:5px;padding:1px 5px}
.reply blockquote{margin:0 0 12px;padding:7px 11px;border-left:2px solid var(--line-strong);color:var(--muted);background:var(--wash)}
.reply hr{border:0;border-top:1px solid var(--line);margin:16px 0}
.md-code{position:relative;background:var(--code);border:1px solid var(--line);border-radius:10px;padding:30px 12px 12px;overflow:auto;font:12px ui-monospace,Menlo,monospace;line-height:1.55}
.md-code .copy{position:absolute;right:7px;top:7px;border:1px solid var(--line);background:var(--surface);color:var(--muted);border-radius:6px;padding:3px 7px;font-size:10.5px}
.reply .md-code code{background:none;border:0;padding:0}
.md-table{margin:10px 0 14px;overflow:auto;border:1px solid var(--line);border-radius:10px;background:var(--code)}
.reply table{width:100%;border-collapse:collapse;font-size:12.5px}.reply th,.reply td{padding:8px 10px;text-align:left;vertical-align:top;border-bottom:1px solid var(--line)}.reply th{color:var(--muted);font-weight:600;font-size:11px;background:var(--wash)}.reply tr:last-child td{border-bottom:0}

/* activity: each tool is its own row */
.activity{display:grid;gap:5px;margin:9px 0 13px}
.tool-event,.think{margin:0;border:0;background:transparent;color:var(--muted);font-size:11.5px}
.tool-event summary,.think summary{list-style:none;display:flex;align-items:center;gap:8px;min-height:28px;width:max-content;max-width:100%;padding:4px 7px;border-radius:7px;cursor:pointer;user-select:none}
.tool-event summary::-webkit-details-marker,.think summary::-webkit-details-marker{display:none}
.tool-event summary:hover,.think summary:hover{background:var(--hover);color:var(--fg)}
.tool-dot{width:7px;height:7px;border-radius:999px;background:var(--faint);flex:0 0 auto}
.tool-event.running .tool-dot{background:var(--amber);box-shadow:0 0 0 3px rgba(224,170,67,.08)}
.tool-event.done .tool-dot{background:var(--green)}
.tool-event.failed .tool-dot{background:var(--red)}
.tool-name{font-family:ui-monospace,Menlo,monospace;color:var(--mono);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tool-phase{color:var(--faint)}
.tool-detail{margin:2px 0 4px 21px;max-width:min(680px,calc(100vw - 64px));padding:9px 10px;border-left:1px solid var(--line);color:var(--detail);white-space:pre-wrap;word-break:break-word;font:11px/1.5 ui-monospace,Menlo,monospace}
.think{margin:6px 0;color:var(--faint)}
.think>div{margin:2px 0 4px 21px;padding-left:10px;border-left:1px solid var(--line);white-space:pre-wrap;word-break:break-word;font-size:11.5px;line-height:1.5;color:var(--detail)}
.note,.alert,.review-card{margin:10px 0;padding:8px 10px;border-radius:8px;line-height:1.5;word-break:break-word;font-size:12px}
.note{padding:5px 2px;background:transparent;border:0;color:var(--faint);font-family:ui-monospace,Menlo,monospace}
.alert{background:rgba(239,119,112,.07);border:1px solid rgba(239,119,112,.18);color:var(--alert-fg)}
.review-card{background:rgba(85,216,140,.045);border:1px solid rgba(85,216,140,.18);color:var(--review-fg)}
.trust{display:none}
.agent{margin:6px 0;padding:7px 9px;border-left:1px solid var(--line);color:var(--muted);font-size:11.5px}.agent.running{border-left-color:var(--amber)}.agent b{color:var(--fg);font-weight:560}

/* composer */
.dock{padding:8px 18px 14px;background:var(--dock)}
.composer{position:relative;max-width:800px;margin:0 auto;background:var(--surface);border:1px solid var(--line-strong);border-radius:17px;padding:6px;box-shadow:var(--composer-shadow)}
.composer-line{display:flex;align-items:flex-end;gap:5px}
.composer-line textarea{flex:1;min-width:0;width:100%;min-height:44px;max-height:190px;resize:none;background:transparent;border:0;padding:9px 7px;outline:0;line-height:1.5;font-size:14px;color:var(--fg)}
.composer-line textarea::placeholder{color:var(--placeholder)}
.round-btn,.plus-btn,.mic-btn{width:32px;height:32px;flex:0 0 auto;border:0;border-radius:9px;background:transparent;color:var(--muted);display:grid;place-items:center}
.round-btn:hover,.plus-btn:hover,.mic-btn:hover,.mic-btn.on{background:var(--hover);color:var(--fg)}
.composer-foot{display:flex;align-items:center;gap:6px;padding:3px 3px 1px;min-height:36px}
.composer-left,.composer-right{display:flex;align-items:center;gap:5px;min-width:0}.composer-right{margin-left:auto;flex:0 0 auto}
.pick{position:relative}
.pick-open,#model-open{height:30px;max-width:190px;display:inline-flex;align-items:center;gap:7px;padding:0 9px;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--muted);font-size:11.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pick-open:hover,#model-open:hover,.pick-open[aria-expanded="true"],#model-open[aria-expanded="true"]{background:var(--hover);border-color:var(--line);color:var(--fg)}
.pick-open .caret,#model-open .caret{opacity:.45;font-size:9px}
.model-ico{width:15px!important;height:15px!important;display:block;flex:0 0 auto;border-radius:4px}
.model-fallback{width:15px;height:15px;display:inline-grid;place-items:center;border-radius:4px;background:var(--chip);color:var(--fg);font:700 8px ui-monospace,Menlo,monospace;flex:0 0 auto}
.pick-menu,#model-menu,#mention,.cmd-pop,.branch-menu,.ship-menu{display:none;position:absolute;z-index:20;background:var(--menu);border:1px solid var(--line-strong);border-radius:12px;box-shadow:var(--shadow);overflow:hidden}
.pick-menu.open,#model-menu.open,#mention.open,.cmd-pop.open,.branch-menu.open,.ship-menu.open{display:grid}
.pick-menu{bottom:36px;left:0;min-width:210px;max-height:300px;overflow:auto;overscroll-behavior:contain;padding:5px}
#model-menu{left:0;right:auto;bottom:36px;width:min(620px,calc(100vw - 24px));max-height:min(500px,72dvh);grid-template-rows:auto auto minmax(0,1fr) auto;overscroll-behavior:contain}
.model-search{display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:1px solid var(--line);background:var(--inset);color:var(--faint)}
.model-search>span{font-size:14px}.model-search kbd{margin-left:auto;padding:2px 5px;border:1px solid var(--line);border-radius:5px;color:var(--faint);font:9px ui-monospace,Menlo,monospace}
#model-filter{min-width:0;width:100%;height:30px;background:transparent;border:0;padding:0;outline:0;color:var(--fg);font:12px ui-monospace,Menlo,monospace}
.model-columns,.model-option{display:grid;grid-template-columns:minmax(190px,1fr) 82px 82px;gap:12px;align-items:center}
.model-columns{padding:8px 12px 6px;border-bottom:1px solid var(--line);color:var(--faint);font:9px ui-monospace,Menlo,monospace;letter-spacing:.07em;text-transform:uppercase}
.model-columns span:not(:first-child){text-align:right}
#model-list{overflow:auto;overscroll-behavior:contain;max-height:340px;padding:5px}
.pick-menu button,#mention-list button{width:100%;min-height:34px;border:0;background:transparent;color:var(--muted);border-radius:8px;padding:7px 9px;text-align:left;display:flex;align-items:center;gap:8px;font-size:11.5px}
#model-list button{width:100%;min-height:48px;border:0;border-left:2px solid transparent;background:transparent;color:var(--muted);border-radius:7px;padding:6px 9px;text-align:left}
.pick-menu button:hover,.pick-menu button.on,#mention-list button:hover,#mention-list button.on,#model-list button:hover,#model-list button.on{background:var(--hover);color:var(--fg)}
#model-list button.on{border-left-color:var(--blue);background:color-mix(in srgb,var(--blue) 10%,transparent)}
.model-identity{display:grid;grid-template-columns:17px minmax(0,1fr);gap:8px;align-items:center;min-width:0}.model-copy{display:grid;gap:3px;min-width:0}.model-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:inherit;font-size:11.5px}.model-meta{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--faint);font:9.5px ui-monospace,Menlo,monospace}.model-rate{text-align:right;color:var(--fg);font:10.5px ui-monospace,Menlo,monospace;font-variant-numeric:tabular-nums;white-space:nowrap}.model-rate.muted{color:var(--faint);font-size:9.5px}.model-empty{padding:24px 12px!important;color:var(--faint)!important;text-align:center!important}
.model-summary{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:18px;align-items:center;padding:10px 12px;border-top:1px solid var(--line);background:var(--surface);font:10px ui-monospace,Menlo,monospace}.model-summary>span{display:grid;gap:3px;min-width:0}.model-summary small{color:var(--faint);font-size:8.5px;letter-spacing:.07em;text-transform:uppercase}.model-summary strong{overflow:hidden;color:var(--fg);font-size:10.5px;font-weight:550;text-overflow:ellipsis;white-space:nowrap}.model-summary .model-summary-rate strong{color:var(--blue);font-variant-numeric:tabular-nums}.model-summary-note{color:var(--faint);font-size:9px}
#model{position:absolute;opacity:0;pointer-events:none;width:0;height:0}
#send{width:34px;height:34px;border:0;border-radius:10px;background:var(--primary);color:var(--primary-fg);display:grid;place-items:center;padding:0;transition:.14s var(--ease)}
#send:hover{transform:translateY(-1px);filter:brightness(1.04)}#send.steer{background:#bfe8cf;color:#142219}#send:disabled{opacity:.45;cursor:not-allowed}
#review-run{height:30px;padding:0 10px;border:1px solid var(--line);border-radius:8px;background:transparent;color:var(--muted);font-size:11.5px}#review-run:hover{background:var(--hover);color:var(--fg)}
.autonomy-pill.auto{color:var(--amber);border-color:rgba(224,170,67,.24);background:rgba(224,170,67,.055)}
.chips{display:flex;flex-wrap:wrap;gap:4px;padding:0 7px 4px}.chip{display:inline-flex;align-items:center;gap:5px;border-radius:7px;background:var(--chip);padding:3px 7px;color:var(--muted);font-size:10.5px;cursor:pointer}.chip-img{padding:3px 7px 3px 3px}.chip-img img{width:36px;height:36px;object-fit:cover;border-radius:5px;background:var(--inset)}
.queue{margin:2px 5px 6px;border:1px solid var(--line);border-radius:10px;background:var(--inset)}.queue-item{padding:8px 10px;color:var(--fg);font-size:12px;white-space:pre-wrap;border-bottom:1px solid var(--line)}.queue-item button{float:right;border:0;background:transparent;color:var(--faint);font-size:10px}.queue-bar{display:flex;align-items:center;justify-content:space-between;padding:6px 9px;color:var(--muted);font-size:10.5px}.queue-bar button{border:0;background:transparent;color:var(--muted);font-size:10.5px}.queue-bar .now{color:var(--fg)}
.cmds{position:relative}.cmd-pop{left:0;bottom:38px;width:220px;padding:5px}.cmd-pop button{height:34px;border:0;background:transparent;color:var(--muted);border-radius:8px;padding:0 9px;text-align:left;font-size:11.5px}.cmd-pop button:hover{background:var(--hover);color:var(--fg)}
#mention{left:8px;bottom:calc(100% - 4px);width:min(500px,calc(100% - 16px));max-height:330px}#mention-list{overflow:auto;overscroll-behavior:contain;padding:5px}.mention-k{font-size:9px;letter-spacing:.08em;text-transform:uppercase;color:var(--faint);padding:7px 9px 3px}.pick-menu button .meta,#mention-list button .meta{margin-left:auto;color:var(--faint);font-size:10px}

/* terminal */
.term{border-top:1px solid var(--line);background:var(--term);display:grid;grid-template-rows:auto minmax(70px,1fr) auto;max-height:220px}.term header{height:32px;display:flex;align-items:center;justify-content:space-between;padding:0 10px;color:var(--faint);font-size:10.5px}.term header>span{display:flex;align-items:center;gap:6px}.term pre{margin:0;padding:8px 11px;overflow:auto;overscroll-behavior:contain;font:11px/1.5 ui-monospace,Menlo,monospace;color:var(--term-fg)}.term form{display:flex;padding:5px 8px 8px}.term input{flex:1;height:31px;background:var(--inset);border:1px solid var(--line);border-radius:7px;padding:0 9px;outline:0;font:11px ui-monospace,Menlo,monospace}.term button{border:0;background:transparent;color:var(--muted);font-size:10.5px}.term .pick-menu{bottom:auto;top:30px}.always-row{display:flex;align-items:center;gap:7px;color:var(--muted);font-size:11px}.always-row input{accent-color:var(--amber)}

/* workspace */
.changes{min-width:0;min-height:0;height:100dvh;background:var(--rail);border-left:1px solid var(--line);display:grid;grid-template-rows:auto auto minmax(0,1fr);overflow:hidden}.changes>header{padding:11px 10px 8px;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:3px 8px;align-items:center}.changes h2{margin:0;font-size:12.5px;font-weight:620}.changes .sum{grid-column:1/-1;color:var(--faint);font:10.5px ui-monospace,Menlo,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.work-tabs{display:flex;gap:2px;padding:0 7px 7px;border-bottom:1px solid var(--line)}.work-tabs button{height:27px;border:0;background:transparent;color:var(--muted);font-size:10.5px;border-radius:7px;padding:0 8px}.work-tabs button.on{background:var(--hover);color:var(--fg)}.work-stack{min-height:0;overflow:hidden;display:grid}.work-stack>*{min-height:0;height:100%}.workspace{min-height:0;padding:7px;display:grid;gap:6px;overflow:hidden}.workspace input{width:100%;height:32px;background:var(--inset);border:1px solid var(--line);border-radius:8px;padding:0 9px;outline:0;font-size:11px}.tree{min-height:0;overflow:auto;overscroll-behavior:contain;font:11px ui-monospace,Menlo,monospace}.tree button{width:100%;min-height:27px;border:0;background:transparent;color:var(--muted);border-radius:6px;text-align:left;display:flex;align-items:center;gap:6px;padding:4px 6px}.tree button:hover,.tree button.on{background:var(--hover);color:var(--fg)}.tree .twist{width:9px;flex:0 0 auto;opacity:.55;font-size:8px}.tree .kind-untracked,.tree .kind-added{color:var(--green)}.tree .kind-modified{color:var(--amber)}.tree .kind-deleted{color:var(--red);text-decoration:line-through}.tree .kind-renamed{color:var(--blue)}
#tab-tree{grid-template-rows:auto minmax(110px,.8fr) auto minmax(180px,1.25fr)}#tab-findings,#tab-timeline{grid-template-rows:auto minmax(0,1fr)}.diff-head{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:7px;align-items:center;padding:5px 2px}.diff-title-wrap{min-width:0;display:flex;align-items:center;gap:8px}.diff-back{flex:0 0 auto;border:0;background:transparent;color:var(--muted);padding:3px 5px;border-radius:6px;font-size:10.5px}.diff-back:hover{color:var(--fg);background:var(--hover)}.diff-head b,#diff-title{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:10.5px ui-monospace,Menlo,monospace;color:var(--fg)}.diff-actions{display:flex;gap:4px}.diff-actions button{height:27px;border:1px solid var(--line);background:transparent;border-radius:7px;padding:0 7px;color:var(--muted);font-size:10px}.diff-actions button:hover{background:var(--hover);color:var(--fg)}.diff-actions .danger{color:var(--red)}.diff{min-height:0;overflow:auto;overscroll-behavior:contain;padding-bottom:14px;border:1px solid var(--line);border-radius:8px;background:var(--code);font:11px/1.5 ui-monospace,Menlo,monospace}.diff-file+.diff-file{border-top:1px solid var(--line-strong);margin-top:10px;padding-top:5px}.diff-file-head{position:sticky;top:0;z-index:2;padding:8px 10px;background:var(--surface-2);border-bottom:1px solid var(--line);color:var(--fg);font:600 11px ui-monospace,Menlo,monospace}.diff-loading{padding:14px;color:var(--faint);font-size:11px}.diff .hunk{color:var(--faint);padding:6px 8px 3px;background:var(--wash)}.diff .row{display:grid;grid-template-columns:36px 36px minmax(0,1fr)}.diff .ln{color:var(--ln);text-align:right;padding:0 6px;user-select:none}.diff .add{background:var(--diff-add-bg);color:var(--diff-add-fg)}.diff .del{background:var(--diff-del-bg);color:var(--diff-del-fg)}.diff .ctx{color:var(--diff-ctx)}.diff .code{white-space:pre-wrap;word-break:break-word;padding-right:7px}#file-view{margin:0;white-space:pre-wrap;font:11px/1.5 ui-monospace,Menlo,monospace;padding:10px;color:var(--muted);overflow:auto;border:1px solid var(--line);border-radius:8px;background:var(--code)}#preview{width:100%;height:100%;min-height:0;border:0;background:#fff;border-radius:8px}.compare{display:grid;grid-template-columns:1fr 1fr;gap:7px;padding:8px;font:11px ui-monospace,Menlo,monospace;overflow:auto}.find-row{width:100%;text-align:left;border:0;background:transparent;color:var(--muted);padding:7px;border-radius:7px;font-size:11px}.find-row:hover{background:var(--hover);color:var(--fg)}.change-list{display:none}.gate{display:none}

/* overlays */
.sheet{display:none;position:fixed;inset:0;z-index:50;background:var(--overlay);align-items:center;justify-content:center;padding:20px;backdrop-filter:blur(4px)}.sheet.open{display:flex}.sheet .card{width:min(640px,95vw);max-height:84vh;overflow:auto;overscroll-behavior:contain;background:var(--menu);border:1px solid var(--line-strong);border-radius:14px;padding:16px;box-shadow:var(--shadow)}.sheet h3{margin:0 0 12px;font-size:15px}.sheet label{display:block;color:var(--muted);font-size:11px;margin:9px 0 4px}.sheet input,.sheet select,.sheet textarea.plain{width:100%;background:var(--inset);border:1px solid var(--line);border-radius:8px;padding:8px;outline:0}.modal-actions{display:flex;justify-content:flex-end;gap:7px;flex-wrap:wrap;margin-top:12px}.modal-actions button{min-height:32px;border:1px solid var(--line);background:var(--surface);border-radius:8px;padding:0 10px;color:var(--muted)}.modal-actions button:hover{color:var(--fg);border-color:var(--line-strong)}.modal-actions .deny{color:var(--red)}
#modal{display:none;position:fixed;inset:0;z-index:60;background:var(--overlay);align-items:center;justify-content:center;padding:20px}#modal.open{display:flex}.dialog{width:min(520px,100%);background:var(--menu);border:1px solid var(--line-strong);border-radius:14px;padding:16px;box-shadow:var(--shadow)}.dialog h3{margin:0 0 7px;font-size:15px}.dialog .purpose{color:var(--muted);font-size:12px}.preview{max-height:240px;overflow:auto;overscroll-behavior:contain;white-space:pre-wrap;word-break:break-word;margin:11px 0 14px;padding:10px;background:var(--inset);border:1px solid var(--line);border-radius:8px;font:11px/1.5 ui-monospace,Menlo,monospace;color:var(--muted)}
.palette{display:none;position:fixed;z-index:65;inset:12vh 0 auto;margin:auto;width:min(560px,92vw);background:var(--menu);border:1px solid var(--line-strong);border-radius:13px;padding:7px;box-shadow:var(--shadow)}.palette.open{display:block}.palette input{width:100%;height:39px;background:var(--inset);border:1px solid var(--line);border-radius:8px;padding:0 10px;outline:0}.palette button{width:100%;min-height:34px;border:0;background:transparent;color:var(--muted);text-align:left;border-radius:8px;padding:6px 8px;font-size:11.5px}.palette button:hover{background:var(--hover);color:var(--fg)}

/* command browser */
.command-card{width:min(720px,95vw)!important;padding:0!important;overflow:hidden!important}.sheet-head{height:50px;padding:0 15px;border-bottom:1px solid var(--line);display:flex;align-items:center;justify-content:space-between}.sheet-head h3{margin:0}.sheet-head button{border:0;background:transparent;color:var(--muted);width:30px;height:30px;border-radius:7px}.sheet-head button:hover{background:var(--hover);color:var(--fg)}.command-body{padding:12px;display:grid;grid-template-rows:auto minmax(0,1fr);gap:9px;max-height:72vh}.command-body input{margin:0}.command-list{min-height:0;overflow:auto;overscroll-behavior:contain;display:grid;gap:3px}.command-row{display:grid;grid-template-columns:140px minmax(0,1fr) auto;gap:10px;align-items:start;border:0;background:transparent;border-radius:9px;padding:9px 10px;text-align:left;color:var(--muted)}.command-row:hover{background:var(--hover);color:var(--fg)}.command-code{font:11px ui-monospace,Menlo,monospace;color:var(--mono)}.command-desc{font-size:11.5px;line-height:1.4}.command-kind{font-size:9.5px;color:var(--faint);text-transform:uppercase;letter-spacing:.06em}

/* settings */
.settings-card{width:min(980px,96vw)!important;height:min(720px,92vh);max-height:92vh!important;padding:0!important;overflow:hidden!important;display:grid;grid-template-columns:190px minmax(0,1fr);background:var(--menu)!important}.settings-nav{border-right:1px solid var(--line);padding:13px 9px;display:flex;flex-direction:column;gap:3px;min-height:0}.settings-nav-head{display:flex;align-items:center;justify-content:space-between;padding:4px 7px 12px}.settings-nav-head b{font-size:13px}.settings-nav button[data-settings-tab]{height:33px;border:0;background:transparent;color:var(--muted);border-radius:8px;text-align:left;padding:0 9px;font-size:11.5px}.settings-nav button[data-settings-tab]:hover,.settings-nav button[data-settings-tab].on{background:var(--hover);color:var(--fg)}.settings-close{width:28px;height:28px;border:0;background:transparent;color:var(--muted);border-radius:7px}.settings-close:hover{background:var(--hover);color:var(--fg)}.settings-content{min-width:0;min-height:0;overflow:auto;overscroll-behavior:contain;padding:24px 26px 34px}.settings-panel{display:none;max-width:720px}.settings-panel.on{display:block}.settings-panel h2{margin:0 0 4px;font-size:18px;letter-spacing:-.03em}.settings-panel>.sub{margin:0 0 22px;color:var(--muted);font-size:12px;line-height:1.5}.setting-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:24px;align-items:center;padding:13px 0;border-top:1px solid var(--line)}.setting-copy b{display:block;font-size:12.5px;font-weight:580;margin-bottom:3px}.setting-copy span{display:block;color:var(--muted);font-size:11.5px;line-height:1.45}.setting-control{min-width:190px;display:flex;justify-content:flex-end}.setting-control .pick-menu{bottom:auto;top:36px;right:0;left:auto;max-height:300px;overflow:auto;overscroll-behavior:contain}.setting-control .pick-open{border-color:var(--line);background:var(--wash);min-width:180px;justify-content:space-between}.setting-control input[type=password]{width:240px;height:34px;background:var(--inset);border:1px solid var(--line);border-radius:8px;padding:0 9px}.settings-note{border:1px solid var(--line);background:var(--wash);border-radius:9px;padding:10px 11px;color:var(--muted);font-size:11.5px;line-height:1.5}.settings-note.warn{border-color:rgba(224,170,67,.22);background:rgba(224,170,67,.045)}
.usage-cards{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:14px 0 18px}.usage-card{border:1px solid var(--line);border-radius:10px;padding:10px;background:var(--wash)}.usage-card span{display:block;color:var(--faint);font-size:9.5px;text-transform:uppercase;letter-spacing:.06em;margin-bottom:6px}.usage-card .usage-cache{display:inline;color:var(--faint);font:400 11px ui-monospace,Menlo,monospace;margin-left:6px;text-transform:none;letter-spacing:0}.usage-card b{font:600 17px ui-monospace,Menlo,monospace;color:var(--fg)}.usage-chart{height:180px;border:1px solid var(--line);border-radius:10px;background:var(--code);padding:9px;margin-bottom:16px}.usage-chart svg{display:block;width:100%;height:100%;overflow:visible;color:var(--muted)}.usage-empty{height:100%;display:grid;place-items:center;color:var(--faint);font-size:11px}.breakdown{display:grid;gap:7px;margin:8px 0 20px}.break-row{display:grid;grid-template-columns:120px minmax(0,1fr) 90px;gap:9px;align-items:center;font-size:10.5px;color:var(--muted)}.break-track{height:6px;background:var(--chip);border-radius:999px;overflow:hidden}.break-fill{height:100%;background:var(--muted);border-radius:999px}.break-val{text-align:right;font:10.5px ui-monospace,Menlo,monospace;color:var(--faint)}
.skill-list{display:grid;gap:7px}.skill-row{border:1px solid var(--line);border-radius:9px;padding:10px 11px;background:var(--wash)}.skill-head{display:flex;align-items:center;gap:8px;margin-bottom:4px}.skill-head b{font-size:12px}.skill-source{padding:2px 6px;border-radius:999px;background:var(--chip);color:var(--faint);font-size:9.5px}.skill-desc{color:var(--muted);font-size:11.5px;line-height:1.45}.skill-origin{margin-top:5px;color:var(--faint);font:9.5px ui-monospace,Menlo,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.audit-list{display:grid;gap:5px}.audit-row{display:grid;grid-template-columns:120px 90px minmax(0,1fr);gap:8px;padding:7px 0;border-top:1px solid var(--line);color:var(--muted);font-size:10.5px}.audit-row code{color:var(--mono);font-size:10px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.connection-list{display:grid;gap:7px}.connection-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:16px;align-items:center;padding:11px 12px;border:1px solid var(--line);border-radius:10px;background:var(--wash)}.connection-row.active{border-color:rgba(143,183,255,.3);background:rgba(143,183,255,.045)}.connection-copy{min-width:0;display:grid;gap:3px}.connection-title{display:flex;align-items:center;gap:7px}.connection-title b{font-size:12.5px;font-weight:580}.connection-state{padding:2px 6px;border-radius:999px;background:var(--chip);color:var(--faint);font-size:9px;text-transform:uppercase;letter-spacing:.05em}.connection-state.ok{color:var(--green);background:rgba(85,216,140,.08)}.connection-state.active{color:var(--blue);background:rgba(143,183,255,.09)}.connection-meta{color:var(--faint);font:10px ui-monospace,Menlo,monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.connection-row button,.connection-editor button{height:30px;border:1px solid var(--line);border-radius:7px;background:var(--surface);color:var(--muted);padding:0 9px;font-size:10.5px}.connection-row button:hover,.connection-editor button:hover{color:var(--fg);border-color:var(--line-strong)}.connection-editor{margin-top:10px;padding:13px;border:1px solid var(--line-strong);border-radius:10px;background:var(--inset)}.connection-editor[hidden]{display:none}.connection-editor h3{margin:0 0 4px;font-size:13px}.connection-editor p{margin:0 0 10px;color:var(--muted);font-size:11px;line-height:1.45}.connection-editor label{display:grid;gap:5px;margin:9px 0;color:var(--muted);font-size:10.5px}.connection-editor input{width:100%;height:34px;background:var(--surface);border:1px solid var(--line);border-radius:8px;padding:0 9px;color:var(--fg);outline:0}.connection-editor .modal-actions{margin-top:10px}.connection-editor .danger{margin-right:auto;color:var(--red)}
#mode,#autonomy,#thinking,#review-depth,#review-lens,#term-timeout,#studio-author,#studio-review{position:absolute;opacity:0;pointer-events:none;width:0;height:0}.hidden-config{display:none!important}
.branch-menu{left:0;bottom:36px;min-width:220px;max-height:260px;overflow:auto;overscroll-behavior:contain;padding:5px}.branch-menu button,.ship-menu button{width:100%;border:0;background:transparent;color:var(--muted);padding:7px 9px;text-align:left;border-radius:7px;font-size:11px}.branch-menu button:hover,.ship-menu button:hover{background:var(--hover);color:var(--fg)}.ship-menu{right:0;bottom:36px;min-width:210px;padding:5px}.ship-wrap{position:relative}.meta-btn{height:29px;border:1px solid var(--line);background:transparent;border-radius:8px;padding:0 8px;color:var(--muted);font-size:10.5px}.meta-btn:hover{background:var(--hover);color:var(--fg)}

.task-state{display:flex;align-items:center;gap:12px;justify-content:space-between;padding:0 3px 8px;color:var(--muted);font-size:11px}.task-state button{border:1px solid var(--line);background:transparent;color:var(--fg);border-radius:7px;padding:5px 8px;font:inherit}.task-state[title]{cursor:help}
.command-group{font-size:11px;color:var(--faint);padding:12px 10px 4px;margin:0;font-weight:500}
/* resume picker */
.resume-picker{border-radius:14px;background:var(--menu);overflow:hidden;border:1px solid var(--line)}.resume-head{display:flex;justify-content:space-between;align-items:center;padding:11px 13px;border-bottom:1px solid var(--line)}.resume-head strong{font-size:12px;font-weight:600}.resume-head span{color:var(--faint);font-size:10.5px}.resume-list{padding:5px;max-height:330px;overflow:auto;overscroll-behavior:contain}.resume-chat{width:100%;border:0;background:transparent;color:var(--fg);padding:9px 10px;border-radius:8px;display:flex;align-items:center;gap:12px;text-align:left}.resume-chat:hover{background:var(--hover)}.resume-copy{min-width:0;flex:1;display:grid;gap:3px}.resume-copy strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;font-weight:500}.resume-copy span{color:var(--faint);font-size:10px}.resume-arrow{color:var(--faint);font-size:18px}.resume-empty{padding:18px 12px;color:var(--faint);text-align:center;font-size:11px}

@media(max-width:1100px){.shell,.shell.changes-off{grid-template-columns:var(--rail-w) minmax(0,1fr)}.shell.rail-off,.shell.rail-off.changes-off{grid-template-columns:minmax(0,1fr)}.gutter{display:none}.changes{display:none}.shell:not(.changes-off) .changes,.changes.open{display:grid;position:fixed;inset:0 0 0 auto;width:min(420px,100%);z-index:40;box-shadow:-18px 0 50px rgba(0,0,0,.45)}}
.rail-dismiss,.rail-backdrop{display:none}
@media(max-width:760px){.rail-dismiss{display:block;margin-left:auto}.shell:not(.rail-off) .rail-backdrop{display:block;position:fixed;inset:0;z-index:44;background:rgba(0,0,0,.5);border:0}:root{--top-h:46px}.shell,.shell.rail-off,.shell.changes-off,.shell.rail-off.changes-off{grid-template-columns:1fr}.rail{display:none}.shell:not(.rail-off) .rail{display:flex;position:fixed;inset:0 auto 0 0;width:min(285px,88vw);z-index:45;box-shadow:20px 0 50px rgba(0,0,0,.5)}.topbar{padding:0 10px}.top-actions .toolbar-label{display:none}.top-actions{gap:2px}.toolbar-btn{padding:0 7px}.dock{padding:6px 9px calc(10px + env(safe-area-inset-bottom))}.composer{border-radius:15px}.composer-line textarea{font-size:16px;min-height:46px}.composer-foot{padding-top:2px}.composer-left{flex-wrap:wrap}.composer-left .pick[data-pick="autonomy"] .pick-open{max-width:120px}#model-open{max-width:155px}.prompt{max-width:90%;font-size:13.5px}#feed{padding:22px 15px 30px}.settings-card{width:100vw!important;height:100dvh;max-height:100dvh!important;border-radius:0!important;border:0!important;grid-template-columns:1fr}.settings-nav{border-right:0;border-bottom:1px solid var(--line);padding:8px;display:grid;grid-template-columns:1fr auto;gap:5px}.settings-nav-head{grid-column:1/-1;padding:2px 4px 4px}.settings-nav button[data-settings-tab]{display:none}.settings-nav button[data-settings-tab].on{display:none}.settings-mobile-tabs{display:flex!important;grid-column:1/-1;gap:3px;overflow:auto;padding-bottom:1px}.settings-mobile-tabs button{display:block!important;flex:0 0 auto;height:29px!important;padding:0 8px!important}.settings-content{padding:18px 15px 30px}.setting-row{grid-template-columns:1fr;gap:8px}.setting-control{justify-content:flex-start;min-width:0}.setting-control .pick-open{width:100%;max-width:100%}.setting-control .pick{width:100%}.setting-control .pick-menu{left:0;right:auto;width:100%;max-width:100%}.usage-cards{grid-template-columns:1fr 1fr}.break-row{grid-template-columns:88px minmax(0,1fr) 68px}.command-row{grid-template-columns:110px minmax(0,1fr)}.command-kind{display:none}.sheet{padding:0}.command-card{width:100vw!important;height:100dvh;max-height:100dvh!important;border-radius:0!important}.command-body{max-height:calc(100dvh - 50px)}#empty{margin-top:12vh;padding:0 18px}.top-status{display:none}.diff-head{min-height:39px;gap:6px}.diff-title-wrap{overflow:hidden}#diff-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.diff-actions{overflow-x:auto;max-width:52vw;scrollbar-width:none}.diff-actions::-webkit-scrollbar{display:none}.diff-actions button{flex:0 0 auto}.diff,#file-view{border-radius:10px;font-size:10.5px}.diff .row{grid-template-columns:30px 30px minmax(0,1fr)}.diff .ln{padding:0 4px}.diff-file-head{padding:8px}.resume-picker{width:100%;margin:12px 0 24px;border-radius:12px}.resume-list{max-height:min(360px,48dvh)}.resume-chat{min-height:48px}}
@media(max-width:620px){#model-menu{position:fixed;inset:auto 8px calc(76px + env(safe-area-inset-bottom)) 8px;width:auto;max-height:min(500px,70dvh)}.model-columns,.model-option{grid-template-columns:minmax(140px,1fr) 68px 68px;gap:7px}.model-columns{padding-inline:10px}.model-summary{grid-template-columns:minmax(0,1fr) auto;gap:10px}.model-summary-note{grid-column:1/-1}.model-meta{max-width:48vw}}

/* A turn keeps one live operation in place; history belongs to that turn. */
.activity{gap:7px;margin:12px 0 18px}.tool-group{color:var(--muted);font-size:12px}
.tool-group>summary{display:flex;align-items:center;gap:9px;list-style:none;cursor:pointer;padding:7px 0;min-height:30px;width:fit-content;max-width:100%}
.tool-group>summary::-webkit-details-marker{display:none}.tool-current{font-weight:500}.tool-count{font-size:10.5px;color:var(--faint);margin-left:5px}.tool-caret{color:var(--faint);transition:transform .15s}.tool-group[open] .tool-caret{transform:rotate(180deg)}
.tool-group.running>summary .tool-current{background:linear-gradient(100deg,var(--muted) 25%,var(--fg) 48%,var(--muted) 72%);background-size:220% 100%;background-clip:text;-webkit-background-clip:text;color:transparent;animation:tool-glimmer 2s linear infinite}
.tool-group.running>summary .tool-dot{background:var(--amber);animation:tool-pulse 1.8s ease-in-out infinite}.tool-group.failed>summary .tool-dot{background:var(--red)}
.tool-history{margin:5px 0 8px 3px;padding:4px 0 4px 15px;border-left:1px solid var(--line);max-height:360px;overflow:auto}.tool-history .tool-event summary{width:100%;min-height:30px}.tool-phase{margin-left:auto}.tool-detail{overflow-wrap:anywhere}
.think>div.thinking-stream{font-size:11.5px;line-height:1.65;max-height:144px;overflow:auto;overscroll-behavior:contain;padding:0 12px 0 10px;color:var(--muted);scrollbar-width:thin}.think.live>summary .tool-dot{animation:tool-pulse 1.8s ease-in-out infinite}
.jump-latest{position:fixed;bottom:158px;left:50%;z-index:12;transform:translateX(-50%);border:1px solid var(--line-strong);border-radius:20px;background:var(--menu);color:var(--fg);padding:8px 14px;font-size:12px;box-shadow:var(--shadow)}.jump-latest[hidden]{display:none}
button:focus-visible,summary:focus-visible{outline:2px solid var(--muted);outline-offset:3px}.reply{line-height:1.75}.tool-name{font-family:inherit}
@keyframes tool-glimmer{from{background-position:200% 0}to{background-position:-20% 0}}@keyframes tool-pulse{50%{opacity:.35}}
@media(prefers-reduced-motion:reduce){.tool-group.running>summary .tool-current{animation:none;background:none;color:var(--fg)}.tool-group.running>summary .tool-dot,.think.live>summary .tool-dot{animation:none}}
</style>
</head>
<body${remote ? ' class="remote"' : ''}>
<div class="shell">
  <button class="rail-backdrop" id="rail-backdrop" aria-label="Close navigation" tabindex="-1"></button>
  <aside class="rail">
    <div class="rail-top">
      <div class="brand"><div class="mark" title="CritiqueCode">C</div><span>CritiqueCode</span></div>
      <button type="button" class="rail-dismiss toolbar-btn" id="close-rail" aria-label="Close navigation">×</button>
    </div>
    <button type="button" class="plus" id="new-session" title="New session">
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M7 2v10M2 7h10" stroke="currentColor" stroke-width="1.4"/></svg>
      New chat
    </button>
    <div class="rail-search">
      <svg width="13" height="13" viewBox="0 0 14 14" fill="none"><circle cx="6" cy="6" r="3.8" stroke="currentColor"/><path d="m9 9 3 3" stroke="currentColor"/></svg>
      <input id="session-search" class="search" placeholder="Search chats" autocomplete="off">
    </div>
    <div id="sessions"></div>
    <div class="rail-footer">
      <button type="button" id="fork-session" title="Fork this conversation">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M5 3v5m0 0c0 2 1.5 3 3.5 3H11m-6-3c0-2 1.5-3 3.5-3H11" stroke="currentColor"/><circle cx="4" cy="2.5" r="1.4" stroke="currentColor"/><circle cx="12" cy="4.5" r="1.4" stroke="currentColor"/><circle cx="12" cy="11.5" r="1.4" stroke="currentColor"/></svg>
        Fork chat
      </button>
      <button type="button" id="rail-settings">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="2.2" stroke="currentColor"/><path d="M8 2.2v1.3M8 12.5v1.3M13.8 8h-1.3M3.5 8H2.2M12.1 3.9l-.9.9M4.8 11.2l-.9.9M12.1 12.1l-.9-.9M4.8 4.8l-.9-.9" stroke="currentColor"/></svg>
        Settings
      </button>
      <div class="repo-mini" title="${repositoryRoot}">${repositoryName} · ${branch}</div>
    </div>
  </aside>

  <div class="stage">
    <header class="topbar">
      <div class="topbar-left">
        <button type="button" class="icon-btn" id="toggle-rail" title="Chats" aria-label="Toggle chats">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none"><rect x="2" y="2.5" width="12" height="11" rx="1.7" stroke="currentColor"/><path d="M5.5 3v10" stroke="currentColor"/></svg>
        </button>
        <button type="button" class="icon-btn top-new-chat" id="top-new-session" title="New chat" aria-label="New chat">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none"><path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
        </button>
        <div class="session-title" id="session-title"><span id="session-label">New session</span></div>
      </div>
      <div class="top-actions">
        <span class="top-status" id="status" hidden></span>
        <button type="button" class="toolbar-btn" id="changes-pill" title="Open workspace">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M3 4h10M3 8h10M3 12h10" stroke="currentColor"/><circle cx="5" cy="4" r="1" fill="currentColor"/><circle cx="11" cy="8" r="1" fill="currentColor"/></svg>
          <span class="toolbar-label">Changes</span><span class="count" id="changes-count">0</span>
          <span hidden id="changes-plus">+0</span><span hidden id="changes-minus">−0</span>
        </button>
        <button type="button" class="icon-btn" id="toggle-term" title="Terminal" aria-label="Toggle terminal">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none"><rect x="1.7" y="2.5" width="12.6" height="10.5" rx="1.5" stroke="currentColor"/><path d="m4 6 2 2-2 2M8 10h3" stroke="currentColor"/></svg>
        </button>
        <button type="button" class="icon-btn" id="toggle-changes" title="Workspace" aria-label="Toggle workspace">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none"><path d="M2.2 3.3h11.6v9.4H2.2zM10.2 3.3v9.4" stroke="currentColor"/></svg>
        </button>
        <button type="button" class="icon-btn" id="studio-open" title="Settings" aria-label="Settings">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="2.2" stroke="currentColor"/><path d="M8 2.2v1.3M8 12.5v1.3M13.8 8h-1.3M3.5 8H2.2M12.1 3.9l-.9.9M4.8 11.2l-.9.9M12.1 12.1l-.9-.9M4.8 4.8l-.9-.9" stroke="currentColor"/></svg>
        </button>
        <button type="button" class="icon-btn" id="stop" title="Stop run" aria-label="Stop" hidden>■</button>
      </div>
      <span id="files-badge" hidden></span><span id="cost" hidden></span><span id="auto-badge" hidden></span><span id="watch-badge" hidden></span><span id="model-badge" hidden></span><span id="review-badge" hidden></span>
    </header>

    <main>
      <div id="empty">
        <h1>What are we building?</h1>
        <p>Ask CritiqueCode to implement, debug, explain, or review this repository. Type <strong>/</strong> for commands and skills, or <strong>@</strong> to attach files and other chats.</p>
        <div class="empty-actions">
          <button type="button" data-starter="Review the current changes and tell me what needs fixing">Review current changes</button>
          <button type="button" data-starter="Explain this repository and its main architecture">Explain the repository</button>
          <button type="button" id="empty-commands">Browse commands</button>
        </div>
      </div>
      <div id="feed"></div>
    </main>

    <div class="term" id="term">
      <header>
        <span>Terminal · repo root</span>
        <span>
          <label class="always-row"><input type="checkbox" id="term-bg"> background</label>
          <div class="pick" data-pick="term-timeout">
            <button type="button" class="pick-open" id="term-timeout-open" aria-haspopup="listbox" aria-expanded="false">60s <span class="caret">▾</span></button>
            <div class="pick-menu" id="term-timeout-menu"></div>
            <select id="term-timeout" aria-label="Timeout"><option value="60000">60s</option><option value="180000">3m</option><option value="600000">10m</option></select>
          </div>
          <button type="button" id="term-clear">Clear</button>
        </span>
      </header>
      <pre id="term-out"></pre>
      <form id="term-form"><input id="term-input" autocomplete="off" spellcheck="false" placeholder="Run a command in this repository…"></form>
    </div>

    <div class="dock">
      <div class="task-state" id="task-state" role="status"><span id="task-state-label">Ready for a task</span><button type="button" id="task-next" hidden></button></div>
      <div class="composer">
        <div id="mention"><div id="mention-list"></div></div>
        <div class="composer-line">
          <div class="cmds">
            <button type="button" class="plus-btn" id="cmd-open" aria-haspopup="menu" aria-expanded="false" title="Add context or browse commands">+</button>
            <div class="cmd-pop" id="cmd-pop" role="menu">
              <button type="button" id="commands-open">Commands &amp; skills…</button>
              <button type="button" id="attach">Attach repository path…</button>
              <button type="button" data-cmd="/login">Login / connect inference</button>
            </div>
          </div>
          <textarea id="input" rows="1" placeholder="Message CritiqueCode… Paste or drop an image." title="Type / for commands and skills, @ to add context. Paste a screenshot to attach it."></textarea>
          <button type="button" class="mic-btn" id="voice" title="Voice input" aria-label="Voice input">
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none"><rect x="5" y="2" width="4" height="7" rx="2" stroke="currentColor" stroke-width="1.2"/><path d="M3.5 7.5a3.5 3.5 0 0 0 7 0M7 11v1.5" stroke="currentColor" stroke-width="1.2"/></svg>
          </button>
        </div>
        <div class="chips" id="ref-chips"></div>
        <div class="queue" id="queue" hidden><div id="queue-list"></div><div class="queue-bar"><span id="queue-label"></span><div><button type="button" id="queue-clear">Clear</button><button type="button" class="now" id="queue-send">Send now</button></div></div></div>
        <div class="composer-foot">
          <div class="composer-left">
            <div class="pick" data-pick="mode">
              <button type="button" class="pick-open" id="mode-open" aria-haspopup="listbox" aria-expanded="false">Agent <span class="caret">▾</span></button>
              <div class="pick-menu" id="mode-menu"></div>
              <select id="mode" aria-label="Mode"><option value="agent">Build</option><option value="ask">Ask</option></select>
            </div>
            <div class="pick" data-pick="autonomy">
              <button type="button" class="pick-open autonomy-pill" id="autonomy-open" aria-haspopup="listbox" aria-expanded="false">Ask <span class="caret">▾</span></button>
              <div class="pick-menu" id="autonomy-menu"></div>
              <select id="autonomy" aria-label="Approval mode"><option value="ask">Ask before commands</option><option value="auto">Auto approve</option></select>
            </div>
            <div class="model-wrap pick">
              <button type="button" id="model-open" aria-haspopup="listbox" aria-expanded="false">${modelShort} <span class="caret">▾</span></button>
              <div id="model-menu" role="dialog" aria-label="Choose author model">
                <label class="model-search" for="model-filter"><span aria-hidden="true">⌕</span><input id="model-filter" placeholder="Search models…" autocomplete="off"><kbd>⌘K</kbd></label>
                <div class="model-columns" aria-hidden="true"><span>Model</span><span>Input / 1M</span><span>Output / 1M</span></div>
                <div id="model-list" role="listbox" aria-label="Author models"></div>
                <div class="model-summary" aria-live="polite">
                  <span><small>Selected</small><strong id="model-summary-name">${modelShort}</strong></span>
                  <span class="model-summary-rate"><small>Input / 1M</small><strong id="model-summary-input">—</strong></span>
                  <span class="model-summary-rate"><small>Output / 1M</small><strong id="model-summary-output">—</strong></span>
                  <span class="model-summary-note" id="model-summary-note"></span>
                </div>
              </div>
              <select id="model" aria-label="Author model">${options}</select>
            </div>
          </div>
          <div class="composer-right">
            <button type="button" id="review-run" title="Run an independent review">Review</button>
            <button type="button" id="send" aria-label="Send" title="Send">
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none"><path d="M8 13V3m0 0L4.5 6.5M8 3l3.5 3.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>

  <div class="gutter" id="gutter" title="Resize workspace"></div>
  <aside class="changes" id="changes-pane">
    <header>
      <h2>Workspace</h2>
      <button type="button" class="icon-btn" id="close-changes" title="Close workspace" aria-label="Close workspace">×</button>
      <div class="sum" id="changes-sum">${branch}</div>
      <ol class="gate" id="ship-gate"></ol>
    </header>
    <div class="work-tabs"><button type="button" data-tab="tree" class="on">Files</button><button type="button" data-tab="findings">Findings</button><button type="button" data-tab="timeline">History</button><button type="button" data-tab="compare">Compare</button></div>
    <div class="work-stack">
      <div class="workspace" id="tab-tree">
        <input id="grep" placeholder="Find file or text…">
        <div class="tree" id="tree"></div>
        <div class="diff-head">
          <div class="diff-title-wrap">
            <button type="button" id="all-changes" class="diff-back" hidden>← All changes</button>
            <b id="diff-title">Working changes</b>
          </div>
          <div class="diff-actions"><button type="button" id="accept-file">Keep</button><button type="button" id="reject-file" class="danger">Discard</button><button type="button" id="commit">Commit</button><button type="button" id="undo" title="Soft undo last commit">Undo</button></div>
        </div>
        <div class="diff" id="diff"><div class="diff-loading">Open Workspace to inspect working-tree diffs.</div></div>
        <pre id="file-view" hidden></pre><iframe id="preview" hidden sandbox="allow-same-origin" title="Preview"></iframe>
      </div>
      <div class="workspace" id="tab-findings" hidden><input id="find-filter" placeholder="Filter findings…"><div id="find-list" class="tree"></div></div>
      <div class="workspace" id="tab-timeline" hidden><div id="timeline" class="tree"></div></div>
      <div class="compare" id="tab-compare" hidden><div id="compare-left"></div><div id="compare-right"></div></div>
    </div>
    <div class="change-list" id="change-list"></div>
  </aside>
</div>

<div id="modal"><div class="dialog"><h3>Run this command?</h3><div class="purpose" id="exec-purpose"></div><div class="preview" id="exec-preview"></div><div class="modal-actions"><button type="button" class="deny" id="deny">Deny</button><button type="button" id="always-prefix">Allow prefix</button><button type="button" id="always-session">Approve for session</button><button type="button" id="always">Always approve</button><button type="button" id="approve">Approve once</button></div></div></div>

<div class="palette" id="palette"><input id="palette-q" placeholder="Commands and skills…" autocomplete="off"><div id="palette-list"></div></div>

<div class="sheet" id="command-sheet"><div class="card command-card">
  <div class="sheet-head"><h3>Commands &amp; skills</h3><button type="button" id="close-commands" aria-label="Close">×</button></div>
  <div class="command-body"><input id="command-search" placeholder="Search commands and skills…" autocomplete="off"><div id="command-list" class="command-list"></div></div>
</div></div>

<div class="sheet" id="legend-sheet"><div class="card"><h3>Trust &amp; verification</h3><div id="legend-body"></div><div class="modal-actions"><button type="button" id="close-legend">Close</button></div></div></div>

<div class="sheet" id="studio-sheet"><div class="card settings-card">
  <nav class="settings-nav">
    <div class="settings-nav-head"><b>Settings</b><button type="button" class="settings-close" id="close-studio" aria-label="Close settings">×</button></div>
    <div class="settings-mobile-tabs" style="display:contents">
      <button type="button" class="on" data-settings-tab="general">General</button>
      <button type="button" data-settings-tab="models">Models</button>
      <button type="button" data-settings-tab="usage">Usage</button>
      <button type="button" data-settings-tab="skills">Skills</button>
      <button type="button" data-settings-tab="approvals">Approvals</button>
      <button type="button" data-settings-tab="connections">Connections</button>
    </div>
  </nav>
  <div class="settings-content">
    <section class="settings-panel on" data-settings-panel="general">
      <h2>General</h2><p class="sub">Keep the chat surface quiet; the controls that matter less live here.</p>
      <div class="setting-row"><div class="setting-copy"><b>Thinking level</b><span>How much reasoning budget the author can use.</span></div><div class="setting-control"><div class="pick" data-pick="thinking"><button type="button" class="pick-open" id="thinking-open" aria-haspopup="listbox" aria-expanded="false">Medium <span class="caret">▾</span></button><div class="pick-menu" id="thinking-menu"></div><select id="thinking" aria-label="Thinking level"></select></div></div></div>
      <div class="setting-row"><div class="setting-copy"><b>Appearance</b><span>Switch between dark and light surfaces.</span></div><div class="setting-control"><label class="always-row"><input type="checkbox" id="theme-light"> Light mode</label></div></div>
      <div class="setting-row"><div class="setting-copy"><b>Command approval</b><span>Ask before commands prompts for each run unless you approved that exact command for this session.</span></div><div class="setting-control"><label class="always-row"><input type="checkbox" id="always-approve"> Always approve</label></div></div>
      <div class="setting-row"><div class="setting-copy"><b>Repository</b><span>${repositoryRoot}</span></div><div class="setting-control"><span class="repo-mini">${branch}</span></div></div>
      <div class="setting-row"><div class="setting-copy"><b>Web surface</b><span>${listenTitle}</span></div><div class="setting-control"><span class="repo-mini">${listenLabel} ${listen}</span></div></div>
      ${portalLabel ? `<div class="setting-row"><div class="setting-copy"><b>Remote portals</b><span>Outbound control links; the author still runs on this machine.</span></div><div class="setting-control"><span class="repo-mini">${escapeHtml(portalLabel)}</span></div></div>` : ''}
      <div class="hidden-config"><select id="review-depth"><option value="standard">standard</option><option value="quick">quick</option><option value="paranoid">paranoid</option></select><select id="review-lens"><option value="general">general</option><option value="security">security</option><option value="performance">performance</option><option value="reliability">reliability</option><option value="stress">stress</option></select><div id="review-depth-menu"></div><button id="review-depth-open"></button><div id="review-lens-menu"></div><button id="review-lens-open"></button></div>
    </section>

    <section class="settings-panel" data-settings-panel="models">
      <h2>Models</h2><p class="sub">Choose who implements changes and who reviews them. Different models can provide a second perspective.</p>
      <div class="setting-row"><div class="setting-copy"><b>Author model</b><span>Writes and edits the repository.</span></div><div class="setting-control"><div class="pick" data-pick="studio-author"><button type="button" class="pick-open" id="studio-author-open" aria-haspopup="listbox" aria-expanded="false">Author <span class="caret">▾</span></button><div class="pick-menu" id="studio-author-menu"></div><select id="studio-author" aria-label="Author model"></select></div></div></div>
      <div class="setting-row"><div class="setting-copy"><b>Review model</b><span>Prefer a different model family for genuinely independent review.</span></div><div class="setting-control"><div class="pick" data-pick="studio-review"><button type="button" class="pick-open" id="studio-review-open" aria-haspopup="listbox" aria-expanded="false">Review <span class="caret">▾</span></button><div class="pick-menu" id="studio-review-menu"></div><select id="studio-review" aria-label="Review model"></select></div></div></div>
      <div id="studio-indep" class="settings-note"></div>
    </section>

    <section class="settings-panel" data-settings-panel="usage">
      <h2>Usage</h2><p class="sub">Token and cost usage for this loaded chat, plus server-side phase/model totals when available.</p>
      <div class="usage-cards"><div class="usage-card"><span>Input</span><b id="usage-input">0</b><span class="usage-cache" id="usage-cache"></span></div><div class="usage-card"><span>Output</span><b id="usage-output">0</b></div><div class="usage-card"><span>Reasoning</span><b id="usage-reason">0</b></div><div class="usage-card"><span>Cost</span><b id="usage-cost">$0.00</b></div></div>
      <div class="usage-chart" id="usage-chart"><div class="usage-empty">Usage appears here as model calls complete.</div></div>
      <h3>By phase</h3><div class="breakdown" id="usage-phase"></div>
      <h3>By model</h3><div class="breakdown" id="usage-model"></div>
      <pre id="cost-panel" hidden></pre>
    </section>

    <section class="settings-panel" data-settings-panel="skills">
      <h2>Skills</h2><p class="sub">Skills extend the author with repository- or agent-specific guidance.</p>
      <div class="settings-note">Repository and agent skills are treated as guidance, not as permission to execute commands or as proof that a check passed. That safety rule applies once here instead of being repeated as every skill's description.</div>
      <div id="skill-list" class="skill-list" style="margin-top:10px"></div>
    </section>

    <section class="settings-panel" data-settings-panel="approvals">
      <h2>Approvals</h2><p class="sub">Recent command approval decisions on this machine.</p>
      <h3>Commands allowed this session</h3><div id="approval-patterns"></div>
      <div id="audit-panel" class="audit-list"></div>
    </section>

    <section class="settings-panel" data-settings-panel="connections">
      <h2>Connections</h2><p class="sub">Connect more than one provider and switch between them here. Keys are stored only on this machine.</p>
      <div id="connection-list" class="connection-list"></div>
      <div id="connection-editor" class="connection-editor" hidden>
        <h3 id="connection-editor-title">Connect provider</h3><p id="connection-editor-copy"></p>
        <div id="custom-provider-fields" hidden><label>Name<input id="custom-provider-name" autocomplete="off" placeholder="Local model server"></label><label>Base URL<input id="custom-provider-url" type="url" autocomplete="off" placeholder="https://api.example.com/v1"></label></div>
        <label>API key<input id="key-value" type="password" autocomplete="off" placeholder="Paste key" aria-label="Provider API key"></label>
        <div class="modal-actions"><button type="button" class="danger" id="remove-key" hidden>Disconnect</button><button type="button" id="cancel-key">Cancel</button><button type="button" id="save-key">Connect and use</button></div>
      </div>
    </section>
  </div>
</div></div>

<div class="sheet" id="commit-sheet"><div class="card"><h3 id="commit-sheet-title">Commit</h3><label id="commit-branch-wrap" hidden>Branch name<input id="commit-branch" autocomplete="off"></label><label>Message</label><textarea class="plain" id="commit-msg" rows="6"></textarea><div class="modal-actions"><button type="button" id="commit-cancel">Cancel</button><button type="button" id="commit-go">Commit</button></div></div></div>
<div class="sheet" id="import-sheet"><div class="card"><h3>Import into repository</h3><label>Repo-relative path</label><input id="import-path"><div class="modal-actions"><button type="button" id="import-cancel">Cancel</button><button type="button" id="import-go">Write file</button></div></div></div>
<script type="application/json" id="boot">${bootJson}</script>
<script type="application/json" id="model-icons">${iconsJson}</script>
<script type="application/json" id="thinking-boot">${thinkingJson}</script>
<script>
window.CRITIQUE_CODE_TOKEN = "__CRITIQUE_CODE_TOKEN__";
(function () {
  var TOKEN = window.CRITIQUE_CODE_TOKEN;
  var boot = {};
  var thinkingBoot = { current: "medium", levels: [] };
  var iconMap = {};
  try { boot = JSON.parse(document.getElementById("boot").textContent || "{}"); } catch (e) {}
  try { thinkingBoot = JSON.parse(document.getElementById("thinking-boot").textContent || "{}"); } catch (e) {}
  try { iconMap = JSON.parse(document.getElementById("model-icons").textContent || "{}"); } catch (e) {}
  var contextCap = 200000;
  var lastEventId = 0;
  var findings = [];
  var pendingImport = null;
  var emptyEl = document.getElementById("empty");
  var feedEl = document.getElementById("feed");
  var filesBadge = document.getElementById("files-badge");
  var modelEl = document.getElementById("model");
  var modelBadge = document.getElementById("model-badge");
  var inputEl = document.getElementById("input");
  var sendEl = document.getElementById("send");
  if (!inputEl || !sendEl || !feedEl) return;
  var modalEl = document.getElementById("modal");
  var purposeEl = document.getElementById("exec-purpose");
  var previewEl = document.getElementById("exec-preview");
  var alwaysEl = document.getElementById("always-approve");
  var sessionsEl = document.getElementById("sessions");
  var sessionTitleEl = document.getElementById("session-title");
  var activeSessionId = null;
  var refs = [];
  var pendingImages = [];
  var sessionMentions = [];
  var treePaths = [];
  var collapsedDirs = {};
  var fileKinds = {};
  var currentBranch = ${JSON.stringify(input.branch)};
  var commitCreatesBranch = false;
  var mentionIndex = 0;
  var mentionItems = [];
  var slashSkills = boot.skills || [];
  var suggestMode = "";
  var selectedPath = "";
  var allSessions = [];
  var tokensIn = 0;
  var tokensOut = 0;
  var tokensReason = 0;
  var tokensCache = 0;
  var lastCache = 0;
  var snapshotCache = 0;
  var contextUsed = 0;
  var lastInput = 0;
  var lastOutput = 0;
  var lastReason = 0;
  var costUsd = 0;
  var busy = false;
  var promptQueue = [];
  var applyingSnapshot = false;
  var usageHistory = [];
  var studioCosts = null;
  var workspaceRefreshTimer = null;
  var workspacePollTimer = null;
  var thinkingStartedAt = 0;
  var thinkingTimer = null;
  var selectedConnectionKind = "";
  var connectionRows = boot.credentials || [];
  var thinkingEl = document.getElementById("thinking");
  if (thinkingEl) {
    (thinkingBoot.levels || []).forEach(function (level) {
      var opt = document.createElement("option");
      opt.value = level.id;
      opt.textContent = level.label;
      if (level.id === thinkingBoot.current) opt.selected = true;
      thinkingEl.appendChild(opt);
    });
  }

  function setStatus(text, kind) {
    var el = document.getElementById("status");
    if (!el) return;
    if (!text) {
      el.hidden = true;
      el.textContent = "";
      el.className = "badge";
      return;
    }
    el.hidden = false;
    el.textContent = text;
    el.className = kind === "err" ? "badge err" : "badge";
  }

  function on(id, type, fn) {
    var el = document.getElementById(id);
    if (el) el.addEventListener(type, fn);
    return el;
  }

  function readError(res, fallback) {
    return res.json().then(function (body) {
      return (body && (body.error || body.message)) || fallback;
    }).catch(function () { return fallback; });
  }

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  ${renderMarkdownRuntime.toString().replace(/\brenderMarkdownRuntime\b/g, 'renderMd')}
  var turnEl = null;
  var assistantEl = null;
  var followOutput = true;
  var replyFrame = null;
  var dirtyReplies = new Set();
  var pendingExecId = null;
  var pendingExecDigest = null;
  var es = null;
  var reconnectTimer = null;

  function headers() {
    return { "content-type": "application/json", "x-critique-code-token": TOKEN };
  }

  function api(method, path, body) {
    return fetch(path, {
      method: method,
      headers: headers(),
      body: body ? JSON.stringify(body) : undefined
    });
  }

  function showFeed() {
    if (emptyEl) emptyEl.style.display = "none";
    feedEl.className = "on";
  }

  function modelIconHtml(option) {
    var provider = option && (option.getAttribute("data-provider") || "") || "other";
    var raw = iconMap[provider] || iconMap.other || "";
    if (raw) return raw;
    var label = option && (option.text || option.value) || provider || "model";
    var letter = String(label).replace(/^[^a-z0-9]+/i, "").charAt(0).toUpperCase() || "M";
    return "<span class=\\"model-fallback\\" aria-hidden=\\"true\\">" + esc(letter) + "</span>";
  }

  function setPickLabel(openId, text, iconHtml) {
    var open = document.getElementById(openId);
    if (!open) return;
    open.innerHTML = (iconHtml || "") + "<span>" + text + "</span><span class=\\"caret\\">▾</span>";
  }

  function setModel(id) {
    if (!id) return;
    if (modelEl) {
      modelEl.value = id;
      if (modelEl.value !== id) {
        for (var i = 0; i < modelEl.options.length; i++) {
          if (modelEl.options[i].value === id || "critique/" + modelEl.options[i].value === id) {
            modelEl.selectedIndex = i;
            break;
          }
        }
      }
    }
    var option = modelEl && modelEl.options[modelEl.selectedIndex];
    var label = option && option.text ? option.text : String(id).replace(/^openrouter\\//, "").replace(/^critique\\/critique\\//, "critique/");
    if (modelBadge) {
      modelBadge.innerHTML = modelIconHtml(option) + " " + label;
      modelBadge.title = id;
    }
    setPickLabel("model-open", label, modelIconHtml(option));
    renderModelList();
  }

  function renderModelList() {
    var list = document.getElementById("model-list");
    var filter = document.getElementById("model-filter");
    if (!list || !modelEl) return;
    var q = (filter && filter.value || "").toLowerCase();
    list.innerHTML = "";
    var visible = 0;
    for (var i = 0; i < modelEl.options.length; i++) {
      var option = modelEl.options[i];
      var label = option.text || option.value;
      var provider = option.getAttribute("data-provider") || "provider";
      if (q && label.toLowerCase().indexOf(q) < 0 && option.value.toLowerCase().indexOf(q) < 0 && provider.toLowerCase().indexOf(q) < 0) continue;
      visible += 1;
      var inputPrice = option.getAttribute("data-input-price") || "—";
      var outputPrice = option.getAttribute("data-output-price") || "—";
      var pricingNote = option.getAttribute("data-pricing-note") || "Billed by provider";
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = option.selected ? "on" : "";
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", option.selected ? "true" : "false");
      btn.innerHTML = "<span class=\\"model-option\\"><span class=\\"model-identity\\">" + modelIconHtml(option)
        + "<span class=\\"model-copy\\"><span class=\\"model-name\\">" + esc(label) + "</span><span class=\\"model-meta\\">"
        + esc(provider + " · " + pricingNote) + "</span></span></span><span class=\\"model-rate" + (inputPrice === "—" ? " muted" : "") + "\\">"
        + esc(inputPrice) + "</span><span class=\\"model-rate" + (outputPrice === "—" ? " muted" : "") + "\\">" + esc(outputPrice) + "</span></span>";
      btn.addEventListener("click", function (value) {
        return function () {
          modelEl.value = value;
          modelEl.dispatchEvent(new Event("change"));
          closeModelMenu();
        };
      }(option.value));
      list.appendChild(btn);
    }
    if (!visible) {
      var empty = document.createElement("div");
      empty.className = "model-empty";
      empty.textContent = "No models match “" + (filter && filter.value || "") + "”.";
      list.appendChild(empty);
    }
    var selected = modelEl.options[modelEl.selectedIndex];
    var summaryName = document.getElementById("model-summary-name");
    var summaryInput = document.getElementById("model-summary-input");
    var summaryOutput = document.getElementById("model-summary-output");
    var summaryNote = document.getElementById("model-summary-note");
    if (selected) {
      if (summaryName) summaryName.textContent = selected.text || selected.value;
      if (summaryInput) summaryInput.textContent = selected.getAttribute("data-input-price") || "—";
      if (summaryOutput) summaryOutput.textContent = selected.getAttribute("data-output-price") || "—";
      if (summaryNote) summaryNote.textContent = selected.getAttribute("data-pricing-note") || "Price is billed by your provider.";
    }
  }

  function closeModelMenu() {
    var menu = document.getElementById("model-menu");
    var open = document.getElementById("model-open");
    if (menu) menu.className = "";
    if (open) open.setAttribute("aria-expanded", "false");
  }

  function closePicks() {
    document.querySelectorAll(".pick-menu.open").forEach(function (el) { el.className = "pick-menu"; });
    document.querySelectorAll(".pick-open[aria-expanded='true']").forEach(function (el) { el.setAttribute("aria-expanded", "false"); });
    var ship = document.getElementById("ship-menu");
    if (ship) ship.classList.remove("open");
    var branches = document.getElementById("branch-menu");
    if (branches) branches.classList.remove("open");
    closeModelMenu();
    closeMention();
  }

  function syncPick(selectId) {
    var select = document.getElementById(selectId);
    var open = document.getElementById(selectId + "-open");
    if (!select || !open) return;
    var option = select.options[select.selectedIndex];
    var label = option && option.text ? option.text : select.value;
    if (selectId === "thinking") label = option && option.text ? option.text : select.value;
    var icon = (selectId === "studio-author" || selectId === "studio-review") ? modelIconHtml(option) : "";
    setPickLabel(selectId + "-open", label, icon);
  }

  function bindPick(selectId) {
    var select = document.getElementById(selectId);
    var open = document.getElementById(selectId + "-open");
    var menu = document.getElementById(selectId + "-menu");
    if (!select || !open || !menu) return;
    var render = function () {
      menu.innerHTML = "";
      for (var i = 0; i < select.options.length; i++) {
        var option = select.options[i];
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = option.selected ? "on" : "";
        btn.textContent = "";
        var icon = option.getAttribute("data-provider") ? modelIconHtml(option) : "";
        if (icon) btn.insertAdjacentHTML("beforeend", icon);
        var name = document.createElement("span");
        name.textContent = option.text || option.value;
        btn.appendChild(name);
        btn.addEventListener("click", function (value) {
          return function () {
            select.value = value;
            select.dispatchEvent(new Event("change"));
            closePicks();
          };
        }(option.value));
        menu.appendChild(btn);
      }
    };
    open.addEventListener("click", function (e) {
      e.stopPropagation();
      var was = menu.className.indexOf("open") >= 0;
      closePicks();
      if (!was) {
        render();
        menu.className = "pick-menu open";
        open.setAttribute("aria-expanded", "true");
        trapWheel(menu);
      }
    });
    menu.addEventListener("click", function (e) { e.stopPropagation(); });
    select.addEventListener("change", function () { syncPick(selectId); });
    syncPick(selectId);
  }

  function slashQuery() {
    var value = inputEl.value;
    var start = inputEl.selectionStart || 0;
    var before = value.slice(0, start);
    var lineStart = Math.max(before.lastIndexOf("\\n") + 1, 0);
    var line = before.slice(lineStart);
    if (line.charAt(0) !== "/") return null;
    return { at: lineStart, token: line.slice(1), mode: "slash" };
  }

  function mentionQuery() {
    if (slashQuery()) return null;
    var value = inputEl.value;
    var start = inputEl.selectionStart || 0;
    var before = value.slice(0, start);
    var at = before.lastIndexOf("@");
    if (at < 0) return null;
    var token = before.slice(at + 1);
    if (/\\s/.test(token)) return null;
    return { at: at, token: token, mode: "mention" };
  }

  function closeMention() {
    var box = document.getElementById("mention");
    if (box) box.className = "";
    suggestMode = "";
  }

  function compactSlash(value) {
    return String(value || "").toLowerCase().replace(/^\\/+/, "").replace(/[^a-z0-9]+/g, "");
  }

  function editDistance(left, right) {
    if (left === right) return 0;
    if (!left) return right.length;
    if (!right) return left.length;
    var a = left.length > 32 ? left.slice(0, 32) : left;
    var b = right.length > 32 ? right.slice(0, 32) : right;
    var prev = [];
    for (var i = 0; i <= b.length; i++) prev[i] = i;
    for (var li = 1; li <= a.length; li++) {
      var diag = prev[0];
      prev[0] = li;
      for (var ri = 1; ri <= b.length; ri++) {
        var above = prev[ri];
        var ins = prev[ri - 1] + 1;
        var del = above + 1;
        var sub = diag + (a.charAt(li - 1) === b.charAt(ri - 1) ? 0 : 1);
        prev[ri] = Math.min(ins, del, sub);
        diag = above;
      }
    }
    return prev[b.length];
  }

  function subsequencePenalty(query, text) {
    if (!query) return 0;
    if (query.length > text.length) return null;
    var qi = 0;
    var penalty = 0;
    var last = -1;
    for (var i = 0; i < text.length && qi < query.length; i++) {
      if (text.charAt(i) !== query.charAt(qi)) continue;
      if (last >= 0) penalty += i - last - 1;
      last = i;
      qi += 1;
    }
    return qi === query.length ? penalty : null;
  }

  function slashItemScore(query, item) {
    var raw = String(query || "").trim().toLowerCase().replace(/^\\/+/, "");
    if (!raw) return item.kind === "skill" ? 0.5 : 0;
    var value = String(item.value || "").toLowerCase().replace(/^\\/+/, "");
    var label = String(item.label || "").toLowerCase();
    var valueCompact = compactSlash(item.value);
    var queryCompact = compactSlash(raw);
    var hay = (value + " " + label + " " + (item.description || "") + " " + (item.hint || "")).toLowerCase();
    if (value === raw || label === raw || valueCompact === queryCompact) return 0;
    if (value.indexOf(raw) === 0) return 1 + Math.max(0, value.length - raw.length) * 0.01;
    if (label.indexOf(raw) === 0) return 2;
    if (queryCompact && valueCompact.indexOf(queryCompact) === 0) return 3;
    var at = hay.indexOf(raw);
    if (at >= 0) return 10 + at * 0.01;
    var sub = subsequencePenalty(queryCompact, valueCompact);
    if (sub == null) sub = subsequencePenalty(queryCompact, compactSlash(label));
    if (sub != null) return 40 + sub;
    var parts = [valueCompact, compactSlash(label)].concat(value.split(/\\s+/).map(compactSlash));
    var dist = Infinity;
    for (var p = 0; p < parts.length; p++) {
      if (!parts[p]) continue;
      dist = Math.min(dist, editDistance(queryCompact, parts[p]));
    }
    var max = Math.max(2, Math.floor(queryCompact.length / 3) + 1);
    if (isFinite(dist) && dist <= max) return 80 + dist;
    return null;
  }

  function rankSlashItems(items, query) {
    if (!String(query || "").trim()) return items.slice();
    var scored = [];
    for (var i = 0; i < items.length; i++) {
      var score = slashItemScore(query, items[i]);
      if (score == null) continue;
      scored.push({ item: items[i], score: score });
    }
    scored.sort(function (left, right) {
      if (left.score !== right.score) return left.score - right.score;
      if (left.item.value.length !== right.item.value.length) return left.item.value.length - right.item.value.length;
      if (left.item.kind !== right.item.kind) return left.item.kind === "command" ? -1 : 1;
      return String(left.item.label).localeCompare(String(right.item.label));
    });
    return scored.map(function (row) { return row.item; });
  }

  function slashCatalog() {
    var items = [];
    var seen = {};
    (boot.palette || []).forEach(function (item) {
      if (!item.value || item.value === "back") return;
      seen[String(item.value).replace(/^\\/+/, "").toLowerCase()] = true;
      items.push({
        kind: "command",
        id: item.value,
        value: item.value,
        label: item.label,
        description: item.description || "",
        hint: item.hint || item.value,
        insert: item.value,
        meta: item.value
      });
    });
    (slashSkills || []).forEach(function (skill) {
      var id = String(skill.id || "").trim();
      if (!id || seen[id.toLowerCase()]) return;
      seen[id.toLowerCase()] = true;
      var value = "/" + id;
      items.push({
        kind: "skill",
        id: id,
        value: value,
        label: skill.name || id,
        description: skill.description || skill.constraint || "",
        hint: skill.source || "skill",
        insert: value,
        meta: skill.source || "skill"
      });
    });
    return items;
  }

  function mentionSources(token) {
    var q = String(token || "").toLowerCase();
    var items = [];
    allSessions.forEach(function (item) {
      if (item.id === activeSessionId) return;
      var title = item.title || "Session";
      if (q && title.toLowerCase().indexOf(q) < 0 && String(item.id).indexOf(q) < 0) return;
      items.push({ kind: "chat", id: item.id, title: title, insert: "@chat:" + item.id + " ", label: title, meta: "chat" });
    });
    treePaths.forEach(function (path) {
      if (q && path.toLowerCase().indexOf(q) < 0) return;
      items.push({ kind: "file", id: path, title: path, insert: "@" + path + " ", label: path, meta: "file" });
    });
    return items.slice(0, 40);
  }

  function renderMention() {
    var box = document.getElementById("mention");
    var list = document.getElementById("mention-list");
    var slash = slashQuery();
    var query = slash || mentionQuery();
    if (!box || !list || !query) { closeMention(); return; }
    suggestMode = query.mode;
    mentionItems = slash
      ? rankSlashItems(slashCatalog(), query.token).slice(0, 24)
      : mentionSources(query.token);
    if (!mentionItems.length) { closeMention(); return; }
    if (mentionIndex >= mentionItems.length) mentionIndex = 0;
    list.innerHTML = "";
    var lastKind = "";
    mentionItems.forEach(function (item, i) {
      if (item.kind !== lastKind) {
        var head = document.createElement("div");
        head.className = "mention-k";
        head.textContent = item.kind === "chat" ? "Chats"
          : item.kind === "file" ? "Files"
          : item.kind === "skill" ? "Skills"
          : "Commands";
        list.appendChild(head);
        lastKind = item.kind;
      }
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = i === mentionIndex ? "on" : "";
      btn.textContent = "";
      var name = document.createElement("span");
      name.textContent = item.label;
      var meta = document.createElement("span");
      meta.className = "meta";
      meta.textContent = item.meta;
      btn.appendChild(name);
      btn.appendChild(meta);
      btn.addEventListener("click", function () { applyMention(item, !!slash); });
      list.appendChild(btn);
    });
    box.className = slash ? "open slash" : "open";
  }

  function applyMention(item, submitAfter) {
    var query = slashQuery() || mentionQuery();
    if (!query) return;
    inputEl.value = inputEl.value.slice(0, query.at) + item.insert + inputEl.value.slice(inputEl.selectionStart || 0);
    inputEl.focus();
    if (item.kind === "file") addRef(item.id);
    if (item.kind === "chat") addSessionMention({ id: item.id, title: item.title });
    closeMention();
    if (submitAfter) submitText(null);
  }

  function setBusy(next) {
    var was = busy;
    busy = !!next;
    sendEl.disabled = false;
    inputEl.disabled = false;
    if (modelEl) modelEl.disabled = false;
    sendEl.className = busy ? "steer" : "";
    sendEl.setAttribute("aria-label", busy ? "Queue follow-up" : "Send");
    sendEl.title = busy ? "Queue follow-up" : "Send";
    inputEl.placeholder = busy ? "Queue a follow-up…" : "Message CritiqueCode…";
    var stop = document.getElementById("stop");
    if (stop) stop.hidden = !busy;
    if (busy && !workspacePollTimer) {
      workspacePollTimer = setInterval(function () { refreshWorkspaceSnapshot(false); }, 1800);
    }
    if (!busy && workspacePollTimer) {
      clearInterval(workspacePollTimer);
      workspacePollTimer = null;
    }
    if (!busy) {
      finishThinkingTimer();
      flushReplies();
      if (turnEl) turnEl.querySelectorAll(".tool-event.running").forEach(function (row) {
        row.dataset.state = "failed"; row.className = "tool-event failed";
        row.querySelector(".tool-phase").textContent = "Stopped";
        updateToolGroup(row.closest(".tool-group"));
      });
    }
    if (was && !busy) {
      refreshWorkspaceSnapshot(true);
      flushQueue(false);
    }
  }

  function renderQueue() {
    var box = document.getElementById("queue");
    var list = document.getElementById("queue-list");
    var label = document.getElementById("queue-label");
    if (!box || !list || !label) return;
    box.hidden = promptQueue.length === 0;
    list.innerHTML = "";
    promptQueue.forEach(function (item, index) {
      var row = document.createElement("div");
      row.className = "queue-item";
      var labelText = typeof item === "string" ? item : (item.text || (item.images && item.images.length ? item.images.length + " image" : ""));
      row.textContent = labelText;
      var rm = document.createElement("button");
      rm.type = "button";
      rm.textContent = "Remove";
      rm.addEventListener("click", function () {
        promptQueue.splice(index, 1);
        renderQueue();
      });
      row.appendChild(rm);
      list.appendChild(row);
    });
    var n = promptQueue.length;
    label.textContent = n ? n + " Queued ↵ to Send" : "";
  }

  function enqueuePrompt(text, images) {
    promptQueue.push({ text: text, images: images || [] });
    renderQueue();
  }

  function dispatchPrompt(text, images, steer) {
    var payloadImages = images || [];
    var normalized = text.trim().toLowerCase();
    if (normalized === "/resume" || normalized === "resume") {
      showResumePicker();
      return;
    }
    if (text === "/login" || text === "login") {
      startLogin();
      return;
    }
    var found = text.match(/(?:^|\\s)@(?!chat:)([\\w./-]+)/g) || [];
    found.forEach(function (item) { addRef(item.replace(/^\\s*@/, "")); });
    var isCmd = text.charAt(0) === "/";
    api("POST", isCmd ? "/api/command" : "/api/prompt", {
      text: text,
      steer: steer === true && !isCmd ? true : undefined,
      refs: refs,
      mentions: sessionMentions.map(function (item) { return { kind: "session", id: item.id }; }),
      images: payloadImages.map(function (item) { return { name: item.name, mimeType: item.mimeType, data: item.data }; })
    }).then(function (res) {
      if (!res.ok) {
        return readError(res, "Request failed").then(function (msg) { addBlock("alert", msg); });
      }
      refs = [];
      sessionMentions = [];
      renderChips();
      setStatus("");
    }).catch(function () {
      addBlock("alert", "Could not reach the local author. Is critique-code web still running?");
    });
  }

  function flushQueue(steerNow) {
    if (!promptQueue.length) return;
    if (!steerNow && busy) return;
    var next = promptQueue.shift();
    renderQueue();
    if (next) {
      if (typeof next === "string") dispatchPrompt(next, [], !!steerNow && busy);
      else dispatchPrompt(next.text || "", next.images || [], !!steerNow && busy);
    }
  }

  function setAlways(on) {
    if (alwaysEl) alwaysEl.checked = !!on;
  }

  function setSessionTitle(title) {
    var label = document.getElementById("session-label");
    if (label) label.textContent = title || "New session";
  }

  function resetFeed() {
    finishThinkingTimer();
    if (replyFrame) cancelAnimationFrame(replyFrame);
    replyFrame = null; dirtyReplies.clear(); followOutput = true;
    if (latestButton) latestButton.hidden = true;
    feedEl.innerHTML = "";
    feedEl.className = "";
    if (emptyEl) emptyEl.style.display = "";
    turnEl = null;
    assistantEl = null;
    resetUsage();
  }

  function deleteSession(id, title) {
    if (!id) return;
    var name = title || "this chat";
    if (!window.confirm("Delete " + name + "? This cannot be undone.")) return;
    function applyDeleted(body) {
      if (!body || !Array.isArray(body.sessions)) return false;
      var nextActiveId = body.activeId || activeSessionId;
      renderSessions(body.sessions, nextActiveId);
      var active = body.sessions.find(function (item) { return item.id === nextActiveId; });
      if (active) setSessionTitle(active.title);
      return true;
    }
    function handleDeleted(res) {
      if (!res.ok) {
        return readError(res, "Could not delete that chat.").then(function (msg) { addBlock("alert", msg); });
      }
      return res.json().catch(function () { return {}; }).then(function (body) {
        if (body && applyDeleted(body)) return;
        if (body && (body.deletedId || body.activeId)) return;
        return api("GET", "/api/snapshot").then(function (fresh) {
          if (!fresh.ok) return;
          return fresh.json().then(function (snap) {
            if (snap.sessions) renderSessions(snap.sessions, snap.activeId || snap.active_session_id || snap.session_id || snap.id || activeSessionId);
          });
        });
      });
    }
    api("DELETE", "/api/sessions/" + encodeURIComponent(id)).then(function (res) {
      if (res.ok || (res.status !== 404 && res.status !== 405)) return handleDeleted(res);
      return api("POST", "/api/sessions/delete", { id: id }).then(handleDeleted);
    }).catch(function () { addBlock("alert", "Could not delete that chat."); });
  }

  function renderSessions(list, activeId) {
    allSessions = list || allSessions;
    if (!sessionsEl) return;
    var q = (document.getElementById("session-search") && document.getElementById("session-search").value || "").toLowerCase();
    sessionsEl.innerHTML = "";
    (allSessions || []).filter(function (item) {
      return !q || String(item.title || "").toLowerCase().indexOf(q) >= 0;
    }).forEach(function (item) {
      var row = document.createElement("div");
      row.className = "session-row" + (item.id === activeId ? " on" : "");
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "session-item";
      btn.textContent = item.title || "Session";
      btn.title = item.title || item.id;
      btn.addEventListener("click", function () {
        if (item.id === activeSessionId) return;
        api("POST", "/api/sessions/select", { id: item.id }).catch(function () { addBlock("alert", "Could not open that chat."); });
        if (window.innerWidth <= 760) { layout.rail = false; applyLayout(); }
      });
      btn.addEventListener("dblclick", function (e) {
        e.preventDefault();
        e.stopPropagation();
        var next = window.prompt("Rename chat", item.title || "Session");
        if (!next) return;
        renameSession(item.id, next.trim());
      });
      var del = document.createElement("button");
      del.type = "button";
      del.className = "session-delete";
      del.title = "Delete chat";
      del.setAttribute("aria-label", "Delete " + (item.title || "chat"));
      del.innerHTML = "<svg width=\\"13\\" height=\\"13\\" viewBox=\\"0 0 16 16\\" fill=\\"none\\"><path d=\\"M3.5 4.5h9M6 4.5V3h4v1.5M5 6.5v6M8 6.5v6M11 6.5v6M4.5 4.5l.5 9h6l.5-9\\" stroke=\\"currentColor\\" stroke-linecap=\\"round\\"/></svg>";
      del.addEventListener("click", function (e) { e.stopPropagation(); deleteSession(item.id, item.title || "this chat"); });
      row.appendChild(btn); row.appendChild(del); sessionsEl.appendChild(row);
    });
    activeSessionId = activeId || activeSessionId;
  }

  function renameSession(id, title) {
    if (!id || !title) return;
    api("POST", "/api/sessions/rename", { id: id, title: title }).then(function (res) {
      if (!res.ok) return readError(res, "Could not rename that chat.").then(function (msg) { addBlock("alert", msg); });
      return res.json().then(function (body) {
        if (body.sessions) renderSessions(body.sessions, body.id || activeSessionId);
        if (body.title) setSessionTitle(body.title);
      });
    }).catch(function () { addBlock("alert", "Could not rename that chat."); });
  }

  function showResumePicker() {
    showFeed();
    turnEl = null;
    assistantEl = null;
    var wrap = document.createElement("div");
    wrap.className = "resume-picker";
    var head = document.createElement("div");
    head.className = "resume-head";
    var title = document.createElement("strong");
    title.textContent = "Resume a chat";
    var hint = document.createElement("span");
    hint.textContent = String((allSessions || []).length) + " chats";
    head.appendChild(title);
    head.appendChild(hint);
    wrap.appendChild(head);
    var list = document.createElement("div");
    list.className = "resume-list";
    var sessions = (allSessions || []).filter(function (item) { return item.id !== activeSessionId; });
    if (!sessions.length) {
      var empty = document.createElement("div");
      empty.className = "resume-empty";
      empty.textContent = "No other chats yet.";
      list.appendChild(empty);
    }
    sessions.forEach(function (item) {
      var row = document.createElement("button");
      row.type = "button";
      row.className = "resume-chat";
      var copy = document.createElement("span");
      copy.className = "resume-copy";
      var chatTitle = document.createElement("strong");
      chatTitle.textContent = item.title || "Untitled chat";
      copy.appendChild(chatTitle);
      if (item.updated_at || item.created_at) {
        var time = document.createElement("span");
        var value = item.updated_at || item.created_at;
        try {
          time.textContent = new Date(value).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
        } catch (e) { time.textContent = ""; }
        copy.appendChild(time);
      }
      var arrow = document.createElement("span");
      arrow.className = "resume-arrow";
      arrow.textContent = "›";
      row.appendChild(copy);
      row.appendChild(arrow);
      row.addEventListener("click", function () {
        api("POST", "/api/sessions/select", { id: item.id }).catch(function () {
          addBlock("alert", "Could not resume that chat.");
        });
      });
      list.appendChild(row);
    });
    wrap.appendChild(list);
    feedEl.appendChild(wrap);
    scrollMain();
  }

  function replayEvents(events) {
    resetFeed();
    applyingSnapshot = true;
    (events || []).forEach(function (ev) { handleEvent(ev); });
    applyingSnapshot = false;
    if (!events || !events.length) resetFeed();
  }

  var mainScroller = document.querySelector("main");
  var latestButton = document.createElement("button");
  latestButton.className = "jump-latest";
  latestButton.textContent = "↓ New activity";
  latestButton.hidden = true;
  latestButton.type = "button";
  document.body.appendChild(latestButton);
  latestButton.addEventListener("click", function () { followOutput = true; scrollMain(); });
  if (mainScroller) mainScroller.addEventListener("scroll", function () {
    followOutput = mainScroller.scrollHeight - mainScroller.scrollTop - mainScroller.clientHeight < 72;
    if (followOutput) latestButton.hidden = true;
  }, { passive: true });

  function scrollMain() {
    if (!mainScroller) return;
    if (followOutput || applyingSnapshot) {
      mainScroller.scrollTop = mainScroller.scrollHeight;
      latestButton.hidden = true;
    } else latestButton.hidden = false;
  }

  function flushReplies() {
    if (replyFrame) cancelAnimationFrame(replyFrame);
    replyFrame = null;
    dirtyReplies.forEach(function (node) {
      if (node.isConnected) node.innerHTML = renderMd(node.dataset.raw || "");
    });
    dirtyReplies.clear();
    scrollMain();
  }

  function stampTrust(node, kind) {
    var map = { evidence: "Evidence", unverified: "Not Evidence", none_promoted: "Not a proof", verified_repair: "Verified repair" };
    var label = document.createElement("div");
    label.className = "trust " + kind;
    label.textContent = map[kind] || "Not Evidence";
    node.insertBefore(label, node.firstChild);
  }

  function addBlock(className, text, trust) {
    showFeed();
    var container = turnEl || feedEl;
    var copy = text == null ? "" : String(text);
    if (className === "note") {
      var last = container.lastElementChild;
      if (last && last.classList.contains("note") && last.textContent === copy) return last;
    }
    var node = document.createElement("div");
    node.className = className;
    node.textContent = copy;
    container.appendChild(node);
    scrollMain();
    return node;
  }

  function startTurn(text) {
    finishThinkingTimer();
    flushReplies();
    showFeed();
    assistantEl = null;
    turnEl = document.createElement("div");
    turnEl.className = "turn";
    var prompt = document.createElement("div");
    prompt.className = "prompt";
    prompt.textContent = text;
    turnEl.appendChild(prompt);
    feedEl.appendChild(turnEl);
    scrollMain();
  }

  function appendAssistant(text) {
    if (!turnEl) {
      showFeed();
      turnEl = document.createElement("div");
      turnEl.className = "turn";
      feedEl.appendChild(turnEl);
    }
    if (!assistantEl) {
      assistantEl = document.createElement("div");
      assistantEl.className = "reply";
      turnEl.appendChild(assistantEl);
    }
    assistantEl.dataset.raw = (assistantEl.dataset.raw || "") + (text || "");
    dirtyReplies.add(assistantEl);
    if (!replyFrame) replyFrame = requestAnimationFrame(flushReplies);
  }

  function activityRoot() {
    if (!turnEl) {
      showFeed();
      turnEl = document.createElement("div");
      turnEl.className = "turn";
      feedEl.appendChild(turnEl);
    }
    var root = turnEl.querySelector(".activity");
    if (!root) {
      root = document.createElement("div");
      root.className = "activity";
      if (assistantEl) turnEl.insertBefore(root, assistantEl);
      else turnEl.appendChild(root);
    }
    return root;
  }

  function humanToolName(name, action) {
    var actions = { grep: "Searching code", glob: "Finding files", diff: "Comparing changes", parse_config: "Reading configuration", env_keys: "Checking configuration keys", fetch: "Reading documentation", port: "Finding an available port", memory_remember: "Saving a checkpoint", memory_recall: "Recalling project context", rename_ts: "Preparing a rename" };
    if (name === "critique_workspace" && actions[action]) return actions[action];
    var names = { critique_read_source: "Reading source", critique_workspace: "Exploring workspace",
      critique_write_file: "Editing file", critique_patch: "Applying patch", critique_check: "Running checks",
      critique_run: "Running command", critique_task: "Working with an agent", critique_cli: "Running review",
      critique_mark_read_only: "Finishing exploration", critique_mark_already_satisfied: "Checking existing behavior",
      critique_plan: "Planning changes", critique_goal: "Verifying the goal" };
    return names[name] || String(name || "Working").replace(/^critique_/, "").replace(/_/g, " ").replace(/^./, function (c) { return c.toUpperCase(); });
  }

  function toolGroup(root) {
    var group = root.querySelector(".tool-group");
    if (group) return group;
    group = document.createElement("details");
    group.className = "tool-group";
    var summary = document.createElement("summary");
    var dot = document.createElement("span"); dot.className = "tool-dot";
    var label = document.createElement("span"); label.className = "tool-current";
    var count = document.createElement("span"); count.className = "tool-count";
    var caret = document.createElement("span"); caret.className = "tool-caret"; caret.textContent = "⌄";
    summary.appendChild(dot); summary.appendChild(label); summary.appendChild(count); summary.appendChild(caret);
    group.appendChild(summary);
    var history = document.createElement("div"); history.className = "tool-history";
    group.appendChild(history); root.appendChild(group);
    return group;
  }

  function updateToolGroup(group, current) {
    var rows = Array.from(group.querySelectorAll(".tool-event"));
    var running = rows.filter(function (row) { return row.dataset.state === "running"; });
    var failed = rows.filter(function (row) { return row.dataset.state === "failed"; });
    var live = running[running.length - 1];
    group.classList.toggle("running", running.length > 0);
    group.classList.toggle("failed", failed.length > 0 && !running.length);
    group.querySelector(".tool-current").textContent = live ? live.dataset.label : failed.length ? "An operation needs attention" : rows.length + (rows.length === 1 ? " operation completed" : " operations completed");
    group.querySelector(".tool-count").textContent = running.length ? (running.length > 1 ? running.length + " running · " : "") + rows.length : "View activity";
    group.querySelector("summary").setAttribute("aria-label", (live ? live.dataset.label : "Activity") + ". " + rows.length + " operations. Expand history.");
  }

  function addTool(name, phase, detail, callId, action) {
    var root = activityRoot();
    var group = toolGroup(root);
    var state = /fail|error|denied/i.test(String(phase || "")) ? "failed" : /start|run|progress/i.test(String(phase || "")) ? "running" : "done";
    var rows = Array.from(group.querySelectorAll(".tool-event"));
    var node = callId ? rows.find(function (row) { return row.dataset.callId === callId; }) : state === "running" ? null : rows.find(function (row) { return row.dataset.name === name && row.dataset.state === "running"; });
    if (!node) {
      node = document.createElement("details");
      node.dataset.name = name || "tool";
      if (callId) node.dataset.callId = callId;
      var summary = document.createElement("summary");
      var dot = document.createElement("span"); dot.className = "tool-dot";
      var label = document.createElement("span"); label.className = "tool-name";
      var status = document.createElement("span"); status.className = "tool-phase";
      summary.appendChild(dot); summary.appendChild(label); summary.appendChild(status); node.appendChild(summary);
      var body = document.createElement("div"); body.className = "tool-detail"; node.appendChild(body);
      group.querySelector(".tool-history").appendChild(node);
    }
    node.dataset.state = state;
    node.dataset.label = action || !node.dataset.label ? humanToolName(name, action) : node.dataset.label;
    node.className = "tool-event " + state;
    node.querySelector(".tool-name").textContent = node.dataset.label;
    node.querySelector(".tool-phase").textContent = state === "running" ? "Running" : state === "failed" ? "Failed" : "Done";
    if (detail) node.querySelector(".tool-detail").textContent = detail;
    updateToolGroup(group, node);
    if (state !== "running" && /write|patch|run|task/.test(name || "")) scheduleWorkspaceRefresh();
    scrollMain();
  }

  function finishThinkingTimer() {
    if (thinkingTimer) { clearInterval(thinkingTimer); thinkingTimer = null; }
    var node = turnEl && turnEl.querySelector(".think");
    if (node) {
      node.classList.remove("live");
      var label = node.querySelector("summary span:last-child");
      if (label) label.textContent = thinkingStartedAt && !applyingSnapshot
        ? "Thought for " + Math.max(1, Math.round((Date.now() - thinkingStartedAt) / 1000)) + "s" : "Thinking";
    }
    thinkingStartedAt = 0;
  }

  function addThink(text) {
    var root = activityRoot();
    var node = root.querySelector(".think");
    if (!node) {
      node = document.createElement("details");
      node.className = "think";
      node.open = !applyingSnapshot;
      var summary = document.createElement("summary");
      var dot = document.createElement("span"); dot.className = "tool-dot";
      var label = document.createElement("span"); label.textContent = "Thinking";
      summary.appendChild(dot); summary.appendChild(label);
      var body = document.createElement("div"); body.className = "thinking-stream";
      node.appendChild(summary); node.appendChild(body); root.insertBefore(node, root.firstChild);
    }
    if (!applyingSnapshot && !thinkingStartedAt) {
      node.classList.add("live");
      thinkingStartedAt = Date.now();
      var label = node.querySelector("summary span:last-child");
      thinkingTimer = setInterval(function () {
        if (label && thinkingStartedAt) label.textContent = "Thinking · " + Math.max(1, Math.round((Date.now() - thinkingStartedAt) / 1000)) + "s";
      }, 1000);
    }
    var bodyEl = node.querySelector(".thinking-stream");
    var follow = bodyEl.scrollHeight - bodyEl.scrollTop - bodyEl.clientHeight < 40;
    bodyEl.appendChild(document.createTextNode(text || ""));
    if (follow) bodyEl.scrollTop = bodyEl.scrollHeight;
    scrollMain();
  }

  function resetUsage() {
    tokensIn = 0; tokensOut = 0; tokensReason = 0; tokensCache = 0; lastCache = 0; snapshotCache = 0; contextUsed = 0;
    lastInput = 0; lastOutput = 0; lastReason = 0; costUsd = 0; usageHistory = [];
    renderUsagePanel(studioCosts);
  }

  function cacheReadFrom(ev) {
    var row = ev && ev.usage && typeof ev.usage === "object" ? ev.usage : ev;
    if (!row) return 0;
    return Number(row.cache_read_tokens || row.cachedInputTokens || row.cached_input_tokens || row.cacheReadInputTokens || row.cacheRead || row.cache_read_input_tokens || 0) || 0;
  }

  function cacheHitLabelText(inputTokens, cacheReadTokens, ratio) {
    var cache = Math.max(0, Number(cacheReadTokens || 0));
    if (!(cache > 0)) return "";
    var value = Number(ratio || 0) > 0 ? Math.min(1, Number(ratio)) : cache / (Math.max(0, Number(inputTokens || 0)) + cache);
    if (!(value > 0)) return "";
    return Math.round(value * 100) + "% cached";
  }

  function addUsage(ev) {
    lastInput = Number(ev.input_tokens || 0);
    lastOutput = Number(ev.output_tokens || 0);
    lastReason = Number(ev.reasoning_tokens || 0);
    lastCache = cacheReadFrom(ev);
    tokensIn += lastInput; tokensOut += lastOutput; tokensReason += lastReason; tokensCache += lastCache;
    var eventCost = Number(ev.cost_usd || 0);
    if (!eventCost) eventCost = estimateUsageCostUsd(lastInput, lastOutput, lastReason);
    costUsd += eventCost;
    contextUsed = lastInput + lastOutput + lastReason;
    usageHistory.push({
      input: lastInput, output: lastOutput, reasoning: lastReason, cache: lastCache,
      cost: Number(ev.cost_usd || 0), model: ev.model || "", phase: ev.source || ev.phase || "author", at: Date.now()
    });
    if (usageHistory.length > 80) usageHistory = usageHistory.slice(-80);
    renderUsagePanel(studioCosts);
  }

  function updateContextRing() { renderUsagePanel(studioCosts); }

  function fmtNum(value) { return Number(value || 0).toLocaleString(); }
  function fmtCost(value) { return "$" + Number(value || 0).toFixed(Number(value || 0) < 1 ? 4 : 2); }

  function estimateUsageCostUsd(input, output, reasoning) {
    return Number(input || 0) * 0.0000001 + Number(output || 0) * 0.0000004 + Number(reasoning || 0) * 0.0000002;
  }

  function renderBars(targetId, rows) {
    var target = document.getElementById(targetId);
    if (!target) return;
    target.innerHTML = "";
    if (!rows || !rows.length) { target.innerHTML = "<div class=\\"usage-empty\\" style=\\"height:52px\\">No data yet</div>"; return; }
    var max = Math.max.apply(null, rows.map(function (r) { return r.value; }).concat([1]));
    rows.slice(0, 10).forEach(function (row) {
      var el = document.createElement("div"); el.className = "break-row";
      var name = document.createElement("span"); name.textContent = row.label;
      var track = document.createElement("div"); track.className = "break-track";
      var fill = document.createElement("div"); fill.className = "break-fill"; fill.style.width = Math.max(2, row.value / max * 100) + "%"; track.appendChild(fill);
      var val = document.createElement("span"); val.className = "break-val"; val.textContent = fmtNum(row.value);
      el.appendChild(name); el.appendChild(track); el.appendChild(val); target.appendChild(el);
    });
  }

  function renderUsagePanel(costs) {
    var totalInput = costs && Number(costs.total_input || 0) || tokensIn;
    var totalOutput = costs && Number(costs.total_output || 0) || tokensOut;
    var ui = document.getElementById("usage-input"); if (ui) ui.textContent = fmtNum(totalInput);
    var cacheRead = Math.max(tokensCache, snapshotCache);
    if (costs) {
      var costCache = Number(costs.cache_read_tokens || costs.total_cache_read_tokens || costs.cached_input_tokens || costs.cachedInputTokens || costs.cacheReadTokens || costs.cache_read_input_tokens || 0) || 0;
      if (costCache > 0) cacheRead = costCache;
    }
    var cacheRatio = costs ? Number(costs.cache_hit_ratio || costs.cached_ratio || 0) || 0 : 0;
    var cacheLabel = cacheHitLabelText(totalInput, cacheRead, cacheRatio);
    var ucache = document.getElementById("usage-cache");
    if (ucache) ucache.textContent = cacheLabel ? "· " + cacheLabel : "";
    var uo = document.getElementById("usage-output"); if (uo) uo.textContent = fmtNum(totalOutput);
    var ur = document.getElementById("usage-reason"); if (ur) ur.textContent = fmtNum(tokensReason);
    var reported = costUsd || (costs && Number(costs.total_cost_usd || 0)) || 0;
    var display = reported > 0 ? reported : (costs && Number(costs.estimated_cost_usd || 0)) || estimateUsageCostUsd(totalInput, totalOutput, tokensReason);
    var estimated = reported <= 0 && display > 0;
    var uc = document.getElementById("usage-cost");
    if (uc) uc.textContent = (estimated ? "~" : "") + fmtCost(display);
    var chart = document.getElementById("usage-chart");
    if (chart) {
      if (!usageHistory.length) chart.innerHTML = "<div class=\\"usage-empty\\">Usage appears here as model calls complete.</div>";
      else {
        var vals = usageHistory.map(function (r) { return r.input + r.output + r.reasoning; });
        var max = Math.max.apply(null, vals.concat([1]));
        var w = 640, h = 150, gap = 2, bw = Math.max(2, (w - (vals.length - 1) * gap) / vals.length);
        var rects = vals.map(function (v, i) { var bh = Math.max(2, v / max * 126); var x = i * (bw + gap); return "<rect x=\\"" + x.toFixed(1) + "\\" y=\\"" + (140 - bh).toFixed(1) + "\\" width=\\"" + bw.toFixed(1) + "\\" height=\\"" + bh.toFixed(1) + "\\" rx=\\"1.5\\" fill=\\"currentColor\\"><title>" + fmtNum(v) + " tokens</title></rect>"; }).join("");
        chart.innerHTML = "<svg viewBox=\\"0 0 640 150\\" preserveAspectRatio=\\"none\\" aria-label=\\"Token usage by model call\\"><line x1=\\"0\\" y1=\\"140\\" x2=\\"640\\" y2=\\"140\\" stroke=\\"currentColor\\" opacity=\\".2\\"/>" + rects + "</svg>";
      }
    }
    var phaseRows = [];
    if (costs && costs.by_phase) Object.keys(costs.by_phase).forEach(function (k) { var v = costs.by_phase[k] || {}; phaseRows.push({ label:k, value:Number(v.input_tokens||0)+Number(v.output_tokens||0) }); });
    else {
      var phase = {}; usageHistory.forEach(function (r) { var k=r.phase||"author"; phase[k]=(phase[k]||0)+r.input+r.output+r.reasoning; });
      Object.keys(phase).forEach(function (k) { phaseRows.push({label:k,value:phase[k]}); });
    }
    renderBars("usage-phase", phaseRows);
    var modelRows = [];
    if (costs && costs.by_model) Object.keys(costs.by_model).forEach(function (k) { var v=costs.by_model[k]||{}; modelRows.push({label:k.replace(/^openrouter\\//,""),value:Number(v.input_tokens||0)+Number(v.output_tokens||0)}); });
    else {
      var models={}; usageHistory.forEach(function(r){var k=r.model||"current model";models[k]=(models[k]||0)+r.input+r.output+r.reasoning;});
      Object.keys(models).forEach(function(k){modelRows.push({label:k.replace(/^openrouter\\//,""),value:models[k]});});
    }
    modelRows.sort(function(a,b){return b.value-a.value;});
    renderBars("usage-model", modelRows);
  }

  function addAgent(detail, phase) {
    showFeed();
    if (!turnEl) {
      turnEl = document.createElement("div");
      turnEl.className = "turn";
      feedEl.appendChild(turnEl);
    }
    var node = document.createElement("div");
    node.className = "agent" + (phase === "started" ? " running" : "");
    var label = document.createElement("b");
    label.textContent = phase === "started" ? "Sub-agent running" : "Sub-agent done";
    node.appendChild(label);
    if (detail) node.appendChild(document.createTextNode(" · " + detail));
    var t = document.createElement("div");
    t.className = "trust unverified";
    t.textContent = "Not Evidence · worker output";
    node.insertBefore(t, node.firstChild);
    turnEl.appendChild(node);
    scrollMain();
  }

  function setBranchLabel(name) {
    currentBranch = name || currentBranch;
    var btn = document.getElementById("branch-open");
    if (btn) btn.innerHTML = "⎇ " + esc(currentBranch) + " <span class=\\"caret\\">▾</span>";
  }

  function normalizeChangeFiles(data) {
    var files = (data && data.files) || [];
    if ((!files || !files.length) && data && data.changed_paths && data.changed_paths.length) {
      files = data.changed_paths.map(function (path) { return { path: path, added: 0, deleted: 0, kind: "modified" }; });
    }
    return files || [];
  }

  function renderPatchInto(container, patch, path) {
    var head = document.createElement("div");
    head.className = "diff-file-head";
    head.textContent = path;
    container.appendChild(head);
    var body = document.createElement("div");
    body.className = "diff-patch";
    var patchStr = String(patch || "");
    if (!patchStr.trim()) {
      var empty = document.createElement("div");
      empty.className = "hunk";
      empty.textContent = "No textual diff available.";
      body.appendChild(empty);
      container.appendChild(body);
      return;
    }
    var oldLn = 0;
    var newLn = 0;
    patchStr.split("\\n").forEach(function (line) {
      if (line.indexOf("@@") === 0) {
        var hunk = line.match(/@@ -(\\d+)(?:,\\d+)? \\+(\\d+)/);
        if (hunk) { oldLn = Number(hunk[1]) - 1; newLn = Number(hunk[2]) - 1; }
        var hunkEl = document.createElement("div");
        hunkEl.className = "hunk";
        hunkEl.textContent = line;
        body.appendChild(hunkEl);
        return;
      }
      if (line.indexOf("diff ") === 0 || line.indexOf("index ") === 0 || line.indexOf("---") === 0 || line.indexOf("+++") === 0) {
        var meta = document.createElement("div");
        meta.className = "hunk";
        meta.textContent = line;
        body.appendChild(meta);
        return;
      }
      var kind = "ctx";
      var left = "";
      var right = "";
      if (line.charAt(0) === "+") { kind = "add"; newLn += 1; right = String(newLn); }
      else if (line.charAt(0) === "-") { kind = "del"; oldLn += 1; left = String(oldLn); }
      else { oldLn += 1; newLn += 1; left = String(oldLn); right = String(newLn); }
      var row = document.createElement("div");
      row.className = "row " + kind;
      var a = document.createElement("span"); a.className = "ln"; a.textContent = left;
      var b = document.createElement("span"); b.className = "ln"; b.textContent = right;
      var code = document.createElement("span"); code.className = "code"; code.textContent = line;
      row.appendChild(a); row.appendChild(b); row.appendChild(code);
      body.appendChild(row);
    });
    container.appendChild(body);
  }

  function loadAllDiffs(files) {
    var diffEl = document.getElementById("diff");
    var view = document.getElementById("file-view");
    var preview = document.getElementById("preview");
    var title = document.getElementById("diff-title");
    var back = document.getElementById("all-changes");
    if (back) back.hidden = true;
    if (title) title.textContent = files.length + (files.length === 1 ? " changed file" : " changed files");
    if (diffEl) { diffEl.hidden = false; diffEl.innerHTML = ""; }
    if (view) view.hidden = true;
    if (preview) preview.hidden = true;
    if (!files || !files.length) {
      if (diffEl) diffEl.innerHTML = "<div class=\\"diff-loading\\">No changed files.</div>";
      return;
    }
    var loading = document.createElement("div");
    loading.className = "diff-loading";
    loading.textContent = "Loading diffs…";
    if (diffEl) diffEl.appendChild(loading);
    var paths = files.map(function (f) { return f.path; });
    Promise.all(paths.map(function (path) {
      return api("GET", "/api/changes?path=" + encodeURIComponent(path))
        .then(function (res) { return res.json().then(function (body) { return { path: path, patch: body.patch }; }); })
        .catch(function () { return { path: path, patch: "" }; });
    })).then(function (results) {
      if (!diffEl) return;
      diffEl.innerHTML = "";
      results.forEach(function (result) {
        var section = document.createElement("section");
        section.className = "diff-file";
        renderPatchInto(section, result.patch || "No textual diff available.", result.path);
        diffEl.appendChild(section);
      });
    });
  }

  function loadFileContent(path, btn) {
    selectedPath = path;
    document.querySelectorAll(".tree button").forEach(function (el) {
      el.classList.toggle("on", el.getAttribute("data-path") === path);
    });
    if (btn) btn.classList.add("on");
    var title = document.getElementById("diff-title");
    var diffEl = document.getElementById("diff");
    var view = document.getElementById("file-view");
    var preview = document.getElementById("preview");
    var back = document.getElementById("all-changes");
    if (back) back.hidden = false;
    if (title) title.textContent = path;
    if (diffEl) diffEl.hidden = true;
    if (preview) preview.hidden = true;
    if (view) {
      view.hidden = false;
      view.textContent = "Loading…";
    }
    var pane = document.getElementById("changes-pane");
    if (pane) pane.classList.add("open");
    api("GET", "/api/file?path=" + encodeURIComponent(path))
      .then(function (res) {
        if (!res.ok) throw new Error("Could not load file");
        return res.json();
      })
      .then(function (file) {
        if (view) {
          view.hidden = false;
          view.textContent = String(file.text || "");
        }
        if (preview && /\\.html?$/i.test(path)) {
          preview.hidden = false;
          preview.srcdoc = String(file.text || "");
        }
      })
      .catch(function () {
        if (view) view.textContent = "Could not load " + path;
      });
  }

  function renderChanges(data) {
    var list = document.getElementById("change-list");
    var sum = document.getElementById("changes-sum");
    var files = normalizeChangeFiles(data);
    var computedAdded = files.reduce(function (n, f) { return n + Number(f.added || 0); }, 0);
    var computedDeleted = files.reduce(function (n, f) { return n + Number(f.deleted || 0); }, 0);
    var added = Number(data && data.added || 0) || computedAdded;
    var deleted = Number(data && data.deleted || 0) || computedDeleted;
    var branch = data && (data.branch || data.text) ? (data.branch || data.text) : currentBranch;
    if (branch) setBranchLabel(branch);
    if (sum) sum.textContent = branch + " · " + files.length + (files.length === 1 ? " changed file" : " changed files") + ((added || deleted) ? " · +" + added + " −" + deleted : "");
    var count = document.getElementById("changes-count"); if (count) count.textContent = String(files.length);
    var plus = document.getElementById("changes-plus"); var minus = document.getElementById("changes-minus");
    if (plus) plus.textContent = "+" + added; if (minus) minus.textContent = "−" + deleted;
    var pill = document.getElementById("changes-pill"); if (pill) pill.title = files.length ? files.length + " changed file" + (files.length === 1 ? "" : "s") + " · +" + added + " −" + deleted : "No working-tree changes";
    fileKinds = {};
    files.forEach(function (file) { fileKinds[file.path] = file.kind || (file.untracked ? "untracked" : "modified"); });
    if (list) {
      list.innerHTML = "";
      files.forEach(function (file) {
        var btn = document.createElement("button"); btn.type = "button"; btn.className = "change-file";
        btn.innerHTML = "<span></span><span><span class=\\"plus\\">+" + Number(file.added || 0) + "</span> <span class=\\"minus\\">−" + Number(file.deleted || 0) + "</span></span>";
        btn.querySelector("span").textContent = file.path; btn.addEventListener("click", function () { loadFileContent(file.path, btn); }); list.appendChild(btn);
      });
    }
    setPaths(files.map(function (file) { return file.path; }));
    loadTree();
    if (!selectedPath) {
      loadAllDiffs(files);
    }
  }

  function scheduleWorkspaceRefresh() {
    if (workspaceRefreshTimer) clearTimeout(workspaceRefreshTimer);
    workspaceRefreshTimer = setTimeout(function () { refreshWorkspaceSnapshot(false); }, 450);
  }

  function refreshWorkspaceSnapshot(force) {
    if (workspaceRefreshTimer) { clearTimeout(workspaceRefreshTimer); workspaceRefreshTimer = null; }
    return api("GET", "/api/snapshot").then(function (res) { return res.ok ? res.json() : null; }).then(function (s) {
      if (!s) return;
      if (s.files || s.changed_paths) renderChanges(s);
      if (force && s.sessions) renderSessions(s.sessions, s.active_session_id || activeSessionId);
    }).catch(function () {});
  }

  function appendTerm(text) {
    var out = document.getElementById("term-out");
    if (!out || !text) return;
    var follow = out.scrollHeight - out.scrollTop - out.clientHeight < 40;
    out.textContent = (out.textContent + text).slice(-200000);
    if (follow) out.scrollTop = out.scrollHeight;
  }

  function setPaths(paths) {
    if (!filesBadge) return;
    if (!paths || !paths.length) {
      filesBadge.hidden = true;
      filesBadge.textContent = "";
      return;
    }
    filesBadge.hidden = false;
    filesBadge.textContent = paths.length === 1 ? "1 file" : String(paths.length) + " files";
    filesBadge.title = paths.join("\\n");
  }

  function setReview(text, trust, conclusion) {
    if (!text) return;
    var kind = trust || (conclusion === "none_promoted" ? "none_promoted" : "evidence");
    var copy = conclusion === "none_promoted"
      ? ((boot.none_promoted || "No findings promoted — this is not proof the tree is correct.") + "\\n\\n" + text)
      : text;
    var node = addBlock("review-card", copy, kind);
    if (kind === "none_promoted") node.className = "review-card none";
  }

  function showExec(req) {
    if (!modalEl) return;
    if (!req) {
      modalEl.className = "";
      pendingExecId = null;
      return;
    }
    pendingExecId = req.id;
    pendingExecDigest = req.args_digest;
    if (purposeEl) purposeEl.textContent = req.purpose || "";
    if (previewEl) previewEl.textContent = req.preview || "";
    modalEl.className = "open";
  }

  function handleEvent(ev) {
    if (!ev || !ev.type) return;
    if (ev.event_id) lastEventId = Math.max(lastEventId, Number(ev.event_id) || 0);
    var otherChat = ev.session_id && activeSessionId && ev.session_id !== activeSessionId;
    if (otherChat && /^(note|user|assistant_delta|tool|thinking|usage|agent|review|error|exec_request|exec_resolved)$/.test(ev.type)) return;
    switch (ev.type) {
      case "note":
        addBlock("note", ev.text, /Evidence|controller|verified repair/i.test(ev.text || "") ? "evidence" : "unverified");
        if (/Inference is connected/i.test(ev.text || "")) loadStudio();
        break;
      case "user":
        startTurn(ev.text);
        break;
      case "thinking":
        addThink(ev.text);
        break;
      case "usage":
        addUsage(ev);
        break;
      case "assistant_delta":
        appendAssistant(ev.text);
        break;
      case "tool":
        addTool(ev.name, ev.phase, ev.detail, ev.tool_call_id, ev.tool_action);
        break;
      case "agent":
        if (ev.name !== "critique_task") addTool(ev.name || "agent", ev.phase, ev.detail);
        break;
      case "title":
        setSessionTitle(ev.title);
        renderSessions(ev.sessions, ev.id || activeSessionId);
        break;
      case "term":
        appendTerm(ev.text);
        break;
      case "changes":
        renderChanges(ev);
        break;
      case "exec_request":
        if (!applyingSnapshot) showExec({ id: ev.id, purpose: ev.purpose, preview: ev.preview });
        break;
      case "exec_resolved":
        if (pendingExecId === ev.id) showExec(null);
        addBlock("note", ev.decision === "approve" ? "Run approved. Output is not Evidence." : "Run denied.");
        break;
      case "session_reset":
        if (ev.id) activeSessionId = ev.id;
        resetFeed();
        setSessionTitle(ev.title);
        renderSessions(ev.sessions, ev.id);
        inputEl.focus();
        break;
      case "session_load":
        if (ev.id) activeSessionId = ev.id;
        setSessionTitle(ev.title);
        renderSessions(ev.sessions, ev.id);
        replayEvents(ev.events);
        break;
      case "session_list":
        renderSessions(ev.sessions, ev.id || activeSessionId);
        break;
      case "review":
        setReview((ev.text || "") + (ev.conclusion ? "\\n" + ev.conclusion : ""), ev.trust, ev.conclusion);
        if (ev.findings) {
          findings = ev.findings;
          renderFindings();
        }
        break;
      case "gate":
        renderGate(ev);
        if (ev.findings) { findings = ev.findings; renderFindings(); }
        break;
      case "compare":
        loadStudio();
        break;
      case "watch":
        var watchBadge = document.getElementById("watch-badge");
        if (watchBadge) watchBadge.hidden = !ev.watch;
        break;
      case "model":
        setModel(ev.text);
        if (ev.review_model) {
          var rb = document.getElementById("review-badge");
          if (rb) { rb.textContent = "review " + String(ev.review_model).replace(/^openrouter\\//, ""); rb.title = ev.review_model; }
        }
        break;
      case "busy":
        setBusy(ev.busy);
        if (!ev.busy) scheduleWorkspaceRefresh();
        break;
      case "ended":
        setBusy(false);
        setStatus("Session ended", "err");
        addBlock("note", ev.reason ? "Session ended · " + ev.reason : "Session ended");
        break;
      case "error":
        addBlock("alert", ev.text);
        break;
    }
  }

  function applySnapshot(s) {
    if (!s) return;
    resetUsage();
    if (s.model) setModel(s.model);
    setBusy(s.busy);
    setPaths(s.changed_paths);
    setAlways(s.exec_approval === "always");
    var modeEl = document.getElementById("mode");
    var autoEl = document.getElementById("autonomy");
    if (modeEl && s.agent_mode) modeEl.value = s.agent_mode;
    if (autoEl && s.autonomy) autoEl.value = s.autonomy;
    if (thinkingEl && s.thinking_level) thinkingEl.value = s.thinking_level;
    syncPick("mode");
    syncPick("autonomy");
    syncAutonomyVisual();
    syncPick("thinking");
    syncPick("review-depth");
    syncPick("review-lens");
    if (s.sessions) renderSessions(s.sessions, s.active_session_id);
    if (s.active_session_id) {
      var active = (s.sessions || []).find(function (item) { return item.id === s.active_session_id; });
      setSessionTitle(active && active.title);
    }
    if (s.events && s.events.length) replayEvents(s.events);
    else if (s.last_review_text) setReview(s.last_review_text);
    if (s.pending_exec) showExec(s.pending_exec);
    if (s.files || s.changed_paths) renderChanges(s);
    if (s.ended) {
      setStatus("Session ended", "err");
      addBlock("note", "Session ended · " + s.ended);
    }
    if (s.context_budget) contextCap = s.context_budget;
    var autoBadge = document.getElementById("auto-badge");
    if (autoBadge) autoBadge.hidden = !(s.autonomy === "auto" || s.exec_approval === "always");
    var watchBadge = document.getElementById("watch-badge");
    if (watchBadge) watchBadge.hidden = !s.watch;
    if (s.badges && s.badges.review) {
      var rb = document.getElementById("review-badge");
      if (rb) { rb.textContent = "review " + s.badges.review.label; rb.title = s.badges.review.id; }
    }
    if (s.findings) { findings = s.findings; renderFindings(); }
    if (s.gate) renderGate({ text: JSON.stringify(s.gate) });
    if (s.event_id) lastEventId = s.event_id;
    if (s.costs) studioCosts = s.costs;
    var snapCache = Number(
      s.cache_read_tokens || s.cachedInputTokens || s.cached_input_tokens
      || (s.usage && (s.usage.cache_read_tokens || s.usage.cachedInputTokens || s.usage.cached_input_tokens))
      || (s.costs && (s.costs.cache_read_tokens || s.costs.total_cache_read_tokens || s.costs.cachedInputTokens || s.costs.cached_input_tokens))
      || 0
    ) || 0;
    if (snapCache > 0) snapshotCache = snapCache;
    updateContextRing();
  }

  function renderGate(ev) {
    var el = document.getElementById("ship-gate");
    if (!el) return;
    var gate = ev && ev.text ? (function () { try { return JSON.parse(ev.text); } catch (e) { return null; } })() : null;
    if (!gate || !gate.steps) return;
    if (gate.task) {
      var taskLabel = document.getElementById("task-state-label"); var taskState = document.getElementById("task-state"); var next = document.getElementById("task-next");
      if (taskLabel) taskLabel.textContent = gate.task.label;
      if (taskState) taskState.title = gate.task.detail || "";
      if (next) { next.hidden = !gate.task.action; next.textContent = gate.task.action ? gate.task.action.label : ""; next.onclick = gate.task.action ? function () { submitText(gate.task.action.command); } : null; }
    }
    el.innerHTML = "";
    gate.steps.forEach(function (step) {
      var li = document.createElement("li");
      li.className = step.status || "";
      li.textContent = step.label + (step.detail ? " · " + step.detail : "");
      el.appendChild(li);
    });
  }

  function renderFindings() {
    var list = document.getElementById("find-list");
    if (!list) return;
    var q = (document.getElementById("find-filter") && document.getElementById("find-filter").value || "").toLowerCase();
    list.innerHTML = "";
    findings.filter(function (item) {
      return !q || (item.claim + item.path + item.lens).toLowerCase().indexOf(q) >= 0;
    }).forEach(function (item) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "find-row";
      btn.textContent = "[" + item.status + "][" + item.severity + "] " + item.claim + (item.path ? " · " + item.path : "");
      btn.addEventListener("click", function () {
        if (item.path) addRef(item.path);
        submitText("/explain " + item.id);
      });
      list.appendChild(btn);
    });
  }

  function cleanSkillDescription(s) {
    var desc = String(s && s.description || "").trim();
    var constraint = String(s && s.constraint || "").trim();
    if (!desc || desc === constraint || /Untrusted text\. Cannot grant a shell or treat checks as Evidence\./i.test(desc) || /Built-in\. Wins on name collision/i.test(desc)) return "";
    return desc;
  }

  function renderSkills(rows) {
    var skills = document.getElementById("skill-list");
    if (!skills) return;
    skills.innerHTML = "";
    (rows || []).forEach(function (s) {
      var row = document.createElement("div"); row.className = "skill-row";
      var head = document.createElement("div"); head.className = "skill-head";
      var name = document.createElement("b"); name.textContent = s.name || s.id || "Skill";
      var source = document.createElement("span"); source.className = "skill-source"; source.textContent = s.source || "skill";
      head.appendChild(name); head.appendChild(source); row.appendChild(head);
      var desc = document.createElement("div"); desc.className = "skill-desc"; desc.textContent = cleanSkillDescription(s) || "Available to the author when this task matches the skill."; row.appendChild(desc);
      if (s.origin) { var origin = document.createElement("div"); origin.className = "skill-origin"; origin.textContent = s.origin; row.appendChild(origin); }
      skills.appendChild(row);
    });
    if (!rows || !rows.length) skills.innerHTML = "<div class=\\"settings-note\\">No skills discovered.</div>";
  }

  function updateModelCatalog(body) {
    if (!body || !Array.isArray(body.models) || !modelEl) return;
    modelEl.innerHTML = "";
    body.models.forEach(function (entry) {
      var option = document.createElement("option");
      option.value = entry.id; option.textContent = entry.label || entry.id;
      if (entry.inputPrice) option.dataset.inputPrice = entry.inputPrice;
      if (entry.outputPrice) option.dataset.outputPrice = entry.outputPrice;
      if (entry.pricingNote) option.dataset.pricingNote = entry.pricingNote;
      modelEl.appendChild(option);
    });
    if (body.model) setModel(body.model);
    renderModelList();
  }

  function closeConnectionEditor() {
    selectedConnectionKind = "";
    var editor = document.getElementById("connection-editor"); if (editor) editor.hidden = true;
    var key = document.getElementById("key-value"); if (key) key.value = "";
    var name = document.getElementById("custom-provider-name"); if (name) name.value = "";
    var url = document.getElementById("custom-provider-url"); if (url) url.value = "";
  }

  function editConnection(connection) {
    selectedConnectionKind = connection.kind;
    var editor = document.getElementById("connection-editor");
    var title = document.getElementById("connection-editor-title");
    var copy = document.getElementById("connection-editor-copy");
    var custom = document.getElementById("custom-provider-fields");
    var remove = document.getElementById("remove-key");
    if (title) title.textContent = (connection.connected ? "Replace " : "Connect ") + connection.label;
    if (copy) copy.textContent = "Saved as " + connection.env + ". Connecting also makes this the author provider.";
    if (custom) custom.hidden = connection.kind !== "custom-openai";
    var name = document.getElementById("custom-provider-name"); if (name) name.value = connection.name || "";
    var url = document.getElementById("custom-provider-url"); if (url) url.value = connection.base_url || "";
    if (remove) remove.hidden = !connection.connected || connection.source !== "stored";
    if (editor) editor.hidden = false;
    var key = document.getElementById("key-value"); if (key) key.focus();
  }

  function useConnection(connection) {
    api("POST", "/api/provider", { route: connection.route }).then(function (res) {
      return res.json().then(function (body) {
        if (!res.ok) return addBlock("alert", body.error || "Could not use provider.");
        connectionRows = body.credentials || connectionRows;
        updateModelCatalog(body); renderConnections(connectionRows);
      });
    }).catch(function () { addBlock("alert", "Could not use provider."); });
  }

  function renderConnections(rows) {
    connectionRows = rows || [];
    var list = document.getElementById("connection-list"); if (!list) return;
    list.innerHTML = "";
    connectionRows.forEach(function (connection) {
      var row = document.createElement("div"); row.className = "connection-row" + (connection.active ? " active" : "");
      var copy = document.createElement("div"); copy.className = "connection-copy";
      var title = document.createElement("div"); title.className = "connection-title";
      var name = document.createElement("b"); name.textContent = connection.label; title.appendChild(name);
      var state = document.createElement("span"); state.className = "connection-state " + (connection.active && connection.connected ? "active" : connection.connected ? "ok" : ""); state.textContent = connection.active ? (connection.connected ? "In use" : "Needs key") : connection.connected ? "Connected" : "Available"; title.appendChild(state);
      var meta = document.createElement("div"); meta.className = "connection-meta"; meta.textContent = connection.connected ? ((connection.source === "environment" ? "Environment" : "Stored locally") + " · " + (connection.hint || connection.env)) : connection.env;
      copy.appendChild(title); copy.appendChild(meta); row.appendChild(copy);
      var action = document.createElement("button"); action.type = "button";
      if (connection.kind === "critique" && !connection.connected) { action.textContent = "Connect"; action.onclick = startLogin; }
      else if (connection.connected && !connection.active && connection.route) { action.textContent = "Use"; action.onclick = function () { useConnection(connection); }; }
      else if (connection.connected && connection.source === "environment") { action.textContent = "From env"; action.disabled = true; }
      else { action.textContent = connection.connected ? "Manage" : "Connect"; action.onclick = function () { editConnection(connection); }; }
      row.appendChild(action); list.appendChild(row);
    });
  }

  function renderAudit(rows) {
    var audit = document.getElementById("audit-panel"); if (!audit) return; audit.innerHTML = "";
    (rows || []).slice().reverse().slice(0, 80).forEach(function (a) {
      var row = document.createElement("div"); row.className = "audit-row";
      var at = document.createElement("span"); at.textContent = a.at ? new Date(a.at).toLocaleString() : "";
      var decision = document.createElement("span"); decision.textContent = (a.decision || "") + (a.scope ? " · " + a.scope : "");
      var code = document.createElement("code"); code.textContent = a.preview || a.purpose || "";
      row.appendChild(at); row.appendChild(decision); row.appendChild(code); audit.appendChild(row);
    });
    if (!rows || !rows.length) audit.innerHTML = "<div class=\\"settings-note\\">No approval decisions yet.</div>";
  }

  function loadStudio() {
    api("GET", "/api/studio").then(function (res) { return res.json(); }).then(function (body) {
      var author = document.getElementById("studio-author"); var review = document.getElementById("studio-review");
      if (author && modelEl) { author.innerHTML = modelEl.innerHTML; author.value = modelEl.value; }
      if (review && modelEl) review.innerHTML = modelEl.innerHTML;
      if (body.badges) {
        [[author, body.badges.author], [review, body.badges.review]].forEach(function (pair) {
          var select = pair[0], badge = pair[1]; if (!select || !badge || !badge.id) return;
          if (!Array.from(select.options).some(function (option) { return option.value === badge.id; })) {
            var option = document.createElement("option"); option.value = badge.id; option.textContent = badge.id; select.appendChild(option);
          }
          select.value = badge.id;
        });
        var indep = document.getElementById("studio-indep");
        if (indep) { indep.className = "settings-note" + (body.badges.independent ? "" : " warn"); indep.textContent = body.badges.independent ? "Author and reviewer use different models. Review still requires evidence." : (body.badges.review && body.badges.review.id && body.badges.review.id !== "unset" ? "Author and reviewer use the same model in separate sessions." : "No reviewer configured. Choose a reviewer to run verification."); }
      }
      if (body.skills) slashSkills = body.skills;
      renderConnections(body.credentials || boot.credentials || []);
      renderSkills(body.skills || []);
      studioCosts = body.costs || studioCosts;
      renderUsagePanel(studioCosts);
      renderAudit(body.audit || []);
      var patterns = document.getElementById("approval-patterns");
      if (patterns) {
        patterns.textContent = (body.approval_patterns || []).length ? "" : "No command exceptions.";
        (body.approval_patterns || []).forEach(function (pattern) {
          var row = document.createElement("div"); var label = document.createElement("code"); label.textContent = pattern;
          var revoke = document.createElement("button"); revoke.textContent = "Revoke"; revoke.type = "button";
          revoke.onclick = function () { api("POST", "/api/approval-patterns", { remove: pattern }).then(function () { loadStudio(); }); };
          row.appendChild(label); row.appendChild(revoke); patterns.appendChild(row);
        });
      }
      var tl = document.getElementById("timeline");
      if (tl) { tl.innerHTML = (body.timeline || []).map(function (n) { return "<button type=\\"button\\" class=\\"find-row\\">" + esc(n.kind) + " · " + esc(n.label || n.conclusion || n.id) + "</button>"; }).join(""); }
      var left = document.getElementById("compare-left"); var right = document.getElementById("compare-right");
      if (body.compare && left && right) { left.textContent = (body.compare.left.model || "") + "\\nonly:\\n" + (body.compare.only_left || []).join("\\n"); right.textContent = (body.compare.right.model || "") + "\\nonly:\\n" + (body.compare.only_right || []).join("\\n"); }
      syncPick("studio-author"); syncPick("studio-review");
      trapScrollableMenus();
    }).catch(function () {});
  }

  function openSheet(id) { var el = document.getElementById(id); if (el) el.className = "sheet open"; }
  function closeSheet(id) { var el = document.getElementById(id); if (el) el.className = "sheet"; }

  function renderCommandBrowser() {
    var list = document.getElementById("command-list"); var search = document.getElementById("command-search");
    if (!list) return;
    var q = String(search && search.value || ""); list.innerHTML = "";
    var commandGroups = [
      { label: "Everyday", commands: ["/ask", "/review", "/done", "/undo", "/status", "/settings", "/help"] },
      { label: "Changes and verification", commands: ["/repair", "/diff", "/files", "/checkpoint", "/rollback", "/ship"] },
      { label: "Repository and PRs", commands: ["/prs", "/stats", "/branch", "/stash", "/search"] },
      { label: "Advanced", commands: [] }
    ];
    var items = rankSlashItems(slashCatalog(), q).slice(0, 80);
    function groupFor(item) { return commandGroups.findIndex(function (group) { return group.commands.indexOf(item.value.split(" ")[0]) >= 0; }); }
    if (!q.trim()) items.sort(function (a, b) { var ga = groupFor(a), gb = groupFor(b); return (ga < 0 ? 3 : ga) - (gb < 0 ? 3 : gb); });
    var lastGroup = "";
    items.forEach(function (item) {
      if (!q.trim()) {
        var groupIndex = groupFor(item); var group = commandGroups[groupIndex < 0 ? 3 : groupIndex].label;
        if (group !== lastGroup) { var heading = document.createElement("h3"); heading.textContent = group; heading.className = "command-group"; list.appendChild(heading); lastGroup = group; }
      }
      var row = document.createElement("button"); row.type = "button"; row.className = "command-row";
      var code = document.createElement("span"); code.className = "command-code"; code.textContent = item.value;
      var desc = document.createElement("span"); desc.className = "command-desc"; desc.textContent = item.description || item.label || "";
      var kind = document.createElement("span"); kind.className = "command-kind"; kind.textContent = item.kind;
      row.appendChild(code); row.appendChild(desc); row.appendChild(kind);
      row.addEventListener("click", function () { closeSheet("command-sheet"); inputEl.value = item.value + " "; inputEl.focus(); autosizeInput(); });
      list.appendChild(row);
    });
  }

  function showCommands() { closePicks(); renderCommandBrowser(); openSheet("command-sheet"); var q = document.getElementById("command-search"); if (q) setTimeout(function(){ q.focus(); }, 0); }

  function selectSettingsTab(name) {
    document.querySelectorAll("[data-settings-tab]").forEach(function (b) { b.classList.toggle("on", b.getAttribute("data-settings-tab") === name); });
    document.querySelectorAll("[data-settings-panel]").forEach(function (p) { p.classList.toggle("on", p.getAttribute("data-settings-panel") === name); });
    if (name === "usage") renderUsagePanel(studioCosts);
  }

  function autosizeInput() { inputEl.style.height = "auto"; inputEl.style.height = Math.min(190, Math.max(44, inputEl.scrollHeight)) + "px"; }

  function trapWheel(el) {
    if (!el || el.dataset.wheelTrap === "1") return;
    el.dataset.wheelTrap = "1";
    el.addEventListener("wheel", function (e) {
      e.stopPropagation();
      var top = el.scrollTop <= 0; var bottom = Math.ceil(el.scrollTop + el.clientHeight) >= el.scrollHeight;
      if ((e.deltaY < 0 && top) || (e.deltaY > 0 && bottom)) e.preventDefault();
    }, { passive: false });
  }
  function trapScrollableMenus() {
    [document.getElementById("model-list"), document.getElementById("studio-author-menu"), document.getElementById("studio-review-menu"), document.getElementById("thinking-menu"), document.getElementById("mention-list")].forEach(trapWheel);
  }

  function connect() {
    if (es) {
      es.close();
      es = null;
    }
    es = new EventSource("/api/events?token=" + encodeURIComponent(TOKEN) + "&lastEventId=" + encodeURIComponent(String(lastEventId)));
    es.onmessage = function (msg) {
      try { handleEvent(JSON.parse(msg.data)); } catch (e) {}
    };
    es.onerror = function () {
      setStatus("Reconnecting…", "err");
      if (es) { es.close(); es = null; }
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(connect, 1200);
    };
    es.onopen = function () {
      setStatus("");
      api("GET", "/api/snapshot").then(function (res) { return res.ok ? res.json() : null; }).then(function (s) {
        if (s) applySnapshot(s);
      }).catch(function () {});
    };
  }

  function startLogin() {
    api("POST", "/api/login", {}).then(function (res) {
      return res.json().then(function (body) {
        if (!res.ok) addBlock("alert", body.error || "Could not start Login.");
        else if (body.verification_uri) window.open(body.verification_uri, "_blank", "noopener,noreferrer");
      });
    }).catch(function () {
      addBlock("alert", "Could not start Login.");
    });
  }

  function submitText(raw, steerNow) {
    var text = (raw == null ? inputEl.value : raw).trim();
    var images = raw == null ? pendingImages.slice() : [];
    if (raw == null && (text || images.length)) { inputEl.value = ""; autosizeInput(); }
    if (!text && !images.length) {
      if (steerNow) flushQueue(true);
      return;
    }
    if (raw == null) { pendingImages = []; renderChips(); }
    if (busy && !steerNow) {
      enqueuePrompt(text, images);
      return;
    }
    dispatchPrompt(text || "Look at the attached image.", images, !!steerNow && busy);
  }

  function decide(decision) {
    if (!pendingExecId) return;
    var id = pendingExecId;
    api("POST", "/api/exec", { args_digest: pendingExecDigest, id: id, decision: decision }).then(function () {
      showExec(null);
    }).catch(function () {
      addBlock("alert", "Could not resolve the run.");
    });
  }

  on("commands-open", "click", function () { var pop=document.getElementById("cmd-pop"); if(pop) pop.classList.remove("open"); showCommands(); });
  on("empty-commands", "click", showCommands);
  on("close-commands", "click", function () { closeSheet("command-sheet"); });
  var commandSearch = document.getElementById("command-search");
  if (commandSearch) commandSearch.addEventListener("input", renderCommandBrowser);
  document.querySelectorAll("[data-starter]").forEach(function (btn) { btn.addEventListener("click", function () { inputEl.value = btn.getAttribute("data-starter") || ""; autosizeInput(); inputEl.focus(); }); });
  document.querySelectorAll("[data-settings-tab]").forEach(function (btn) { btn.addEventListener("click", function () { selectSettingsTab(btn.getAttribute("data-settings-tab")); }); });
  on("rail-settings", "click", function () { loadStudio(); openSheet("studio-sheet"); });
  on("close-legend", "click", function () { closeSheet("legend-sheet"); });
  inputEl.addEventListener("input", autosizeInput);
  trapScrollableMenus();

  sendEl.addEventListener("click", function () { submitText(null, false); });
  on("queue-send", "click", function () { flushQueue(true); });
  on("queue-clear", "click", function () { promptQueue = []; renderQueue(); });
  var modelOpen = document.getElementById("model-open");
  var modelMenu = document.getElementById("model-menu");
  var modelFilter = document.getElementById("model-filter");
  if (modelOpen && modelMenu) {
    modelOpen.addEventListener("click", function (e) {
      e.stopPropagation();
      var open = modelMenu.className === "open";
      closePicks();
      if (!open) {
        modelMenu.className = "open";
        modelOpen.setAttribute("aria-expanded", "true");
        renderModelList();
        trapWheel(document.getElementById("model-list"));
        if (modelFilter) modelFilter.focus();
      }
    });
  }
  if (modelFilter) modelFilter.addEventListener("input", renderModelList);
  document.addEventListener("keydown", function (event) {
    if (!(event.metaKey || event.ctrlKey) || String(event.key).toLowerCase() !== "k") return;
    event.preventDefault();
    closePicks();
    if (modelMenu) modelMenu.className = "open";
    if (modelOpen) modelOpen.setAttribute("aria-expanded", "true");
    renderModelList();
    if (modelFilter) modelFilter.focus();
  });
  document.addEventListener("click", function () { closePicks(); });
  if (modelMenu) modelMenu.addEventListener("click", function (e) { e.stopPropagation(); });
  bindPick("mode");
  bindPick("autonomy");
  bindPick("thinking");
  bindPick("review-depth");
  bindPick("review-lens");
  bindPick("term-timeout");
  bindPick("studio-author");
  bindPick("studio-review");
  var mentionBox = document.getElementById("mention");
  if (mentionBox) mentionBox.addEventListener("click", function (e) { e.stopPropagation(); });
  if (thinkingEl) thinkingEl.addEventListener("change", function () {
    saveSetting({ thinking_level: thinkingEl.value });
  });
  function createNewSession() {
    api("POST", "/api/sessions", {})
      .then(function (res) {
        if (!res.ok) {
          return readError(res, "Could not start a new session.").then(function (msg) { addBlock("alert", msg); });
        }
        if (window.innerWidth <= 760) {
          layout.rail = false;
          applyLayout();
        }
        inputEl.focus();
      })
      .catch(function () { addBlock("alert", "Could not start a new session."); });
  }
  on("new-session", "click", createNewSession);
  on("top-new-session", "click", createNewSession);
  on("all-changes", "click", function () {
    selectedPath = "";
    var back = document.getElementById("all-changes");
    if (back) back.hidden = true;
    refreshWorkspaceSnapshot(false).then(function () {
      document.querySelectorAll(".tree button.on").forEach(function (el) { el.classList.remove("on"); });
    });
  });
  on("fork-session", "click", function () {
    api("POST", "/api/sessions/fork", {}).then(function (res) {
      if (!res.ok) return readError(res, "Could not fork this session.").then(function (msg) { addBlock("alert", msg); });
    }).catch(function () {
      addBlock("alert", "Could not fork this session.");
    });
  });
  var searchEl = document.getElementById("session-search");
  if (searchEl) searchEl.addEventListener("input", function () { renderSessions(allSessions, activeSessionId); });

  function syncAutonomyVisual() {
    var open = document.getElementById("autonomy-open"); var sel = document.getElementById("autonomy");
    if (open && sel) open.classList.toggle("auto", sel.value === "auto");
  }

  function renderChips() {
    var el = document.getElementById("ref-chips");
    if (!el) return;
    el.innerHTML = "";
    refs.forEach(function (path, i) {
      var chip = document.createElement("span");
      chip.className = "chip";
      chip.textContent = "@" + path + " ×";
      chip.addEventListener("click", function () { refs.splice(i, 1); renderChips(); });
      el.appendChild(chip);
    });
    sessionMentions.forEach(function (item, i) {
      var chip = document.createElement("span");
      chip.className = "chip";
      chip.textContent = "@" + item.title + " ×";
      chip.addEventListener("click", function () { sessionMentions.splice(i, 1); renderChips(); });
      el.appendChild(chip);
    });
    pendingImages.forEach(function (item, i) {
      var chip = document.createElement("span");
      chip.className = "chip chip-img";
      var img = document.createElement("img");
      img.src = item.preview || ("data:" + item.mimeType + ";base64," + item.data);
      img.alt = item.name || "image";
      chip.appendChild(img);
      var label = document.createElement("span");
      label.textContent = (item.name || "image") + " ×";
      chip.appendChild(label);
      chip.addEventListener("click", function () { pendingImages.splice(i, 1); renderChips(); });
      el.appendChild(chip);
    });
  }

  function isImageFile(file) {
    return file && /^image\\/(png|jpe?g|gif|webp)$/i.test(file.type || "");
  }

  function addImageFile(file) {
    if (!isImageFile(file)) return false;
    if (pendingImages.length >= 8) {
      addBlock("alert", "You can attach up to 8 images.");
      return true;
    }
    if (file.size > 6 * 1024 * 1024) {
      addBlock("alert", "Image is too large (6MB max).");
      return true;
    }
    var reader = new FileReader();
    reader.onload = function () {
      var dataUrl = String(reader.result || "");
      var b64 = dataUrl.split(",")[1] || "";
      if (!b64) return;
      pendingImages.push({
        name: file.name || "paste.png",
        mimeType: file.type || "image/png",
        data: b64,
        preview: dataUrl
      });
      renderChips();
    };
    reader.readAsDataURL(file);
    return true;
  }

  function addRef(path) {
    if (!path || path.indexOf("chat:") === 0) return;
    if (refs.indexOf(path) >= 0) return;
    refs.push(path);
    renderChips();
  }

  function addSessionMention(item) {
    if (!item || !item.id) return;
    if (sessionMentions.some(function (row) { return row.id === item.id; })) return;
    sessionMentions.push({ id: item.id, title: item.title || item.id });
    renderChips();
  }

  function collectPaths(nodes, into) {
    (nodes || []).forEach(function (node) {
      if (!node.dir) into.push(node.path);
      collectPaths(node.children, into);
    });
  }

  function renderTreeNodes(nodes, depth, into) {
    (nodes || []).forEach(function (node) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute("data-path", node.path);
      var kind = node.kind || fileKinds[node.path] || "";
      btn.className = kind ? "kind-" + kind : "";
      if (node.path === selectedPath) btn.classList.add("on");
      btn.style.paddingLeft = String(6 + depth * 12) + "px";
      var twist = document.createElement("span");
      twist.className = "twist";
      var collapsed = !!collapsedDirs[node.path];
      twist.textContent = node.dir ? (collapsed ? "▸" : "▾") : "";
      var label = document.createElement("span");
      label.textContent = node.name;
      btn.appendChild(twist);
      btn.appendChild(label);
      btn.addEventListener("click", function () {
        if (node.dir) {
          collapsedDirs[node.path] = !collapsedDirs[node.path];
          loadTree();
          return;
        }
        addRef(node.path);
        loadFileContent(node.path, btn);
      });
      into.appendChild(btn);
      if (node.dir && !collapsed) renderTreeNodes(node.children || [], depth + 1, into);
    });
  }

  function loadTree() {
    api("GET", "/api/tree").then(function (res) { return res.json(); }).then(function (body) {
      var tree = document.getElementById("tree");
      if (!tree) return;
      tree.innerHTML = "";
      treePaths = [];
      var nodes = body.tree || [];
      collectPaths(nodes, treePaths);
      if (nodes.length === 0) {
        var empty = document.createElement("div");
        empty.className = "hunk";
        empty.textContent = "No tracked files yet.";
        tree.appendChild(empty);
        return;
      }
      renderTreeNodes(nodes, 0, tree);
    }).catch(function () {});
  }
  loadTree();

  function loadBranches() {
    api("GET", "/api/branches").then(function (res) { return res.json(); }).then(function (body) {
      if (body.current) setBranchLabel(body.current);
      var menu = document.getElementById("branch-menu");
      if (!menu) return;
      menu.innerHTML = "";
      (body.branches || []).forEach(function (name) {
        var btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = name === body.current ? name + "  (current)" : name;
        btn.addEventListener("click", function () {
          api("POST", "/api/branch", { name: name, create: false }).then(function (res) { return res.json().then(function (out) {
            if (!res.ok) addBlock("alert", out.error || "Could not switch branch.");
            else {
              setBranchLabel(out.current || name);
              loadTree();
            }
            closePicks();
          }); }).catch(function () {});
        });
        menu.appendChild(btn);
      });
    }).catch(function () {});
  }
  loadBranches();

  var grepEl = document.getElementById("grep");
  var grepTimer = null;
  if (grepEl) grepEl.addEventListener("input", function () {
    clearTimeout(grepTimer);
    grepTimer = setTimeout(function () {
      var q = grepEl.value.trim();
      if (!q) { loadTree(); return; }
      api("GET", "/api/grep?q=" + encodeURIComponent(q)).then(function (res) { return res.json(); }).then(function (body) {
        var tree = document.getElementById("tree");
        if (!tree) return;
        tree.innerHTML = "";
        (body.hits || []).forEach(function (hit) {
          var btn = document.createElement("button");
          btn.type = "button";
          btn.textContent = hit.path + ":" + hit.line + " " + hit.text;
          btn.addEventListener("click", function () { addRef(hit.path); });
          tree.appendChild(btn);
        });
      }).catch(function () {});
    }, 220);
  });

  on("reject-file", "click", function () {
    if (!selectedPath) return;
    api("POST", "/api/changes/revert", { path: selectedPath }).then(function (res) {
      if (!res.ok) return readError(res, "Could not reject that file.").then(function (msg) { addBlock("alert", msg); });
      refreshWorkspaceSnapshot(true);
    }).catch(function () {});
  });
  on("accept-file", "click", function () {
    addBlock("note", selectedPath ? "Kept " + selectedPath + " in the working tree." : "Select a changed file first.");
  });
  function openCommitSheet(createBranch) {
    commitCreatesBranch = !!createBranch;
    api("GET", "/api/commit-preview").then(function (res) { return res.json(); }).then(function (body) {
      var field = document.getElementById("commit-msg");
      var branch = document.getElementById("commit-branch");
      var wrap = document.getElementById("commit-branch-wrap");
      var title = document.getElementById("commit-sheet-title");
      var sheet = document.getElementById("commit-sheet");
      if (field) field.value = body.message || "wip";
      if (branch) branch.value = body.suggested_branch || "critique/changes";
      if (wrap) wrap.hidden = !commitCreatesBranch;
      if (title) title.textContent = commitCreatesBranch ? "Create Branch & Commit" : "Commit";
      if (sheet) sheet.className = "sheet open";
      closePicks();
    }).catch(function () {});
  }
  on("commit", "click", function () { openCommitSheet(false); });
  on("ship-commit", "click", function () { openCommitSheet(true); });
  on("commit-new", "click", function () { openCommitSheet(true); });
  on("commit-current", "click", function () { openCommitSheet(false); });
  on("ship-menu-open", "click", function (e) {
    e.stopPropagation();
    var menu = document.getElementById("ship-menu");
    if (menu) menu.classList.toggle("open");
  });
  on("branch-open", "click", function (e) {
    e.stopPropagation();
    var menu = document.getElementById("branch-menu");
    if (!menu) return;
    var open = !menu.classList.contains("open");
    closePicks();
    if (open) {
      loadBranches();
      menu.classList.add("open");
    }
  });
  on("undo-menu", "click", function () {
    var undo = document.getElementById("undo");
    if (undo) undo.click();
  });
  on("undo", "click", function () {
    api("POST", "/api/undo", {}).then(function (res) { return res.json().then(function (body) {
      addBlock(res.ok ? "note" : "alert", res.ok ? "Undid last commit (soft)." : (body.error || "Undo failed"));
    }); }).catch(function () {});
  });

  on("attach", "click", function () {
    var path = window.prompt("Repo-relative path to attach");
    if (path) addRef(path.trim());
  });
  on("voice", "click", function () {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      addBlock("alert", "Microphone is not available.");
      return;
    }
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
      var rec = new MediaRecorder(stream);
      var chunks = [];
      rec.ondataavailable = function (ev) { if (ev.data.size) chunks.push(ev.data); };
      rec.onstop = function () {
        stream.getTracks().forEach(function (t) { t.stop(); });
        var blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
        var reader = new FileReader();
        reader.onload = function () {
          var data = String(reader.result || "");
          var b64 = data.split(",")[1] || "";
          api("POST", "/api/voice", { wav_b64: b64 }).then(function (res) { return res.json(); }).then(function (body) {
            if (body.transcript) {
              inputEl.value = (inputEl.value ? inputEl.value + " " : "") + body.transcript;
              var t = body.transcript.trim().toLowerCase();
              if (t === "review" || t === "repair" || t === "ship" || t === "exit") submitText("/" + t);
            } else addBlock("alert", body.error || "Could not transcribe.");
          }).catch(function () { addBlock("alert", "Voice transcription failed."); });
        };
        reader.readAsDataURL(blob);
      };
      rec.start();
      setTimeout(function () { if (rec.state === "recording") rec.stop(); }, 8000);
    }).catch(function () { addBlock("alert", "Microphone permission denied."); });
  });

  function saveSetting(body) {
    api("POST", "/api/settings", body).catch(function () { addBlock("alert", "Could not save settings."); });
  }
  var modeEl = document.getElementById("mode");
  var autonomyEl = document.getElementById("autonomy");
  if (modeEl) modeEl.addEventListener("change", function () { saveSetting({ agent_mode: modeEl.value }); });
  if (autonomyEl) autonomyEl.addEventListener("change", function () { saveSetting({ autonomy: autonomyEl.value }); syncAutonomyVisual(); });

  feedEl.addEventListener("click", function (e) {
    var btn = e.target.closest && e.target.closest(".copy");
    if (!btn) return;
    var code = btn.parentNode && btn.parentNode.querySelector("code");
    if (code && navigator.clipboard) navigator.clipboard.writeText(code.textContent || "");
  });

  var gutter = document.getElementById("gutter");
  if (gutter) {
    gutter.addEventListener("mousedown", function (start) {
      var shell = document.querySelector(".shell");
      var onMove = function (ev) {
        var right = Math.max(240, window.innerWidth - ev.clientX);
        document.documentElement.style.setProperty("--changes-w", right + "px");
      };
      var onUp = function () {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      start.preventDefault();
    });
  }

  var cmdOpen = document.getElementById("cmd-open");
  var cmdPop = document.getElementById("cmd-pop");
  if (cmdOpen && cmdPop) {
    cmdOpen.addEventListener("click", function (e) {
      e.stopPropagation();
      var open = cmdPop.classList.toggle("open");
      cmdOpen.setAttribute("aria-expanded", open ? "true" : "false");
    });
    document.addEventListener("click", function (e) {
      if (!cmdPop.contains(e.target) && e.target !== cmdOpen) {
        cmdPop.classList.remove("open");
        cmdOpen.setAttribute("aria-expanded", "false");
      }
    });
  }

  var shell = document.querySelector(".shell");
  var layout = { rail: window.innerWidth > 760, changes: false, term: false };
  try {
    var saved = localStorage.getItem("critique.code-web.layout");
    if (saved) layout = Object.assign(layout, JSON.parse(saved));
  } catch (e) {}
  var desktopRail = layout.rail;
  if (window.innerWidth <= 760) layout.rail = false;
  function applyLayout() {
    if (!shell) return;
    shell.classList.toggle("rail-off", !layout.rail);
    shell.classList.toggle("changes-off", !layout.changes);
    shell.classList.toggle("term-off", !layout.term);
    var pane = document.getElementById("changes-pane");
    if (pane) pane.classList.toggle("open", !!layout.changes);
    var railBtn = document.getElementById("toggle-rail");
    if (railBtn) railBtn.classList.toggle("on", !!layout.rail);
    if (window.innerWidth > 760) desktopRail = layout.rail;
    try { localStorage.setItem("critique.code-web.layout", JSON.stringify(Object.assign({}, layout, { rail: desktopRail }))); } catch (e) {}
  }
  applyLayout();
  function bindToggle(id, key) {
    var el = document.getElementById(id);
    if (!el) return;
    el.addEventListener("click", function () {
      layout[key] = !layout[key];
      applyLayout();
    });
  }
  function closeRail() { layout.rail = false; applyLayout(); var toggle = document.getElementById("toggle-rail"); if (toggle) toggle.focus(); }
  on("close-rail", "click", closeRail);
  on("rail-backdrop", "click", closeRail);
  window.matchMedia("(max-width: 760px)").addEventListener("change", function (event) { layout.rail = event.matches ? false : desktopRail; applyLayout(); });
  document.addEventListener("keydown", function (event) { if (event.key === "Escape" && window.innerWidth <= 760 && layout.rail) closeRail(); });
  bindToggle("toggle-rail", "rail");
  bindToggle("toggle-changes", "changes");
  bindToggle("toggle-term", "term");
  bindToggle("close-changes", "changes");
  on("changes-pill", "click", function () {
    layout.changes = true;
    applyLayout();
  });
  var mark = document.querySelector(".mark");
  if (mark) mark.addEventListener("click", function () {
    if (!layout.rail) { layout.rail = true; applyLayout(); }
  });

  document.addEventListener("keydown", function (e) {
    var meta = e.metaKey || e.ctrlKey;
    if (meta && e.key === "Enter") { e.preventDefault(); submitText(null, true); }
    if (meta && e.key.toLowerCase() === "n") {
      e.preventDefault();
      var neu = document.getElementById("new-session");
      if (neu) neu.click();
    }
    if (meta && e.shiftKey && e.key.toLowerCase() === "f") {
      e.preventDefault();
      var grep = document.getElementById("grep");
      if (grep) grep.focus();
    }
    if (meta && e.key.toLowerCase() === "k" && e.shiftKey) {
      e.preventDefault();
      var pal = document.getElementById("palette");
      if (pal) pal.classList.toggle("open");
      var q = document.getElementById("palette-q");
      if (q) q.focus();
    }
    if (meta && e.key === "k" && !e.shiftKey) { e.preventDefault(); inputEl.focus(); }
  });
  document.addEventListener("dragover", function (e) { e.preventDefault(); });
  document.addEventListener("drop", function (e) {
    e.preventDefault();
    var files = e.dataTransfer && e.dataTransfer.files;
    if (!files) return;
    Array.from(files).forEach(function (file) {
      if (addImageFile(file)) return;
      var reader = new FileReader();
      reader.onload = function () {
        pendingImport = { name: file.name, contents: String(reader.result || "") };
        var sheet = document.getElementById("import-sheet");
        var path = document.getElementById("import-path");
        if (path) path.value = file.name;
        if (sheet) sheet.className = "sheet open";
      };
      reader.readAsText(file);
    });
  });
  inputEl.addEventListener("paste", function (e) {
    var clip = e.clipboardData;
    if (!clip) return;
    var attached = false;
    if (clip.items) {
      for (var i = 0; i < clip.items.length; i++) {
        var item = clip.items[i];
        if (item.kind === "file" && String(item.type || "").indexOf("image/") === 0) {
          var file = item.getAsFile();
          if (file && addImageFile(file)) attached = true;
        }
      }
    }
    if (!attached && clip.files) {
      Array.from(clip.files).forEach(function (file) {
        if (addImageFile(file)) attached = true;
      });
    }
    if (attached && !(clip.getData("text/plain") || "").trim()) e.preventDefault();
  });
  if (filesBadge) filesBadge.addEventListener("click", function () {
    layout.changes = true;
    applyLayout();
  });
  on("term-form", "submit", function (e) {
    e.preventDefault();
    var field = document.getElementById("term-input");
    if (!field) return;
    var command = field.value.trim();
    if (!command) return;
    field.value = "";
    var timeout = document.getElementById("term-timeout");
    var bg = document.getElementById("term-bg");
    api("POST", "/api/terminal", {
      command: command,
      timeout_ms: timeout ? Number(timeout.value) : 60000,
      background: !!(bg && bg.checked),
    }).then(function (res) {
      if (!res.ok) appendTerm("Could not run that command.\\n");
    }).catch(function () {
      appendTerm("Could not run that command.\\n");
    });
  });
  on("term-clear", "click", function () {
    var out = document.getElementById("term-out");
    if (out) out.textContent = "";
  });
  inputEl.addEventListener("input", function () {
    mentionIndex = 0;
    if (slashQuery() || mentionQuery()) renderMention();
    else closeMention();
  });
  inputEl.addEventListener("keydown", function (e) {
    var mentionOpen = document.getElementById("mention") && /(?:^|\\s)open(?:\\s|$)/.test(document.getElementById("mention").className);
    if (mentionOpen && mentionItems.length) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        mentionIndex = (mentionIndex + 1) % mentionItems.length;
        renderMention();
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        mentionIndex = (mentionIndex - 1 + mentionItems.length) % mentionItems.length;
        renderMention();
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        applyMention(mentionItems[mentionIndex], false);
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        applyMention(mentionItems[mentionIndex], suggestMode === "slash");
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        closeMention();
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submitText(null, busy);
    }
  });
  document.querySelectorAll(".cmd-pop button[data-cmd]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var cmd = btn.getAttribute("data-cmd");
      var pop = document.getElementById("cmd-pop");
      if (pop) pop.classList.remove("open");
      if (cmd === "/login") {
        startLogin();
        return;
      }
      submitText(cmd);
    });
  });
  on("approve", "click", function () { decide("approve"); });
  on("always", "click", function () { decide("always"); });
  on("always-prefix", "click", function () {
    if (!pendingExecId) return;
    api("POST", "/api/exec", { args_digest: pendingExecDigest, id: pendingExecId, decision: "always", scope: "session", allowPrefix: true }).then(function () {
      showExec(null);
    }).catch(function () {});
  });
  on("always-session", "click", function () {
    if (!pendingExecId) return;
    api("POST", "/api/exec", { args_digest: pendingExecDigest, id: pendingExecId, decision: "always", scope: "session" }).then(function () {
      showExec(null);
    }).catch(function () {});
  });
  on("stop", "click", function () { api("POST", "/api/interrupt", {}).catch(function () {}); });
  on("review-run", "click", function () { submitText("/review"); });
  on("trust-open", "click", function () {
    var body = document.getElementById("legend-body");
    var sheet = document.getElementById("legend-sheet");
    if (body) body.innerHTML = (boot.legend || []).map(function (row) {
      return "<p><b>" + esc(row.title) + "</b><br>" + esc(row.body) + "</p>";
    }).join("");
    if (sheet) sheet.className = "sheet open";
  });
  on("studio-open", "click", function () { loadStudio(); selectSettingsTab("general"); openSheet("studio-sheet"); });
  on("close-studio", "click", function () { closeSheet("studio-sheet"); });
  on("save-key", "click", function () {
    var value = document.getElementById("key-value");
    var name = document.getElementById("custom-provider-name"); var url = document.getElementById("custom-provider-url");
    api("POST", "/api/keys", { kind: selectedConnectionKind, key: value && value.value, name: name && name.value, base_url: url && url.value }).then(function (res) {
      return res.json().then(function (body) {
        if (!res.ok) return addBlock("alert", body.error || "Could not connect provider.");
        connectionRows = body.credentials || connectionRows; updateModelCatalog(body); renderConnections(connectionRows); closeConnectionEditor();
      });
    }).catch(function () { addBlock("alert", "Could not connect provider."); });
  });
  on("cancel-key", "click", closeConnectionEditor);
  on("remove-key", "click", function () {
    api("POST", "/api/keys/remove", { kind: selectedConnectionKind }).then(function (res) { return res.json().then(function (body) {
      if (!res.ok) return addBlock("alert", body.error || "Could not disconnect provider.");
      connectionRows = body.credentials || connectionRows; renderConnections(connectionRows); closeConnectionEditor();
    }); }).catch(function () { addBlock("alert", "Could not disconnect provider."); });
  });
  on("commit-go", "click", function () {
    var field = document.getElementById("commit-msg");
    var branch = document.getElementById("commit-branch");
    api("POST", "/api/commit", {
      message: field && field.value,
      branch: commitCreatesBranch && branch ? branch.value : undefined,
      create_branch: commitCreatesBranch
    }).then(function (res) { return res.json().then(function (body) {
      addBlock(res.ok ? "note" : "alert", res.ok
        ? "Committed " + (body.sha || "").slice(0, 8) + (body.branch ? " on " + body.branch : "")
        : (body.error || "Commit failed"));
      var sheet = document.getElementById("commit-sheet");
      if (sheet) sheet.className = "sheet";
      if (res.ok) {
        if (body.branch) setBranchLabel(body.branch);
        refreshWorkspaceSnapshot(true);
        loadBranches();
      }
    }); });
  });
  on("commit-cancel", "click", function () {
    var sheet = document.getElementById("commit-sheet");
    if (sheet) sheet.className = "sheet";
  });
  on("import-go", "click", function () {
    var path = document.getElementById("import-path");
    if (!pendingImport || !path) return;
    api("POST", "/api/import", { path: path.value, contents: pendingImport.contents }).then(function (res) {
      var sheet = document.getElementById("import-sheet");
      if (sheet) sheet.className = "sheet";
      pendingImport = null;
      if (!res.ok) return readError(res, "Import failed.").then(function (msg) { addBlock("alert", msg); });
      loadTree();
    });
  });
  on("import-cancel", "click", function () {
    var sheet = document.getElementById("import-sheet");
    if (sheet) sheet.className = "sheet";
    pendingImport = null;
  });
  on("palette-open", "click", function () {
    var pal = document.getElementById("palette");
    if (pal) pal.classList.toggle("open");
  });
  var paletteQ = document.getElementById("palette-q");
  function renderPalette() {
    var list = document.getElementById("palette-list");
    if (!list) return;
    var q = (paletteQ && paletteQ.value || "");
    list.innerHTML = "";
    rankSlashItems(slashCatalog(), q).slice(0, 20).forEach(function (item) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = item.value + " — " + item.label + (item.hint ? " (" + item.hint + ")" : "");
      btn.addEventListener("click", function () {
        var pal = document.getElementById("palette");
        if (pal) pal.classList.remove("open");
        submitText(item.value);
      });
      list.appendChild(btn);
    });
  }
  if (paletteQ) paletteQ.addEventListener("input", renderPalette);
  renderPalette();
  var themeLight = document.getElementById("theme-light");
  function applyTheme(light) {
    document.documentElement.setAttribute("data-theme", light ? "light" : "dark");
    try { localStorage.setItem("critique-code-theme", light ? "light" : "dark"); } catch (e) {}
  }
  if (themeLight) {
    var savedTheme = "";
    try { savedTheme = localStorage.getItem("critique-code-theme") || ""; } catch (e) {}
    var useLight = savedTheme === "light";
    themeLight.checked = useLight;
    applyTheme(useLight);
    themeLight.addEventListener("change", function () { applyTheme(themeLight.checked); });
  }
  document.querySelectorAll(".work-tabs button").forEach(function (btn) {
    btn.addEventListener("click", function () {
      document.querySelectorAll(".work-tabs button").forEach(function (el) { el.classList.remove("on"); });
      btn.classList.add("on");
      var tab = btn.getAttribute("data-tab");
      ["tree", "findings", "timeline", "compare"].forEach(function (id) {
        var pane = document.getElementById("tab-" + id);
        if (pane) pane.hidden = id !== tab;
      });
      if (tab !== "tree") loadStudio();
    });
  });
  var findFilter = document.getElementById("find-filter");
  if (findFilter) findFilter.addEventListener("input", renderFindings);
  var studioAuthor = document.getElementById("studio-author");
  var studioReview = document.getElementById("studio-review");
  if (studioAuthor) studioAuthor.addEventListener("change", function () {
    api("POST", "/api/model", { id: studioAuthor.value }).catch(function () {});
  });
  if (studioReview) studioReview.addEventListener("change", function () {
    api("POST", "/api/review-model", { id: studioReview.value }).catch(function () {});
  });
  document.querySelectorAll(".sheet").forEach(function (sheet) {
    sheet.addEventListener("click", function (e) { if (e.target === sheet) sheet.className = "sheet"; });
  });
  var costEl = document.getElementById("cost");
  if (costEl) costEl.addEventListener("click", function () {
    loadStudio();
    var sheet = document.getElementById("studio-sheet");
    if (sheet) sheet.className = "sheet open";
  });
  on("deny", "click", function () { decide("deny"); });
  if (alwaysEl) {
    alwaysEl.addEventListener("change", function () {
      api("POST", "/api/settings", { exec_approval: alwaysEl.checked ? "always" : "prompt" }).then(function (res) { return res.json(); }).then(function (body) { if (body.error) throw new Error(body.error); var autonomySelect = document.getElementById("autonomy"); if (autonomySelect) autonomySelect.value = body.autonomy; syncPick("autonomy"); syncAutonomyVisual(); }).catch(function () {
        addBlock("alert", "Could not save command approval.");
      });
    });
  }
  if (modelEl) {
    modelEl.addEventListener("change", function () {
      var id = modelEl.value;
      if (!id) return;
      api("POST", "/api/model", { id: id }).then(function (res) {
        return res.json().then(function (body) {
          if (!res.ok) addBlock("alert", body.error || "Could not change model.");
          else setModel(body.model || id);
        });
      }).catch(function () {
        addBlock("alert", "Could not change model.");
      });
    });
  }

  api("GET", "/api/snapshot").then(function (res) {
    if (!res.ok) {
      return readError(res, "Could not load this session.").then(function (msg) {
        setStatus(msg, "err");
        addBlock("alert", msg);
      });
    }
    return res.json().then(applySnapshot);
  }).catch(function () {
    setStatus("Could not load this session", "err");
    addBlock("alert", "Could not load this session. Refresh the loopback tab.");
  });
  renderModelList();
  renderCommandBrowser();
  autosizeInput();
  syncAutonomyVisual();
  updateContextRing();
  loadStudio();
  refreshWorkspaceSnapshot(false);
  connect();
})();
</script>
</body>
</html>
`
}
