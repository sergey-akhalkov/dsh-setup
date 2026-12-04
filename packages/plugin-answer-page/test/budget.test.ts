import { describe, expect, it } from 'vitest'
import { apply } from '../lib/index.js'

/**
 * The trigger is paid on every model step; the documented budget is 150
 * estimated tokens, where one token is a quarter of the UTF-8 byte count.
 */

const BUDGET_TOKENS = 150
const MAX_BYTES = BUDGET_TOKENS * 4

interface SectionShape {
  name: string
  order: number
  text: string
  interpolate?: boolean
}

function registeredSection(): SectionShape {
  const sections: SectionShape[] = []
  const ctx = {
    skills: { registerProvider: () => undefined },
    systemPrompt: {
      section: (section: SectionShape) => {
        sections.push(section)
      },
    },
  }
  apply(ctx as never)
  expect(sections).toHaveLength(1)
  return sections[0] as SectionShape
}

describe('always-on answer-page trigger budget', () => {
  const section = registeredSection()
  const bytes = Buffer.byteLength(section.text, 'utf8')

  it('stays inside the documented 150 estimated-token budget', () => {
    expect(section.name).toBe('dsh-studio:answer-page')
    expect(section.order).toBe(140)
    expect(section.interpolate).toBe(false)
    expect(bytes, `the registered section is ${bytes} bytes`).toBeLessThanOrEqual(MAX_BYTES)
    expect(bytes / 4).toBeLessThanOrEqual(BUDGET_TOKENS)
  })

  it('keeps the trigger, presentation, exclusions, and suspension', () => {
    expect(section.text).toContain('before composing the reply')
    expect(section.text).toContain('state machine')
    expect(section.text).toContain('`present`')
    expect(section.text).toContain('page link')
    expect(section.text).toContain('a code-change reply that is only a diff')
    expect(section.text).toContain('a delegated report')
    expect(section.text).toContain('stop answer pages')
    expect(section.text).not.toContain('every answer')
  })
})
