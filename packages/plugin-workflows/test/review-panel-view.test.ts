import { afterEach, describe, expect, it } from 'vitest'
import {
  mergeDismissed,
  migrateDismissed,
  publishDismissed,
  REVIEW_DISMISSED_STORAGE_KEY,
  REVIEW_DISMISSED_STORAGE_PREFIX,
  readDismissed,
  subscribeDismissed,
} from '../src/client/review-dismissed.ts'
import {
  MAX_DISMISSED,
  orderReviews,
  parseDismissed,
  reviewFocusIndex,
  reviewRowView,
  reviewSignature,
  reviewTabIndex,
  reviewTriggerText,
  reviewTriggerView,
  serializeDismissed,
  visibleReviews,
} from '../src/client/review-panel-view.ts'
import type { DueReviewEntry, ReviewEntry } from '../src/client/review-store.ts'

/**
 * The review panel's pure read model: the trigger wording and spinner, the
 * newest-first order, the two-line row and verdict/prompt wording, dismissal
 * identity, persistence bounds, and keyboard index maths.
 */

const COPY: Record<string, string> = {
  'panel.review': 'review',
  'panel.reviews': 'reviews',
  'panel.status.running': 'running',
  'panel.status.starting': 'starting',
  'panel.status.waiting': 'waiting',
  'panel.status.settled': 'finished',
  'panel.status.due': 'due, not started',
  'panel.finding': 'finding',
  'panel.findings': 'findings',
  'panel.verdict.pass': 'No findings',
  'panel.verdict.error': 'The review failed',
  'panel.prompt': 'Input prompt',
  'panel.promptPending': 'The input prompt appears when this review starts.',
  'panel.copy': 'Copy',
  'panel.copied': 'Copied',
  'panel.dismiss': 'Dismiss review',
  'panel.clear': 'Clear finished',
  'panel.empty': 'No reviews yet',
  'panel.aria': 'Reviews',
  'panel.listAria': 'Reviews, newest first',
}

const t = (key: string): string => COPY[key] ?? key

const ROOT = globalThis as { window?: unknown }

afterEach(() => {
  delete ROOT.window
})

function live(overrides: Partial<ReviewEntry> = {}): ReviewEntry {
  return {
    session: 'session-1',
    runId: 'run-live',
    change: 'add-reviews-panel',
    definition: 'task-review',
    unit: 'tasks',
    label: '1. Panel',
    title: 'Task review',
    state: 'live',
    attempt: 1,
    since: '2026-11-29T20:00:00.000Z',
    prompt: 'Review the checked task.',
    ...overrides,
  } as ReviewEntry
}

function settled(overrides: Partial<ReviewEntry> = {}): ReviewEntry {
  return {
    session: 'session-1',
    runId: 'run-settled',
    change: 'add-reviews-panel',
    definition: 'spec-review',
    unit: 'spec',
    title: 'Whole-spec review',
    state: 'settled',
    attempt: 1,
    since: '2026-11-29T19:00:00.000Z',
    verdict: 'FINDINGS',
    findings: 3,
    classes: [{ class: 'state-persistence', count: 2 }],
    settledAt: '2026-11-29T19:01:00.000Z',
    ...overrides,
  } as ReviewEntry
}

function due(overrides: Partial<Record<string, unknown>> = {}): ReviewEntry {
  return {
    state: 'due',
    session: 'session-1',
    change: 'add-reviews-panel',
    definition: 'integration-review',
    unit: 'integration',
    title: 'Integration review',
    command:
      'workflows(action: "start", definitionId: "integration-review", change: "add-reviews-panel")',
    ...overrides,
  } as ReviewEntry
}

