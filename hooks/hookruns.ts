import type { HookDef, HookOutcome, HookRun } from '../types'

// Hook events: what fires them, how each is drawn, and what a run of them tells.
// Times are the event's own, all its hooks together, on the mod's clock (observed). Which
// hooks ran is matched from the configured ones by event and matcher (inferred): Claude Code
// runs them beneath the mod and reports only their folded answer.

// The events listed, in the order a prompt meets them, each with a color for its ticks and label.
export const HOOK_EVENTS: { id: string; color: string }[] = [
  { id: 'SessionStart', color: '#8b93a1' },
  { id: 'UserPromptSubmit', color: '#3d6fd6' },
  { id: 'PreToolUse', color: '#c98a1a' },
  { id: 'PermissionRequest', color: '#b8682a' },
  { id: 'PostToolUse', color: '#1d9a85' },
  { id: 'PostToolUseFailure', color: '#d0453a' },
  { id: 'Notification', color: '#7b5fd6' },
  { id: 'SubagentStart', color: '#9a6a3a' },
  { id: 'SubagentStop', color: '#9a6a3a' },
  { id: 'PreCompact', color: '#5a9fc2' },
  { id: 'PostCompact', color: '#5a9fc2' },
  { id: 'Stop', color: '#3f9a46' },
  { id: 'StopFailure', color: '#d0453a' },
  { id: 'SessionEnd', color: '#8b93a1' },
]

export const HOOK_BLOCKED = '#d0453a'

export const hookColor = (event: string) => HOOK_EVENTS.find(one => one.id === event)?.color ?? '#d59a2c'

// Events tied to one tool call: drawn under that call, not as steps of their own.
export const TOOL_EVENTS = ['PreToolUse', 'PermissionRequest', 'PostToolUse', 'PostToolUseFailure']

// A run past this long ran something even when no configured hook is known (a plugin's own, say).
export const RAN_MS = 20

