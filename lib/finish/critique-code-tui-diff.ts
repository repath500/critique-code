import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { paint, TUI_BOLD, TUI_CYAN, TUI_GREEN, TUI_MUTED, TUI_RED } from './critique-code-tui-theme.ts'

const git = promisify(execFile)
const limit = 32_000

// Keep the index and working copy separate. An edit that reverses a staged
// patch disappears entirely when diffing against HEAD alone.
export async function authorDiff(cwd: string, path: string | undefined, color: boolean): Promise<string> {
  const sections = await Promise.all(['Staged', 'Unstaged'].map(async name => {
    const { stdout } = await git('git', [
      '--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '--no-color',
      ...(name === 'Staged' ? ['--cached'] : []), '--', ...(path ? [path] : []),
    ], { cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 10_000 })
    if (!stdout) return ''
    const files = stdout.match(/^diff --git /gm)?.length ?? 0
    const heading = paint(color, TUI_BOLD, name + '  ·  ' + files + (files === 1 ? ' file' : ' files'))
    const lines = stdout.slice(0, limit).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '').trimEnd().split('\n')
    const body = lines.map(line => {
      if (line.startsWith('diff --git ')) return paint(color, TUI_BOLD + TUI_CYAN, line)
      if (/^(--- |\+\+\+ |index |@@ )/.test(line)) return paint(color, TUI_MUTED, line)
      if (line.startsWith('+')) return paint(color, TUI_GREEN, line)
      if (line.startsWith('-')) return paint(color, TUI_RED, line)
      return line
    })
    if (stdout.length > limit) body.push('… Output truncated. Use /diff <path> to narrow the patch.')
    return [heading, ...body].join('\n')
  }))
  return sections.filter(Boolean).join('\n\n') || 'No staged or unstaged changes to tracked files.'
}
