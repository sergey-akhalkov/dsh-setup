import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { rootDir } from '../lib/workspace.ts'
import { assertGoalContinuityDefaults, rowBlock } from '../validate-composition.ts'

/**
 * The composition validator asserts the shipped goal-continuity defaults on a
 * packed profile; this checks the source defaults independently of `pnpm pack`.
 */

const defaults = readFileSync(join(rootDir, 'packages', 'setup', 'defaults.yml'), 'utf8')
const row = rowBlock(defaults, 'dsh-studio-goal-continuity')

describe('setup goal-continuity defaults', () => {
  it('ships the reversible policy and the bounded recovery default', () => {
    expect(row).not.toBe('')
    expect(() => assertGoalContinuityDefaults(row, 'defaults.yml')).not.toThrow()
  })

  it('rejects a policy other than reversible', () => {
    const wrong = row.replace('assumptionPolicy: reversible', 'assumptionPolicy: operational')
    expect(wrong).not.toBe(row)
    expect(() => assertGoalContinuityDefaults(wrong, 'defaults.yml')).toThrow(/assumptionPolicy/u)
  })

  it('rejects the 0 immediate-block override as the shipped default', () => {
    const override = row.replace('maxContinuityStops: 3', 'maxContinuityStops: 0')
    expect(override).not.toBe(row)
    expect(() => assertGoalContinuityDefaults(override, 'defaults.yml')).toThrow(
      /maxContinuityStops/u,
    )
  })

  it('rejects a maxContinuityStops outside the recovery block', () => {
    const misplaced = row.replace(/^ {6}maxContinuityStops: 3$/mu, '    maxContinuityStops: 0')
    expect(misplaced).not.toBe(row)
    expect(() => assertGoalContinuityDefaults(misplaced, 'defaults.yml')).toThrow(
      /maxContinuityStops/u,
    )
  })
})