// A short name for what a hook runs: a script's file name, never its arguments.
export const hookName = (entry: Record<string, unknown>) => {
  const type = String(entry.type ?? 'command')
  if (type === 'http') {
    const url = String(entry.url ?? '')
    return url.replace(/^\w+:\/\//, '').split(/[/?#]/)[0] || 'http hook'
  }
  if (type === 'prompt' || type === 'agent') return `${type} hook`
  if (type === 'mcp_tool') return `${String(entry.server ?? 'mcp')}/${String(entry.tool ?? 'tool')}`
  const command = String(entry.command ?? '').trim()
  const words = command.split(/\s+/).map(word => word.replace(/^["']|["']$/g, ''))
  const script = words.find(word => /\.(sh|bash|zsh|py|js|mjs|cjs|ts|rb|pl|ps1)$/i.test(word))
  const pick = script ?? words.find(word => word && !/^(bash|sh|zsh|node|python3?|npx|bunx?|uvx?|deno|env|sudo|exec)$/.test(word) && !word.startsWith('-')) ?? words[0] ?? ''
  const base = pick.split(/[\\/]/).pop() ?? pick
  return (base.length > 40 ? `${base.slice(0, 39)}…` : base) || 'command hook'
}

// The configured hooks in one settings object's `hooks` key.
export const defsFromSettings = (hooks: unknown, source: string): HookDef[] => {
  if (!hooks || typeof hooks !== 'object') return []
  const defs: HookDef[] = []
  for (const [event, groups] of Object.entries(hooks as Record<string, unknown>)) {
    if (!Array.isArray(groups)) continue
    for (const group of groups) {
      const matcher = typeof group?.matcher === 'string' && group.matcher ? group.matcher : undefined
      const list = Array.isArray(group?.hooks) ? group.hooks : []
      for (const entry of list) {
        if (entry && typeof entry === 'object') defs.push({ event, matcher, name: hookName(entry as Record<string, unknown>), source })
      }
    }
  }
  return defs
}

// A matcher as settings write it: empty or `*` is every one, else a name, `A|B` or a pattern.
export const matcherFits = (matcher: string | undefined, value: string | undefined) => {
  if (!matcher || matcher === '*') return true
  if (value === undefined) return true
  try {
    return new RegExp(`^(?:${matcher})$`).test(value)
  } catch {
    return matcher === value
  }
}

// What an event's matcher is held against, as Claude Code matches it.
export const matchValue = (event: string, e: Record<string, unknown>): string | undefined => {
  if (TOOL_EVENTS.includes(event)) return String(e.tool ?? e.tool_name ?? '')
  if (event === 'SessionStart') return e.source as string | undefined
  if (event === 'PreCompact' || event === 'PostCompact') return e.trigger as string | undefined
  if (event === 'Notification') return e.notification_type as string | undefined
  if (event === 'SubagentStart' || event === 'SubagentStop') return e.agent_type as string | undefined
  return undefined
}

export const defsFor = (defs: HookDef[], event: string, value: string | undefined) => defs.filter(def => def.event === event && matcherFits(def.matcher, value))

const firstLine = (text: string) => {
  const line = text.trim().split(/\n/)[0] ?? ''
  return line.length > 160 ? `${line.slice(0, 159)}…` : line
}

const contextOf = (value: unknown) => (Array.isArray(value) ? value.map(String).join('\n') : typeof value === 'string' ? value : '')

// What the folded answer says the hooks did. A block means something else on each event.
export const outcomeOf = (event: string, result: Record<string, unknown> | undefined): { outcome: HookOutcome; reason?: string; added?: number } => {
  const answer = result ?? {}
  const context = contextOf(answer.additionalContext)
  const added = context ? Math.ceil(context.length / 4) : undefined
  if (event === 'PreToolUse') {
    if (typeof answer.deny === 'string') return { outcome: 'blocked', reason: firstLine(answer.deny), added }
    if (typeof answer.ask === 'string') return { outcome: 'asked', reason: firstLine(answer.ask), added }
    if (answer.allow === true) return { outcome: 'allowed', added }
    return { outcome: 'ok', added }
  }
  if (answer.preventContinuation) return { outcome: 'stopped', reason: typeof answer.stopReason === 'string' ? firstLine(answer.stopReason) : undefined, added }
  if (typeof answer.block === 'string') {
    const reason = firstLine(answer.block)
    if (event === 'Stop' || event === 'SubagentStop') return { outcome: 'continued', reason, added }
    if (event === 'PostToolUse' || event === 'PostToolUseFailure') return { outcome: 'feedback', reason, added }
    return { outcome: 'blocked', reason, added }
  }
  const decision = answer.decision as { behavior?: string; message?: string } | undefined
  if (event === 'PermissionRequest' && decision?.behavior === 'deny') return { outcome: 'blocked', reason: decision.message ? firstLine(decision.message) : undefined, added }
  if (event === 'PermissionRequest' && decision?.behavior === 'allow') return { outcome: 'allowed', added }
  return { outcome: 'ok', added }
}

// A run worth listing: hooks are configured for it, it answered something, or it took real time.
export const ranHooks = (run: Pick<HookRun, 'hooks' | 'outcome' | 'added' | 'ms'>) => run.hooks.length > 0 || run.outcome !== 'ok' || Boolean(run.added) || run.ms >= RAN_MS

export const isHookProblem = (run: HookRun) => run.outcome === 'blocked' || run.outcome === 'stopped' || run.outcome === 'failed'

// The outcome in a few words, as a run's line says it.
export const outcomeText = (run: HookRun) => {
  switch (run.outcome) {
    case 'allowed':
      return run.event === 'PreToolUse' ? 'allowed without a prompt' : 'allowed'
    case 'asked':
      return 'asked you first'
    case 'blocked':
      return run.event === 'UserPromptSubmit' ? 'blocked the prompt' : run.event === 'PreToolUse' ? 'denied the call' : 'blocked'
    case 'continued':
      return 'kept Claude going'
    case 'feedback':
      return 'sent feedback to Claude'
    case 'stopped':
      return 'stopped the session'
    case 'failed':
      return 'failed'
    default:
      return run.added ? `added ≈${run.added} tok to context` : 'let it go on'
  }
}

export const runLabel = (run: HookRun) => (run.hooks.length ? [...new Set(run.hooks)].join(', ') : 'hooks')

export const median = (values: number[]) => {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? (sorted[mid] ?? 0) : Math.round(((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2)
}

export type EventRow = { event: string; fired: number; total: number; median: number; blocked: number; failed: number }

// Runs by event, slowest in all first.
export const byEvent = (runs: HookRun[]): EventRow[] => {
  const rows = new Map<string, HookRun[]>()
  for (const run of runs) rows.set(run.event, [...(rows.get(run.event) ?? []), run])
  return [...rows.entries()]
    .map(([event, list]) => ({
      event,
      fired: list.length,
      total: list.reduce((sum, run) => sum + run.ms, 0),
      median: median(list.map(run => run.ms)),
      blocked: list.filter(run => run.outcome === 'blocked').length,
      failed: list.filter(run => run.outcome === 'failed' || run.outcome === 'stopped').length,
    }))
    .sort((a, b) => b.total - a.total || b.fired - a.fired)
}

export type HookRow = { name: string; event: string; source: string; runs: number; total: number; blocked: number }

// Runs by configured hook: a run that matched two hooks counts for each, its time shared between them.
export const byHook = (runs: HookRun[]): HookRow[] => {
  const rows = new Map<string, HookRow>()
  for (const run of runs) {
    const names = run.hooks.length ? run.hooks : ['(not in settings)']
    names.forEach((name, at) => {
      const key = `${run.event}\u0000${name}`
      const row = rows.get(key) ?? { name, event: run.event, source: run.sources[at] ?? '', runs: 0, total: 0, blocked: 0 }
      row.runs += 1
      row.total += run.ms / names.length
      row.blocked += Number(run.outcome === 'blocked')
      rows.set(key, row)
    })
  }
  return [...rows.values()].map(row => ({ ...row, total: Math.round(row.total) })).sort((a, b) => b.total - a.total || b.runs - a.runs)
}

// One lane of ticks on the prompt's timeline: each run a short upright bar at its share of the span.
export const svgLane = (ticks: { at: number; color: string; ring?: boolean }[], width: number, height: number) => {
  const marks = ticks
    .map(tick => {
      const x = Math.max(0, Math.min(width - 4, Math.round(tick.at * (width - 4))))
      const ring = tick.ring ? `<rect x="${x - 2}" y="0" width="8" height="${height}" rx="3" fill="${tick.color}" fill-opacity="0.25"/>` : ''
      return `${ring}<rect x="${x}" y="1" width="4" height="${height - 2}" rx="2" fill="${tick.color}"/>`
    })
    .join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect x="0" y="${height / 2}" width="${width}" height="1" fill="#8b93a1" fill-opacity="0.3"/>${marks}</svg>`
}

// The same lane in text: a rule with a mark in each cell a run falls in.
export const textLane = (ticks: { at: number; ring?: boolean }[], cells: number) => {
  const row = Array.from({ length: Math.max(1, cells) }, () => '·')
  for (const tick of ticks) {
    const at = Math.max(0, Math.min(row.length - 1, Math.floor(tick.at * row.length)))
    row[at] = tick.ring ? '✕' : row[at] === '│' || row[at] === '┃' ? '┃' : '│'
  }
  return row.join('')
}

// Spans on the same timeline (model requests, tool calls), as the lane above the ticks.
export const svgSpans = (spans: { from: number; to: number; color: string }[], width: number, height: number) => {
  const rects = spans
    .map(span => {
      const x = Math.max(0, Math.min(width - 2, Math.round(span.from * width)))
      const w = Math.max(2, Math.round((span.to - span.from) * width))
      return `<rect x="${x}" y="2" width="${Math.min(w, width - x)}" height="${height - 4}" rx="2" fill="${span.color}" fill-opacity="0.75"/>`
    })
    .join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect x="0" y="0" width="${width}" height="${height}" rx="3" fill="#8b93a1" fill-opacity="0.12"/>${rects}</svg>`
}

export const textSpans = (spans: { from: number; to: number; mark: string }[], cells: number) => {
  const row = Array.from({ length: Math.max(1, cells) }, () => ' ')
  for (const span of spans) {
    const from = Math.max(0, Math.min(row.length - 1, Math.floor(span.from * row.length)))
    const to = Math.max(from, Math.min(row.length - 1, Math.ceil(span.to * row.length) - 1))
    for (let at = from; at <= to; at += 1) row[at] = span.mark
  }
  return row.join('')
}