describe('review panel trigger', () => {
  it('counts live work first, keeps retained settlements, and hides at zero', () => {
    expect(reviewTriggerText(1, t)).toBe('1 review')
    expect(reviewTriggerText(4, t)).toBe('4 reviews')
    const open = reviewTriggerView(
      [live(), live({ runId: 'run-2', state: 'waiting' })],
      new Set(),
      t,
    )
    expect(open.text).toBe('2 reviews')
    expect(open.count).toBe(2)
    expect(open.retained).toBe(0)
    expect(open.spinner).toBe(true)
    expect(open.running).toBe(1)
    expect(open.waiting).toBe(1)
    expect(open.label).toBe('2 reviews; 1 running; 1 waiting')
    // A retained settlement keeps the seat after the review ends.
    const finished = reviewTriggerView([settled()], new Set(), t)
    expect(finished.text).toBe('1 review')
    expect(finished.count).toBe(1)
    expect(finished.retained).toBe(1)
    expect(finished.spinner).toBe(false)
    // Live work owns the count while it exists; settlements never inflate it.
    const mixed = reviewTriggerView([live(), settled()], new Set(), t)
    expect(mixed.text).toBe('1 review')
    expect(mixed.count).toBe(1)
    expect(mixed.retained).toBe(1)
    // Waiting is visible but not running: the chip owns its dashed state, the
    // trigger shows the static glyph.
    const waitingOnly = reviewTriggerView(
      [live({ state: 'waiting', prompt: undefined }) as ReviewEntry],
      new Set(),
      t,
    )
    expect(waitingOnly.spinner).toBe(false)
    expect(waitingOnly.waiting).toBe(1)
    // Nothing visible means no seat at all, so there is no `0 reviews` form.
    const empty = reviewTriggerView([], new Set(), t)
    expect(empty.count).toBe(0)
    expect(empty.retained).toBe(0)
  })
})

describe('review panel rows', () => {
  it('orders newest-first by start time', () => {
    const oldest = settled()
    const newer = live()
    const newest = live({ runId: 'run-newest', since: '2026-11-29T21:00:00.000Z' })
    expect(
      orderReviews([oldest, newer, newest]).map((entry) => ('runId' in entry ? entry.runId : '')),
    ).toEqual(['run-newest', 'run-live', 'run-settled'])
  })

  it('names the unit under review, then the change and review type, plus the detail', () => {
    const running = reviewRowView(live(), t)
    expect(running).toMatchObject({
      title: '1. Panel',
      secondary: 'add-reviews-panel · Task review',
      status: 'running',
      statusLabel: 'running',
      spinner: true,
      prompt: 'Review the checked task.',
    })
    // No unit label: the review type owns the first line, the change still leads
    // the second line with its display name, or the definition id when unnamed.
    const unlabeled = reviewRowView(live({ label: undefined }) as ReviewEntry, t)
    expect(unlabeled.title).toBe('Task review')
    expect(unlabeled.secondary).toBe('add-reviews-panel · Task review')
    const unnamed = reviewRowView(live({ label: undefined, title: undefined }) as ReviewEntry, t)
    expect(unnamed.title).toBe('task-review')
    expect(unnamed.secondary).toBe('add-reviews-panel · task-review')
    const settledRow = reviewRowView(settled() as ReviewEntry, t)
    expect(settledRow.title).toBe('Whole-spec review')
    expect(settledRow.secondary).toBe('add-reviews-panel · Whole-spec review')

    const waiting = reviewRowView(live({ state: 'waiting', prompt: undefined }) as ReviewEntry, t)
    expect(waiting).toMatchObject({ status: 'waiting', spinner: false })
    expect(waiting.prompt).toBeUndefined()

    expect(
      reviewRowView(settled({ verdict: 'PASS', findings: 0, classes: [] }) as ReviewEntry, t),
    ).toMatchObject({
      status: 'PASS',
      statusLabel: 'PASS',
      summary: 'No findings',
      spinner: false,
    })
    const findings = reviewRowView(settled() as ReviewEntry, t)
    expect(findings).toMatchObject({
      status: 'FINDINGS',
      summary: '3 findings',
      classes: 'state-persistence 2',
    })
    expect(
      reviewRowView(settled({ verdict: 'ERROR', findings: 0 }) as ReviewEntry, t).summary,
    ).toBe('The review failed')
  })
})

