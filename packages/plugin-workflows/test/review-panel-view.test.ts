import { describe, expect, it } from 'vitest'
import {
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
import type { ReviewEntry } from '../src/client/review-store.ts'

/**
 * The review panel's pure read model: the trigger wording and spinner, the
 * newest-first order, the two-line row and verdict/prompt wording, dismissal
 * identity, persistence bounds, and keyboard index maths.
 */

const COPY: Record<string, string> = {
  'panel.review': 'review',
  'panel.reviews': 'reviews',
  'panel.status.running': 'running',
  'panel.status.waiting': 'waiting',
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

describe('review panel trigger', () => {
  it('says one review, four reviews, and keeps the spinner only while live', () => {
    expect(reviewTriggerText(1, t)).toBe('1 review')
    expect(reviewTriggerText(4, t)).toBe('4 reviews')
    const open = reviewTriggerView(
      [live(), live({ runId: 'run-2', state: 'waiting' })],
      new Set(),
      t,
    )
    expect(open.text).toBe('2 reviews')
    expect(open.spinner).toBe(true)
    expect(open.running).toBe(1)
    expect(open.waiting).toBe(1)
    expect(open.label).toBe('2 reviews; 1 running; 1 waiting')
    const finished = reviewTriggerView([settled()], new Set(), t)
    expect(finished.text).toBe('1 review')
    expect(finished.spinner).toBe(false)
    // Waiting is visible but not running: the chip owns its dashed state, the
    // trigger shows the static glyph.
    const waitingOnly = reviewTriggerView(
      [live({ state: 'waiting', prompt: undefined }) as ReviewEntry],
      new Set(),
      t,
    )
    expect(waitingOnly.spinner).toBe(false)
    expect(waitingOnly.waiting).toBe(1)
    expect(reviewTriggerView([], new Set(), t).text).toBe('0 reviews')
  })
})

describe('review panel rows', () => {
  it('orders newest-first by start time', () => {
    const oldest = settled()
    const newer = live()
    const newest = live({ runId: 'run-newest', since: '2026-11-29T21:00:00.000Z' })
    expect(orderReviews([oldest, newer, newest]).map((entry) => entry.runId)).toEqual([
      'run-newest',
      'run-live',
      'run-settled',
    ])
  })

  it('renders the title, the reviewed change, the status chip, and the verdict detail', () => {
    const running = reviewRowView(live(), t)
    expect(running).toMatchObject({
      title: 'Task review',
      secondary: 'add-reviews-panel · 1. Panel',
      status: 'running',
      statusLabel: 'running',
      spinner: true,
      prompt: 'Review the checked task.',
    })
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
