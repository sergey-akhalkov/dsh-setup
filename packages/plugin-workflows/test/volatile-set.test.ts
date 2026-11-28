import { describe, expect, it } from 'vitest'
import { Config as goalContinuity } from '../../plugin-goal-continuity/src/host/index.ts'
import { Config as worktrees } from '../../plugin-worktrees/src/host/config.ts'
import { Config as workflows } from '../src/host/index.ts'

/**
 * The live field sets are one operator contract: the settings page renders
 * exactly these fields, and the design table names exactly this set. A rename
 * or an accidental conversion fails this test instead of silently widening or
 * narrowing the page.
 */

/** Whether each nearest volatile node addresses one design-table field. */
function volatilePaths(envelope: { uid: number; refs: Record<string, unknown> }): string[] {
  const paths: string[] = []
  const walk = (ref: unknown, path: string[]): void => {
    const node = envelope.refs[String(ref)] as
      | { meta?: { volatile?: boolean }; dict?: Record<string, unknown> }
      | undefined
    if (node === undefined) return
    if (node.meta?.volatile === true) {
      paths.push(path.join('.'))
      return
    }
    for (const [key, child] of Object.entries(node.dict ?? {})) walk(child, [...path, key])
  }
  walk(envelope.uid, [])
  return paths.sort()
}

function paths(schema: { toJSON(): unknown }): string[] {
  return volatilePaths(schema.toJSON() as { uid: number; refs: Record<string, unknown> })
}

/** The design table, verbatim; every row here is a deliberate live decision. */
const DESIGN = {
  'dsh-setup-worktrees': ['autoRemove', 'minIdleMinutes', 'staleDays'],
  'dsh-setup-goal-continuity': [
    'checkpoint.laneStaleCheckpoints',
    'checkpoint.maxBlocks',
    'checkpoint.maxMessageChars',
    'defaultOnPending',
  ],
  'dsh-setup-workflows': [
    'reviewQueue.baseDelayMs',
    'reviewQueue.maxAttempts',
    'reviewQueue.maxDelayMs',
    'timeouts.review',
  ],
} as const

describe('projected volatile field sets', () => {
  it('equal the design table exactly', () => {
    expect({
      'dsh-setup-worktrees': paths(worktrees),
      'dsh-setup-goal-continuity': paths(goalContinuity),
      'dsh-setup-workflows': paths(workflows),
    }).toEqual(DESIGN)
  })
})
