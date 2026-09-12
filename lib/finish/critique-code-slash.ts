export type SlashItemKind = 'command' | 'skill'

export type SlashItem = {
  kind: SlashItemKind
  value: string
  label: string
  description: string
  hint?: string
}

const BACK_VALUES = new Set(['back', 'done'])

export function slashCatalog(input: {
  commands?: ReadonlyArray<{ value: string; label: string; description: string; hint?: string }>
  skills?: ReadonlyArray<{
    id: string
    name: string
    description?: string
    source?: string
    constraint?: string
  }>
}): SlashItem[] {
  const commands: SlashItem[] = (input.commands ?? [])
    .filter((item) => item.value && !BACK_VALUES.has(item.value))
    .map((item) => ({
      kind: 'command',
      value: item.value,
      label: item.label,
      description: item.description,
      ...(item.hint ? { hint: item.hint } : {}),
    }))
  const seen = new Set(commands.map((item) => item.value.replace(/^\/+/, '').toLowerCase()))
  const skills: SlashItem[] = []
  for (const skill of input.skills ?? []) {
    const id = skill.id.trim()
    if (!id || seen.has(id.toLowerCase())) continue
    seen.add(id.toLowerCase())
    skills.push({
      kind: 'skill',
      value: `/${id}`,
      label: skill.name,
      description: skill.description?.trim() || skill.constraint?.trim() || 'Author skill',
      hint: skill.source ?? 'skill',
    })
  }
  return [...commands, ...skills]
}

export function matchSlashSkill(
  line: string,
  skills: ReadonlyArray<{ id: string; name: string }>,
): { id: string; name: string } | undefined {
  const token = line.trim().replace(/^\/+/, '').split(/\s/)[0]?.toLowerCase() ?? ''
  if (!token) return undefined
  return skills.find((skill) => {
    const id = skill.id.toLowerCase()
    const name = skill.name.toLowerCase().replace(/\s+/g, '-')
    return id === token || name === token
  })
}

export function formatSkillPrompt(skill: { id: string; name: string; description: string }): string {
  return [
    `Follow the ${skill.name} skill (${skill.id}). ${skill.description}`,
    `Read skills/${skill.id}/SKILL.md if you need the full instructions. This is not Evidence.`,
  ].join('\n')
}

export function formatUnknownCommand(command: string, closest?: SlashItem): string {
  const token = command.trim().split(/\s/)[0] ?? command
  const base = `Unknown command ${token}. Type / to pick one, or /help.`
  if (!closest) return base
  return `${base} Closest: ${closest.value}`
}

function compact(value: string): string {
  return value.toLowerCase().replace(/^\/+/, '').replace(/[^a-z0-9]+/g, '')
}

function editDistance(left: string, right: string): number {
  if (left === right) return 0
  if (!left) return right.length
  if (!right) return left.length
  const a = left.length > 32 ? left.slice(0, 32) : left
  const b = right.length > 32 ? right.slice(0, 32) : right
  const previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = previous[0]!
    previous[0] = i
    for (let j = 1; j <= b.length; j += 1) {
      const above = previous[j]!
      previous[j] = Math.min(
        above + 1,
        previous[j - 1]! + 1,
        diagonal + (a[i - 1] === b[j - 1] ? 0 : 1),
      )
      diagonal = above
    }
  }
  return previous[b.length]!
}

function subsequencePenalty(query: string, text: string): number | null {
  if (!query) return 0
  if (query.length > text.length) return null
  let qi = 0
  let penalty = 0
  let last = -1
  for (let i = 0; i < text.length && qi < query.length; i += 1) {
    if (text[i] !== query[qi]) continue
    if (last >= 0) penalty += i - last - 1
    last = i
    qi += 1
  }
  return qi === query.length ? penalty : null
}

export function slashItemScore(query: string, item: SlashItem): number | null {
  const raw = query.trim().toLowerCase().replace(/^\/+/, '')
  if (!raw) return item.kind === 'skill' ? 0.5 : 0

  const value = item.value.toLowerCase().replace(/^\/+/, '')
  const label = item.label.toLowerCase()
  const valueCompact = compact(item.value)
  const queryCompact = compact(raw)
  const hay = `${value} ${label} ${item.description} ${item.hint ?? ''}`.toLowerCase()

  if (value === raw || label === raw || valueCompact === queryCompact) return 0
  if (value.startsWith(raw)) return 1 + Math.max(0, value.length - raw.length) * 0.01
  if (label.startsWith(raw)) return 2
  if (queryCompact && valueCompact.startsWith(queryCompact)) return 3
  const at = hay.indexOf(raw)
  if (at >= 0) return 10 + at * 0.01

  const sub = subsequencePenalty(queryCompact, valueCompact)
    ?? subsequencePenalty(queryCompact, compact(label))
  if (sub != null) return 40 + sub

  const parts = [valueCompact, compact(label), ...value.split(/\s+/).map(compact)]
  let dist = Number.POSITIVE_INFINITY
  for (const part of parts) {
    if (!part) continue
    dist = Math.min(dist, editDistance(queryCompact, part))
  }
  const max = Math.max(2, Math.floor(queryCompact.length / 3) + 1)
  if (Number.isFinite(dist) && dist <= max) return 80 + dist
  return null
}

export function rankSlashItems(items: readonly SlashItem[], query: string): SlashItem[] {
  if (!query.trim()) return [...items]
  const scored = items.flatMap((item) => {
    const score = slashItemScore(query, item)
    return score == null ? [] : [{ item, score }]
  })
  scored.sort((left, right) => {
    if (left.score !== right.score) return left.score - right.score
    if (left.item.value.length !== right.item.value.length) {
      return left.item.value.length - right.item.value.length
    }
    if (left.item.kind !== right.item.kind) return left.item.kind === 'command' ? -1 : 1
    return left.item.label.localeCompare(right.item.label)
  })
  return scored.map((row) => row.item)
}

export function closestSlashMatch(items: readonly SlashItem[], query: string): SlashItem | undefined {
  const top = rankSlashItems(items, query)[0]
  if (!top) return undefined
  const score = slashItemScore(query, top)
  if (score == null) return undefined
  if (score <= 5) return top
  if (score >= 80 && score < 90) return top
  return undefined
}

export function filterMenuRows<T extends { value: string; label: string; description?: string }>(
  items: readonly T[],
  query: string,
): T[] {
  const back = items.filter((item) => BACK_VALUES.has(item.value))
  const rest = items.filter((item) => !BACK_VALUES.has(item.value))
  if (!query.trim()) return [...rest, ...back]
  const ranked = rankSlashItems(
    rest.map((item) => ({
      kind: 'command' as const,
      value: item.value,
      label: item.label,
      description: item.description ?? '',
    })),
    query,
  )
  const byValue = new Map(rest.map((item) => [item.value, item]))
  return [...ranked.flatMap((item) => {
    const original = byValue.get(item.value)
    return original ? [original] : []
  }), ...back]
}
