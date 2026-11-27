import { afterEach, describe, expect, it } from 'vitest'
import fixture from '../../plugin-workflows/test/fixtures/lane-conformance.json' with {
  type: 'json',
}
import { computesParallel } from '../lib/index.js'
import { CheckpointHarness } from './checkpoint-harness.js'

/**
 * The shared valid-lane fixture. This suite asks the goal-continuity checkpoint
 * predicate; the workflows suite asks `parallelPlan` about the same document, so
 * a drift in either predicate fails at least one suite in the combined run. The
 * fixture holds valid checkpoint lanes only: malformed checkpoint rejection
 * stays in the tool suite, and the plan-level fail-open stays in the
 * `tasks.md` gate suite.
 */

interface FixtureLane {
  readonly id: string
  readonly owner: string
  readonly scope: readonly string[]
  readonly state: 'running' | 'blocked' | 'done'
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

let cleanup: (() => Promise<void>) | undefined

afterEach(async () => {
  await cleanup?.()
  cleanup = undefined
})

describe('the shared lane conformance fixture', () => {
  it('agrees with the goal-continuity checkpoint predicate on every case', () => {
    const verdicts = cases.map((entry) => ({
      name: entry.name,
      expected: entry.parallel,
      actual: computesParallel(
        entry.lanes.map((lane) => ({
          id: lane.id,
          owner: lane.owner,
          scope: lane.scope,
          state: lane.state,
          blockedBy: lane.blockedBy ?? [],
          mode: lane.mode ?? 'write',
        })),
        workspace,
      ),
    }))
    expect(verdicts.filter((entry) => entry.actual !== entry.expected)).toEqual([])
  })

  it('requires a non-empty lane scope before a checkpoint can pass', async () => {
    const created = await CheckpointHarness.create({ availableTools: ['subagent'] })
    cleanup = created.cleanup
    const harness = created.harness
    harness.turnStart()
    await expect(
      harness.checkpoint({
        outcome: 'continue',
        lanes: [{ id: 'empty', owner: 'lane-a', scope: [], state: 'running' }],
        bottleneck: { id: 'b', owner: 'lead', action: 'user_decision' },
        next: 'continue',
      }),
    ).rejects.toThrow(/scope must list at least one owned path or resource/u)
  })
})
