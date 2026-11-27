import { describe, expect, it } from 'vitest'
import { parallelPlan } from '../src/host/parity.ts'
import fixture from './fixtures/lane-conformance.json' with { type: 'json' }

/**
 * The shared valid-lane fixture. This suite asks the workflows checkpoint
 * predicate; the goal-continuity suite asks `computesParallel` about the same
 * document, so a drift in either predicate fails at least one suite in the
 * combined run. The fixture holds only valid checkpoint lanes: malformed input
 * rejection belongs to the checkpoint tool suite and the plan-level fail-open
 * belongs to the `tasks.md` gate suite.
 */

interface FixtureLane {
  readonly id: string
  readonly owner: string
  readonly scope: readonly string[]
  readonly state: string
  readonly blockedBy?: readonly string[]
  readonly mode?: 'read' | 'write'
}

interface FixtureCase {
  readonly name: string
  readonly lanes: readonly FixtureLane[]
  readonly parallel: boolean
}

const cases = (fixture as { readonly cases: readonly FixtureCase[] }).cases
const workspace = (fixture as { readonly workspace: string }).workspace

describe('the shared lane conformance fixture', () => {
  it('holds only valid checkpoint lanes and never a malformed or plan-level case', () => {
    expect(cases.length).toBeGreaterThan(0)
    for (const entry of cases) {
      expect(entry.lanes.length).toBeGreaterThan(0)
      for (const lane of entry.lanes) {
        expect(lane.id).not.toBe('')
        expect(lane.owner).not.toBe('')
        expect(lane.scope.length).toBeGreaterThan(0)
        expect(['running', 'blocked', 'done']).toContain(lane.state)
        if (lane.mode !== undefined) expect(['read', 'write']).toContain(lane.mode)
      }
    }
  })

  it('agrees with the workflows checkpoint predicate on every case', () => {
    const verdicts = cases.map((entry) => ({
      name: entry.name,
      expected: entry.parallel,
      actual: parallelPlan({ outcome: 'continue', lanes: entry.lanes }, workspace),
    }))
    expect(verdicts.filter((entry) => entry.actual !== entry.expected)).toEqual([])
  })
})