describe('review panel due units', () => {
  it('renders a due unit as due, not started with its explicit start command', () => {
    const row = reviewRowView(due(), t)
    expect(row).toMatchObject({
      title: 'Integration review',
      secondary: 'add-reviews-panel · Integration review',
      status: 'due',
      statusLabel: 'due, not started',
      spinner: false,
      command:
        'workflows(action: "start", definitionId: "integration-review", change: "add-reviews-panel")',
    })
    // A due unit has no verdict summary and no running prompt.
    expect(row.summary).toBeUndefined()
    expect(row.prompt).toBeUndefined()
    // The unit label, when the host names one, is the row's first line.
    expect(reviewRowView(due({ label: '2. Integration' }), t).title).toBe('2. Integration')
  })

  it('counts a due unit as open work without a spinner and orders it after started rows', () => {
    const view = reviewTriggerView([due()], new Set(), t)
    expect(view.count).toBe(1)
    expect(view.text).toBe('1 review')
    expect(view.running).toBe(0)
    expect(view.waiting).toBe(0)
    expect(view.retained).toBe(0)
    // Due work is an obligation, not activity: the seat does not spin.
    expect(view.spinner).toBe(false)
    expect(view.label).toContain('1 due, not started')
    // Due units are open work: they outrank the settled tail in the count.
    const mixed = reviewTriggerView([due(), due({ runId: 'run-due-2' }), settled()], new Set(), t)
    expect(mixed.text).toBe('2 reviews')
    expect(mixed.spinner).toBe(false)
    expect(mixed.label).toContain('2 due, not started')
    expect(mixed.label).toContain('1 finished')
    expect(orderReviews([due(), live()]).map((entry) => entry.state)).toEqual(['live', 'due'])
  })

  it('separates starting from running in the label and spins for either', () => {
    const startingOnly = reviewTriggerView([live({ state: 'starting' })], new Set(), t)
    expect(startingOnly.spinner).toBe(true)
    expect(startingOnly.running).toBe(0)
    expect(startingOnly.label).toContain('1 starting')
    const mixed = reviewTriggerView(
      [live({ state: 'starting' }), live({ runId: 'run-live-2' })],
      new Set(),
      t,
    )
    expect(mixed.spinner).toBe(true)
    expect(mixed.label).toContain('1 starting')
    expect(mixed.label).toContain('1 running')
  })

  it('keys a live dismissal by run id and status, not the attempt', () => {
    const first = reviewSignature(live({ runId: 'run-live', state: 'live', attempt: 1 }))
    const retry = reviewSignature(live({ runId: 'run-live', state: 'live', attempt: 2 }))
    expect(retry).toBe(first)
    const settledRow = reviewSignature(settled({ runId: 'run-live', verdict: 'PASS' }))
    expect(settledRow).not.toBe(first)
  })

  it('keeps a due row dismissal bound to its obligation identity', () => {
    const entry = due()
    expect(reviewSignature(entry)).toBe('due|add-reviews-panel|integration-review|integration||||')
    const obligation = entry as DueReviewEntry
    // The observing session never changes the signature another observer sees.
    expect(reviewSignature({ ...obligation, session: 'session-2' })).toBe(
      reviewSignature(obligation),
    )
    // A re-created obligation (fresh observation) is a new signature; a row
    // re-observed with the same continuous id keeps it.
    expect(reviewSignature({ ...obligation, since: '2026-11-30T11:00:00.000Z' })).not.toBe(
      reviewSignature(obligation),
    )
    const observed: DueReviewEntry = { ...obligation, since: '2026-11-30T10:00:00.000Z' }
    expect(reviewSignature({ ...observed })).toBe(reviewSignature(observed))
    // Expanded coverage or a moved digest is a new obligation.
    expect(reviewSignature({ ...obligation, covered: ['a'] })).not.toBe(reviewSignature(obligation))
    expect(reviewSignature({ ...obligation, digest: 'd'.repeat(64) })).not.toBe(
      reviewSignature(obligation),
    )
    expect(visibleReviews([entry], new Set([reviewSignature(entry)]))).toEqual([])
    // A different due unit of the same change stays visible.
    const other = due({ definition: 'spec-review', unit: 'spec' })
    expect(visibleReviews([entry, other], new Set([reviewSignature(entry)]))).toEqual([other])
    // A started row is a different status; the due dismissal never hides it.
    expect(reviewSignature(live())).not.toBe(reviewSignature(entry))
  })
})

