import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Task identity for the task-review workflow. A stable id derives from the
 * whitespace-normalized task text; these helpers compute it locally so the
 * engine can name the task a `tasks.md` change just checked without a new event
 * field.
 */

/** Stable 16-hex id of one numbered task's text. */
export function taskIdOf(text: string): string {
  return createHash('sha256').update(text.replace(/\s+/gu, ' ').trim()).digest('hex').slice(0, 16)
}

/** The checked `- [x] N.N text` task ids, in file order. */
export function checkedTaskIds(markdown: string): string[] {
  const ids: string[] = []
  for (const match of markdown.matchAll(/^\s*-\s*\[[xX]\]\s+(\d+(?:\.\d+)*)\s+(\S.*?)\s*$/gmu)) {
    ids.push(taskIdOf(match[2] ?? ''))
  }
  return ids
}

/** The checked task ids of one change, or undefined when its tasks.md is unreadable. */
export function checkedTaskIdsOf(workspace: string, change: string): string[] | undefined {
  try {
    return checkedTaskIds(
      readFileSync(join(workspace, 'openspec', 'changes', change, 'tasks.md'), 'utf8'),
    )
  } catch {
    return undefined
  }
}

/** True only while the task is checked in the live tasks.md. */
export function isTaskChecked(workspace: string, change: string, taskId: string): boolean {
  return checkedTaskIdsOf(workspace, change)?.includes(taskId) ?? false
}

export interface NumberedTask {
  readonly id: string
  readonly number: string
  readonly text: string
}

/** One numbered task by its stable id, checked or not. */
export function findTaskOf(markdown: string, taskId: string): NumberedTask | undefined {
  for (const match of markdown.matchAll(/^\s*-\s*\[[ xX]\]\s+(\d+(?:\.\d+)*)\s+(\S.*?)\s*$/gmu)) {
    const text = match[2] ?? ''
    if (taskIdOf(text) === taskId) {
      return { id: taskId, number: match[1] ?? '', text }
    }
  }
  return undefined
}

/** One numbered task of one change, or undefined when tasks.md is unreadable. */
export function taskOf(
  workspace: string,
  change: string,
  taskId: string,
): NumberedTask | undefined {
  try {
    return findTaskOf(
      readFileSync(join(workspace, 'openspec', 'changes', change, 'tasks.md'), 'utf8'),
      taskId,
    )
  } catch {
    return undefined
  }
}

/** One numbered task line with its checkbox state. */
export interface NumberedTaskLine extends NumberedTask {
  readonly checked: boolean
}

const TASK_LINE = /^\s*-\s*\[([ xX])\]\s+(\d+(?:\.\d+)*)\s+(\S.*?)\s*$/gmu

/** Every numbered task in file order, checked or not. */
export function numberedTasks(markdown: string): NumberedTaskLine[] {
  const tasks: NumberedTaskLine[] = []
  for (const match of markdown.matchAll(TASK_LINE)) {
    const text = match[3] ?? ''
    tasks.push({
      id: taskIdOf(text),
      number: match[2] ?? '',
      text,
      checked: match[1]?.toLowerCase() === 'x',
    })
  }
  return tasks
}

/** How a lane's worker runs: a `write` lane needs its own worktree root. */
export type TaskLaneMode = 'read' | 'write'

/** One level-2 lane heading: its title, owned paths, and unchecked tasks. */
export interface TaskLaneView {
  readonly n: number
  readonly title: string
  readonly owned: readonly string[]
  readonly unchecked: readonly string[]
  readonly checked: readonly string[]
  /** Whether the title carries `serial`. Only the tail form is excluded from work. */
  readonly serial: boolean
  /** `read` only when the heading says so; everything else is write-scoped. */
  readonly mode: TaskLaneMode
  /** The `resource:` entries the heading names, e.g. `resource:stand`. */
  readonly resources: readonly string[]
  /** The plan tail: the last heading, labelled `serial`, naming a resource. */
  readonly tail: boolean
}

/** One backticked heading token: a path, a `mode:` annotation, or a resource. */
function headingToken(
  token: string,
  ownedContext = false,
): { path?: string; mode?: TaskLaneMode; resource?: string } {
  const trimmed = token.trim()
  const resource = /^resource:\s*(\S.*?)\s*$/iu.exec(trimmed)
  if (resource !== null) return { resource: `resource:${resource[1] ?? ''}` }
  const mode = /^mode:\s*(read|write)\s*$/iu.exec(trimmed)
  if (mode !== null) return { mode: mode[1]?.toLowerCase() as TaskLaneMode }
  // A root-level filename (`CHANGELOG.md`, `.gitignore`) is an owned path even
  // without a separator; another bare word is prose, not a path.
  if (
    /[\\/]|\*/u.test(trimmed) ||
    /^\.?[A-Za-z0-9_.-]+\.[A-Za-z0-9]+$/u.test(trimmed) ||
    /^\.[A-Za-z0-9_.-]+$/u.test(trimmed) ||
    /^(?:Makefile|Dockerfile|LICENSE|NOTICE)$/iu.test(trimmed) ||
    (ownedContext && /^[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(trimmed))
  ) {
    return { path: trimmed }
  }
  return {}
}

/**
 * Parse the level-2 headings as lanes. A heading's backticked path-like tokens
 * are its owned paths; `mode:` and `resource:` annotations are metadata, not
 * paths. The numbered tasks until the next level-2 heading belong to it. A
 * heading is a serial tail only when it is the last heading and names a shared
 * resource; a middle or bare `serial` heading stays ordinary work.
 */
/**
 * The unquoted `mode:` and `resource:` annotations a heading names. Backticked
 * spans are blanked first, so the token scan reads them exactly once.
 */
function unquotedLaneMeta(title: string): {
  readonly mode?: TaskLaneMode
  readonly resources: readonly string[]
} {
  // Quoted prose and code spans are text, not metadata: an error message that
  // mentions `mode: read` must never make the lane read-only. Code spans are
  // protected first, so a quote inside one cannot pair with a later quote.
  const stripQuoted = (value: string): string =>
    value.replace(/(`[^`]*`)|"[^"]*"|'(?=[^']*\s)[^']*'/gu, (_, code?: string) => code ?? ' ')
  const plain = stripQuoted(title).replace(/`[^`]*`/gu, ' ')
  // A mode annotation sits at the heading start, after a dash, or anywhere in a
  // parenthesized metadata list (comma-separated).
  // A mode annotation is a whole metadata entry: inside parentheses the entry must
  // be exactly `mode: read|write`, so prose ("reject mode: read for writes") and
  // compound keys never count.
  const grouped = [...plain.matchAll(/\(([^()]*)\)/gu)]
    .flatMap((group) => (group[1] ?? '').split(','))
    .map((entry) => /^mode:\s*(read|write)$/iu.exec(entry.trim())?.[1])
    .find((mode) => mode !== undefined)
  const outside =
    /(^|\s-\s)mode:\s*(read|write)(?=\s*(?:[),;]|$))/iu.exec(plain.replace(/\([^()]*\)/gu, ' '))?.[2] ??
    // A trailing declaration after a backticked token is metadata, not prose.
    /`[^`]*`\s*[,;]\s*mode:\s*(read|write)(?=[\s,;)]|$)/iu.exec(stripQuoted(title))?.[1]
  const mode = grouped ?? outside
  const resources: string[] = []
  for (const match of plain.matchAll(
    /(?<![A-Za-z0-9_-])resource:([a-z0-9._-]+)(?=[\s,;)]|$)/giu,
  )) {
    resources.push(`resource:${match[1] ?? ''}`)
  }
  return {
    ...(mode === undefined ? {} : { mode: mode.toLowerCase() as TaskLaneMode }),
    resources,
  }
}

export function taskLanes(markdown: string): TaskLaneView[] {
  const lanes: TaskLaneView[] = []
  let current:
    | {
        n: number
        title: string
        owned: string[]
        unchecked: string[]
        checked: string[]
        serial: boolean
        mode: TaskLaneMode
        resources: string[]
      }
    | undefined
  for (const line of markdown.split(/\r?\n/u)) {
    if (line.startsWith('## ')) {
      const title = line.slice(3).trim()
      const annotations = unquotedLaneMeta(title)
      const owned: string[] = []
      const resources: string[] = [...annotations.resources]
      let mode: TaskLaneMode = annotations.mode ?? 'write'
      // The ownership clause is the parenthesized group whose keyword sits
      // outside backticks and introduces the list (optional "files:" then a
      // backticked filename). Prose such as "formerly owned by X", a trailing
      // verb, and a bare "own" never move the path list.
      const outsideBackticks = (text: string, at: number): boolean => {
        const before = text.slice(0, at).split('`').length - 1
        return before % 2 === 0
      }
      let ownsAt = -1
      let ownsEnd = -1
      for (const group of title.matchAll(/\([^()]*\)/gu)) {
        const text = group[0]
        // The declaration starts the group, optionally after lane metadata
        // ("lane 1,", "`mode: write`,", a resource token); backticked metadata
        // before the keyword must not hide the list.
        // Only recognized lane metadata precedes the keyword; an arbitrary prose
        // word ("previously,") must not hide the declaration that follows it.
        const clause =
          /^\(\s*(?:(?:lane\s+\d+|mode:\s*[a-z][a-z-]*|resource:[a-z0-9._-]+|serial|write|read|`(?:mode:\s*[a-z][a-z-]*|resource:[a-z0-9._-]+|serial|read|write)`)\s*,\s*)*(?:owns|owned|owning)\b\s*:?\s*(?:files?:)?\s*`/iu.exec(
            text,
          )
        if (clause === null) continue
        const keyword = /(?:owns|owned|owning)\b/iu.exec(clause[0])
        if (keyword === null) continue
        // The keyword decides, in title coordinates: a group opened inside a
        // code span quotes the keyword, so its backticked fields stay prose.
        const keywordAt = (group.index ?? 0) + clause.index + keyword.index
        if (!outsideBackticks(title, keywordAt)) continue
        ownsAt = keywordAt
        ownsEnd = (group.index ?? 0) + text.length - 1
        break
      }
      if (ownsAt < 0) {
        // An unparenthesized declaration is searched outside the prose groups:
        // "(formerly owned by X)" must not shadow "— owns `A`, `B`". Every match
        // is examined, so a quoted `owns` field never hides the real clause.
        const bareSource = title.replace(/\([^()]*\)/gu, (group) => ' '.repeat(group.length))
        // All three verbs need a clause boundary — title start, dash, colon, or
        // semicolon. A plain space is prose ("the team owns X").
        const barePattern = /(^|[—–:;]|\s-\s)\s*(?:owns|owned|owning)\b\s*:?\s*(?:files?:)?\s*`/giu
        const bare = [...bareSource.matchAll(barePattern)].filter((match) =>
          outsideBackticks(title, match.index ?? -1),
        )[0]
        if (bare !== undefined && bare.index !== undefined) {
          const listAt = bare.index + bare[0].length - 1
          // The list ends with the title, or at the next parenthetical, spaced
          // dash, or sentence stop; a token past it is prose, not an owned path.
          const prose = title.replace(/`[^`]*`/gu, (span) => ' '.repeat(span.length))
          const stop = /[(;!?]|\.(?=\s|$)|\s-\s/u.exec(prose.slice(listAt))
          ownsAt = bare.index
          ownsEnd = stop === null ? title.length : listAt + stop.index
        }
      }
      for (const match of title.matchAll(/`([^`]+)`/gu)) {
        const at = match.index ?? 0
        const declared = ownsAt >= 0 && at > ownsAt && at < ownsEnd
        const token = headingToken(match[1] ?? '', declared)
        if (token.path !== undefined) owned.push(token.path)
        else if (token.resource !== undefined) {
          // A path-valued resource would print a machine path in the steer; it
          // is not a usable shared-resource identifier.
          if (!/^resource:\s*[A-Za-z]:[\\/]|^resource:\s*[/\\]/iu.test(token.resource)) {
            resources.push(token.resource)
          }
        } else if (token.mode !== undefined) mode = token.mode
      }
      current = {
        n: lanes.length + 1,
        title,
        owned,
        unchecked: [],
        checked: [],
        serial: /(^|[^A-Za-z0-9_])serial(?![A-Za-z0-9_])/iu.test(
          title.replace(/`([^`]*)`/gu, (_match, token: string) =>
            token.trim().toLowerCase() === 'serial' ? ' serial ' : ' ',
          ),
        ),
        mode,
        resources,
      }
      lanes.push({
        n: current.n,
        title,
        owned,
        unchecked: current.unchecked,
        checked: current.checked,
        serial: current.serial,
        mode,
        resources,
        tail: false,
      })
      continue
    }
    if (current === undefined) continue
    const task = TASK_LINE.exec(line)
    TASK_LINE.lastIndex = 0
    if (task === null) continue
    if (task[1]?.toLowerCase() === 'x') current.checked.push(task[2] ?? '')
    else current.unchecked.push(task[2] ?? '')
  }
  // Only the actual final level-2 heading can be the plan tail; a serial
  // heading in the middle stays ordinary gated work.
  const last = lanes.at(-1)
  if (last?.serial && last.resources.length > 0) {
    lanes[last.n - 1] = { ...last, tail: true }
  }
  return lanes
}

/**
 * The plan tail while an earlier unfinished lane still holds it: its exclusion
 * is positional, so a middle serial lane and a peer that drops its own resource
 * but stays unfinished both hold the tail.
 */
export function heldSerialTail(
  lanes: readonly TaskLaneView[],
  preambleUnchecked = 0,
): TaskLaneView | undefined {
  const tail = lanes.findLast((lane) => lane.tail)
  if (tail === undefined) return undefined
  const held =
    preambleUnchecked > 0 || lanes.some((lane) => lane.n < tail.n && lane.unchecked.length > 0)
  return held ? tail : undefined
}

/** Unchecked numbered tasks that appear before the first level-2 heading. */
export function unfinishedPreambleTasks(markdown: string): number {
  const first = markdown.search(/^## /mu)
  const preamble = first < 0 ? markdown : markdown.slice(0, first)
  return numberedTasks(preamble).filter((task) => !task.checked).length
}

const normalizeText = (text: string): string => text.replace(/\s+/gu, ' ').trim()

/** One `tasks.md` level-2 section with its numbered tasks and checked coverage. */
export interface TaskSection {
  readonly key: string
  readonly title: string
  readonly tasks: readonly NumberedTaskLine[]
  readonly covered: readonly NumberedTaskLine[]
  readonly unchecked: readonly NumberedTaskLine[]
}

/** The leading heading number (`1`, `2.1`) of a level-2 title, when it has one. */
function sectionNumber(title: string): string | undefined {
  return /^(\d+(?:\.\d+)*)\.?(?:\s|$)/u.exec(title)?.[1]
}

/** The stable section key: heading number, normalized title, or `untitled`. */
function sectionKeyOf(title: string): string {
  const number = sectionNumber(title)
  if (number !== undefined) return number
  const normalized = normalizeText(title)
  return normalized === '' ? 'untitled' : normalized
}

/**
 * The stable 16-hex record id a section run's evidence path names in place of a
 * task id. It is not a task id: the section record covers several tasks.
 */
export function sectionRecordId(key: string): string {
  return createHash('sha256').update(`workflows-section-v1\u0000${key}`).digest('hex').slice(0, 16)
}

/**
 * The bounded selector a panel command advertises: a distinct `id:` form, so a
 * literal heading that happens to equal another section's record id keeps its
 * own meaning for explicit starts.
 */
export function sectionSelector(key: string): string {
  return `id:${sectionRecordId(key)}`
}

function sectionOf(title: string, tasks: NumberedTaskLine[]): TaskSection {
  return {
    key: sectionKeyOf(title),
    title,
    tasks,
    covered: tasks.filter((task) => task.checked),
    unchecked: tasks.filter((task) => !task.checked),
  }
}

/** Every level-2 section with its numbered tasks, checked or not; the untitled
 * leading group carries the tasks before the first heading. */
export function taskSections(markdown: string): TaskSection[] {
  const sections: Array<{ title: string; tasks: NumberedTaskLine[] }> = []
  const untitled: NumberedTaskLine[] = []
  let current: { title: string; tasks: NumberedTaskLine[] } | undefined
  for (const line of markdown.split(/\r?\n/u)) {
    const heading = /^##[ \t]+(.+?)[ \t]*$/u.exec(line)
    if (heading !== null) {
      current = { title: normalizeText(heading[1] ?? ''), tasks: [] }
      sections.push(current)
      continue
    }
    const task = TASK_LINE.exec(line)
    TASK_LINE.lastIndex = 0
    if (task === null) continue
    const text = normalizeText(task[3] ?? '')
    const entry: NumberedTaskLine = {
      id: taskIdOf(text),
      number: task[2] ?? '',
      text,
      checked: task[1]?.toLowerCase() === 'x',
    }
    if (current === undefined) untitled.push(entry)
    else current.tasks.push(entry)
  }
  const built = sections.map((section) => sectionOf(section.title, section.tasks))
  return untitled.length === 0 ? built : [sectionOf('', untitled), ...built]
}

/** One-line description of a section's selectors, for a rejection message. */
function sectionLabel(section: TaskSection): string {
  const title = normalizeText(section.title)
  const number = sectionNumber(title)
  if (number === undefined) return title === '' ? 'untitled (untitled)' : title.slice(0, 80)
  const bare = normalizeText(title.slice(number.length).replace(/^\./u, ''))
  return `${number} ${bare.slice(0, 80)}`
}

/**
 * Resolve a section selector against the level-2 task groups: the heading
 * number (`1`), its wildcard form (`1.x`), the normalized or bare title, or
 * `untitled`. Every rejection names the available sections.
 */
/**
 * Whether a section key selects exactly one section through the resolver the
 * review start uses. A key can be unique as a string yet ambiguous to the
 * resolver: its bare title collides case-insensitively with another heading.
 */
export function sectionSelectable(markdown: string, key: string): boolean {
  const counts = new Map<string, number>()
  for (const section of taskSections(markdown)) {
    counts.set(section.key, (counts.get(section.key) ?? 0) + 1)
  }
  if ((counts.get(key) ?? 0) > 1) return false
  try {
    return resolveTaskSection(markdown, key, '').key === key
  } catch {
    return false
  }
}

export function resolveTaskSection(markdown: string, wanted: string, change: string): TaskSection {
  const sections = taskSections(markdown)
  const needle = normalizeText(wanted)
  const lower = needle.toLowerCase()
  const wildcard = /^(\d+(?:\.\d+)*)\.(?:x|\*)$/iu.exec(needle)
  // The advertised selector form is `id:<recordId>`, distinct from heading text:
  // a heading that equals another section's record id keeps its literal meaning,
  // and the `id:` form resolves by identity alone.
  const idMatch = /^id:([0-9a-f]{16})$/u.exec(wanted.trim())
  const matches =
    idMatch === null
      ? sections.filter((section) => {
          const number = sectionNumber(section.title)
          const title = normalizeText(section.title)
          const bare =
            number === undefined
              ? title
              : normalizeText(title.slice(number.length).replace(/^\./u, ''))
          return (
            (title !== '' && title.toLowerCase() === lower) ||
            (title !== '' && bare.toLowerCase() === lower) ||
            (number !== undefined && number === needle) ||
            (number !== undefined && wildcard?.[1] === number) ||
            (title === '' && lower === 'untitled')
          )
        })
      : sections.filter((section) => sectionRecordId(section.key) === idMatch[1])
  if (matches.length === 0) {
    throw new Error(
      `section "${wanted}" was not found in change "${change}"; available sections: ${
        sections.map((section) => sectionLabel(section)).join('; ') || '(none)'
      }`,
    )
  }
  if (matches.length > 1) {
    throw new Error(
      `section "${wanted}" is ambiguous in change "${change}"; it matches: ${matches
        .map((section) => sectionLabel(section))
        .join('; ')} - pass the heading number instead`,
    )
  }
  const section = matches[0] as TaskSection
  const sameKey = sections.filter((entry) => entry.key === section.key)
  if (sameKey.length > 1) {
    throw new Error(
      `section "${wanted}" resolves to key "${section.key}", shared by ${String(sameKey.length)} sections in change "${change}"; rename one heading so the key is unique. Available sections: ${sections
        .map((entry) => sectionLabel(entry))
        .join('; ')}`,
    )
  }
  if (section.tasks.length === 0) {
    throw new Error(
      `section "${wanted}" in change "${change}" has no numbered tasks; available sections: ${sections
        .map((entry) => sectionLabel(entry))
        .join('; ')}`,
    )
  }
  if (section.covered.length === 0) {
    throw new Error(
      `section "${wanted}" in change "${change}" has no checked task; tick the completed tasks, then run the section review. Unchecked tasks: ${section.tasks
        .map((task) => `${task.number} ${task.text}`)
        .join('; ')}`,
    )
  }
  return section
}

/**
 * Re-resolve one section by key and prove its submitted covered ids are still
 * checked; a changed set or checkbox needs a fresh review, never a widened one.
 */
export function sectionCoverage(
  markdown: string,
  key: string,
  taskIds: readonly string[],
):
  | { readonly section: TaskSection; readonly covered: NumberedTaskLine[] }
  | { readonly error: string } {
  const sections = taskSections(markdown)
  const sameKey = sections.filter((entry) => entry.key === key)
  if (sameKey.length !== 1) {
    return {
      error:
        sameKey.length === 0
          ? `section "${key}" is no longer present in tasks.md`
          : `section "${key}" is no longer unique in tasks.md`,
    }
  }
  const section = sameKey[0] as TaskSection
  const covered: NumberedTaskLine[] = []
  for (const id of taskIds) {
    const task = section.tasks.find((entry) => entry.id === id)
    if (task === undefined) {
      return { error: `a covered task is no longer present in section "${key}"` }
    }
    if (!task.checked) {
      return {
        error: `task "${task.number} ${task.text}" is not checked in section "${key}"`,
      }
    }
    covered.push(task)
  }
  return { section, covered }
}

/**
 * The code paths one review unit's plan headings own, used to scope its review
 * digest: a section uses its own heading, a task its enclosing heading, and a
 * whole-scope unit every heading. An unrelated file outside these paths must not
 * make a settled unit due again.
 */
export function reviewOwnedPaths(
  markdown: string,
  unit: { readonly sectionKey?: string; readonly taskId?: string } = {},
): readonly string[] {
  const lanes = taskLanes(markdown)
  const sections = taskSections(markdown)
  // The untitled leading group exists only in sections, never in lanes.
  const headingOffset = sections[0]?.title === '' ? 1 : 0
  const ownedOfSection = (index: number): readonly string[] =>
    index < headingOffset ? [] : (lanes[index - headingOffset]?.owned ?? [])
  if (unit.sectionKey !== undefined) {
    const index = sections.findIndex((section) => section.key === unit.sectionKey)
    return index === -1 ? [] : ownedOfSection(index)
  }
  if (unit.taskId !== undefined) {
    const index = sections.findIndex((section) =>
      section.covered.some((task) => task.id === unit.taskId),
    )
    return index === -1 ? [] : ownedOfSection(index)
  }
  return [...new Set(lanes.flatMap((lane) => lane.owned))]
}