describe('review dismissal', () => {
  it('binds the hidden state to the status, so a settled successor reappears', () => {
    const running = live()
    const settledLater = settled({ runId: 'run-live' })
    expect(reviewSignature(running)).not.toBe(reviewSignature(settledLater))
    const dismissed = new Set([reviewSignature(running)])
    expect(visibleReviews([running, settledLater], dismissed)).toEqual([settledLater])
    expect(
      visibleReviews([settledLater, settledLater], new Set([reviewSignature(settledLater)])),
    ).toEqual([])
  })

  it('migrates an unambiguous legacy settled dismissal only', () => {
    const single = settled({ runId: 'run-abc-01234567', unit: 'spec', verdict: 'PASS' })
    expect(visibleReviews([single], new Set(['run-abc-01234567|settled|PASS']))).toEqual([])
    const integration = settled({ runId: 'run-abc-01234567', unit: 'integration', verdict: 'PASS' })
    expect(
      visibleReviews([single, integration], new Set(['run-abc-01234567|settled|PASS'])),
    ).toEqual([single, integration])
  })

  it('keeps one settled signature across the in-memory and durable settlement', () => {
    const inMemory = settled({ settledAt: '2026-11-29T19:01:00.000Z' })
    const fromRecord = settled({ settledAt: '2026-11-29T20:30:00.000Z' })
    expect(reviewSignature(inMemory)).toBe(reviewSignature(fromRecord))
    expect(reviewSignature(settled({ runId: 'run-x', verdict: 'PASS' }))).not.toBe(
      reviewSignature(settled({ runId: 'run-x', verdict: 'FINDINGS' })),
    )
  })

  it('round-trips the bounded persisted list and rejects malformed values', () => {
    expect(parseDismissed(null)).toEqual([])
    expect(parseDismissed('not json')).toEqual([])
    expect(parseDismissed('{"a":1}')).toEqual([])
    expect(parseDismissed('["a",1,"",["b"]]')).toEqual(['a'])
    expect(serializeDismissed(new Set(['a', 'b']))).toBe('["a","b"]')
  })
})

describe('review panel keyboard', () => {
  it('moves down and up with wrap, plus Home and End', () => {
    expect(reviewFocusIndex('ArrowDown', 0, 2)).toBe(1)
    expect(reviewFocusIndex('ArrowDown', 1, 2)).toBe(0)
    expect(reviewFocusIndex('ArrowUp', 0, 2)).toBe(1)
    expect(reviewFocusIndex('ArrowUp', 1, 2)).toBe(0)
    expect(reviewFocusIndex('Home', 1, 3)).toBe(0)
    expect(reviewFocusIndex('End', 1, 3)).toBe(2)
    expect(reviewFocusIndex('Tab', 1, 3)).toBeUndefined()
  })

  it('wraps Tab at either end of the open panel', () => {
    expect(reviewTabIndex(false, -1, 2)).toBe(0)
    expect(reviewTabIndex(false, 1, 2)).toBe(0)
    expect(reviewTabIndex(true, 0, 2)).toBe(1)
    expect(reviewTabIndex(true, 1, 2)).toBeUndefined()
  })
})

describe('review dismissal sync', () => {
  it('merges the latest persisted signatures with the mounted set and caps the result', () => {
    const current = new Set(['run-b|live|1'])
    const merged = mergeDismissed(current, ['run-a|settled|PASS|t'])
    expect([...merged].sort()).toEqual(['run-a|settled|PASS|t', 'run-b|live|1'])
    const many = Array.from({ length: MAX_DISMISSED + 10 }, (_, index) => `run-${String(index)}`)
    const capped = mergeDismissed(new Set(['only-current']), many)
    expect(capped.size).toBe(MAX_DISMISSED)
    expect(capped.has('only-current')).toBe(true)
  })

  it('notifies two mounted controls and stops after unsubscribe', () => {
    const first: string[][] = []
    const second: string[][] = []
    const offFirst = subscribeDismissed((next) => first.push([...next]))
    const offSecond = subscribeDismissed((next) => second.push([...next]))
    publishDismissed(new Set(['run-a|live']))
    expect(first.at(-1)).toContain('run-a|live')
    expect(second.at(-1)).toContain('run-a|live')
    const before = first.length
    offFirst()
    publishDismissed(new Set(['run-b|settled|PASS|t']))
    expect(first).toHaveLength(before)
    expect(second.at(-1)).toContain('run-b|settled|PASS|t')
    offSecond()
  })

  it('keeps two tabs’ independent dismissals through a stale read', () => {
    const values = new Map<string, string>()
    let legacy = '[]'
    let legacyReads = 0
    const store = {
      get length() {
        return values.size
      },
      key: (index: number) => [...values.keys()][index] ?? null,
      getItem(key: string) {
        if (key === REVIEW_DISMISSED_STORAGE_KEY) {
          legacyReads += 1
          // The second tab read the whole list before either write landed.
          return legacyReads === 2 ? '[]' : legacy
        }
        return values.get(key) ?? null
      },
      setItem(key: string, value: string) {
        values.set(key, value)
        if (key === REVIEW_DISMISSED_STORAGE_KEY) legacy = value
      },
      removeItem: (key: string) => {
        values.delete(key)
      },
      clear: () => {
        values.clear()
      },
    }
    ROOT.window = { localStorage: store }
    publishDismissed(new Set(['run-a|live']))
    publishDismissed(new Set(['run-b|live']))
    expect(new Set(readDismissed())).toEqual(new Set(['run-a|live', 'run-b|live']))
  })

  it('migrates a legacy settled dismissal to its unit key', () => {
    const values = new Map<string, string>()
    ROOT.window = {
      localStorage: {
        get length() {
          return values.size
        },
        key: (index: number) => [...values.keys()][index] ?? null,
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => {
          values.set(key, value)
        },
        removeItem: (key: string) => {
          values.delete(key)
        },
        clear: () => {
          values.clear()
        },
      },
    }
    publishDismissed(new Set(['run-abc-01234567|settled|PASS', 'run-other|settled|FINDINGS']))
    migrateDismissed('run-abc-01234567|settled|PASS', 'run-abc-01234567|spec|settled|PASS')
    const read = new Set(readDismissed())
    expect(read.has('run-abc-01234567|spec|settled|PASS')).toBe(true)
    expect(read.has('run-abc-01234567|settled|PASS')).toBe(false)
    expect(read.has('run-other|settled|FINDINGS')).toBe(true)
  })

  it('upgrades a legacy attempt-bearing live dismissal on read', () => {
    const values = new Map<string, string>()
    values.set(`${REVIEW_DISMISSED_STORAGE_PREFIX}run-42|live|1`, '1')
    let legacy: string | null = JSON.stringify(['run-7|waiting|2'])
    ROOT.window = {
      localStorage: {
        get length() {
          return values.size
        },
        key: (index: number) => [...values.keys()][index] ?? null,
        getItem: (key: string) =>
          key === REVIEW_DISMISSED_STORAGE_KEY ? legacy : (values.get(key) ?? null),
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
        clear: () => {
          values.clear()
          legacy = null
        },
      },
    }
    expect(new Set(readDismissed())).toEqual(new Set(['run-42|live', 'run-7|waiting']))
  })

  it('counts a normalized legacy key once at the 200-entry cap', () => {
    const values = new Map<string, string>()
    for (let index = 0; index < 198; index += 1) {
      values.set(
        `${REVIEW_DISMISSED_STORAGE_PREFIX}run-${String(index)}|settled|PASS`,
        String(index + 1),
      )
    }
    values.set(`${REVIEW_DISMISSED_STORAGE_PREFIX}run-live|live|1`, '1000')
    ROOT.window = {
      localStorage: {
        get length() {
          return values.size
        },
        key: (index: number) => [...values.keys()][index] ?? null,
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
        clear: () => values.clear(),
      },
    }
    publishDismissed(new Set(['run-new|settled|FINDINGS']))
    const read = readDismissed()
    expect(read).toHaveLength(200)
    expect(read).toContain('run-live|live')
    // The oldest settled review is not evicted by a duplicate physical key.
    expect(read).toContain('run-0|settled|PASS')
  })

  it('keeps the mounted and reloaded dismissal sets equal at the cap', () => {
    const values = new Map<string, string>()
    for (let index = 0; index < 198; index += 1) {
      values.set(
        `${REVIEW_DISMISSED_STORAGE_PREFIX}run-${String(index)}|settled|PASS`,
        String(index + 1),
      )
    }
    // Two physical forms of one upgraded live dismissal: the newest wins.
    values.set(`${REVIEW_DISMISSED_STORAGE_PREFIX}run-live|live|1`, '5')
    values.set(`${REVIEW_DISMISSED_STORAGE_PREFIX}run-live|live`, '50')
    ROOT.window = {
      localStorage: {
        get length() {
          return values.size
        },
        key: (index: number) => [...values.keys()][index] ?? null,
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
        clear: () => values.clear(),
      },
    }
    const published: string[][] = []
    const off = subscribeDismissed((next) => published.push([...next]))
    publishDismissed(new Set(['run-x|settled|FINDINGS', 'run-y|settled|FINDINGS']))
    off()
    const mounted = new Set(published.at(-1))
    expect(mounted).toEqual(new Set(readDismissed()))
    expect(mounted.has('run-live|live')).toBe(true)
    expect(mounted.size).toBe(200)
  })

  it('caps interleaved dismissal writes at 200 physical keys', () => {
    const values = new Map<string, string>()
    for (let index = 0; index < MAX_DISMISSED - 1; index += 1) {
      values.set(
        `${REVIEW_DISMISSED_STORAGE_PREFIX}run-${String(index)}|spec|settled|PASS`,
        String(index + 1),
      )
    }
    const secondTab = `${REVIEW_DISMISSED_STORAGE_PREFIX}run-second-tab|spec|settled|FINDINGS`
    let revealed = false
    ROOT.window = {
      localStorage: {
        get length() {
          return values.size
        },
        key: (index: number) => [...values.keys()][index] ?? null,
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => {
          values.set(key, value)
          // The other tab's key lands after this tab's snapshot, so only the
          // post-write re-read inside writeDismissed can count it.
          if (!revealed) {
            revealed = true
            values.set(secondTab, '9999999999999')
          }
        },
        removeItem: (key: string) => values.delete(key),
        clear: () => values.clear(),
      },
    }
    expect(values.size).toBe(MAX_DISMISSED - 1)
    publishDismissed(new Set(['run-first-tab|spec|settled|PASS']))
    expect(values.size).toBe(MAX_DISMISSED)
    const read = readDismissed()
    expect(read).toContain('run-first-tab|spec|settled|PASS')
    expect(read).toContain('run-second-tab|spec|settled|FINDINGS')
  })

  it('keeps an evicted key evicted when a second tab writes after the ranking', () => {
    const values = new Map<string, string>()
    for (let index = 0; index < MAX_DISMISSED; index += 1) {
      values.set(
        `${REVIEW_DISMISSED_STORAGE_PREFIX}run-${String(index)}|spec|settled|PASS`,
        String(index + 1),
      )
    }
    let interleaved = false
    ROOT.window = {
      localStorage: {
        get length() {
          return values.size
        },
        key: (index: number) => [...values.keys()][index] ?? null,
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => {
          // This tab's first eviction runs after its ranking: let the second tab
          // publish and evict the next-oldest key, then resume.
          if (!interleaved) {
            interleaved = true
            publishDismissed(new Set(['run-second-tab|spec|settled|FINDINGS']))
          }
          values.delete(key)
        },
        clear: () => values.clear(),
      },
    }
    publishDismissed(new Set(['run-first-tab|spec|settled|PASS']))
    expect(values.size).toBe(MAX_DISMISSED)
    expect(values.has(`${REVIEW_DISMISSED_STORAGE_PREFIX}run-1|spec|settled|PASS`)).toBe(false)
    expect(readDismissed()).toContain('run-first-tab|spec|settled|PASS')
    expect(readDismissed()).toContain('run-second-tab|spec|settled|FINDINGS')
  })

  it('keeps the newest physical key for a duplicated signature', () => {
    const values = new Map<string, string>()
    values.set(`${REVIEW_DISMISSED_STORAGE_PREFIX}run-live|live|1`, '5')
    values.set(`${REVIEW_DISMISSED_STORAGE_PREFIX}run-live|live`, '50')
    ROOT.window = {
      localStorage: {
        get length() {
          return values.size
        },
        key: (index: number) => [...values.keys()][index] ?? null,
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
        clear: () => values.clear(),
      },
    }
    publishDismissed(new Set(['run-other|settled|PASS']))
    expect(values.has(`${REVIEW_DISMISSED_STORAGE_PREFIX}run-live|live`)).toBe(true)
    expect(values.has(`${REVIEW_DISMISSED_STORAGE_PREFIX}run-live|live|1`)).toBe(false)
  })
})
