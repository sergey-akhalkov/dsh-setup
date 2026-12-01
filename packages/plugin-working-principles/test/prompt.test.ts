import type { Context } from '@deepseek-ai/cordis'
import type { PromptSection } from '@deepseek-ai/dsh-system-prompt'
import { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import { describe, expect, it } from 'vitest'
import { apply, DEFAULT_ON_PENDING_VARIABLE } from '../lib/index.js'

interface FakePrompt {
  readonly sections: PromptSection[]
  readonly variables: Map<string, (context: unknown) => string | undefined>
}

function fakeContext(
  defaultOnPending: boolean | undefined,
  assumptionPolicy?: 'operational' | 'reversible',
): {
  ctx: Context
  prompt: FakePrompt
} {
  const prompt: FakePrompt = { sections: [], variables: new Map() }
  const ctx = {
    skills: { registerProvider: () => () => undefined },
    systemPrompt: {
      section: (section: PromptSection) => {
        prompt.sections.push(section)
        return () => undefined
      },
      variable: (name: string, provider: (context: unknown) => string | undefined) => {
        prompt.variables.set(name, provider)
        return () => undefined
      },
    },
    get: (name: string) =>
      name === 'goalContinuityStatus' && defaultOnPending !== undefined
        ? {
            automation: true,
            defaultOnPending,
            ...(assumptionPolicy === undefined ? {} : { assumptionPolicy }),
          }
        : undefined,
  } as unknown as Context
  return { ctx, prompt }
}

function assemble(prompt: FakePrompt, value: string): string {
  const section = prompt.sections[0] as PromptSection
  const provider = prompt.variables.get(DEFAULT_ON_PENDING_VARIABLE)
  const rendered = {
    sections: [
      {
        name: section.name,
        text: section.text as string,
        ...(section.interpolate === undefined ? {} : { interpolate: section.interpolate }),
      },
    ],
    contexts: [],
    variables: { [DEFAULT_ON_PENDING_VARIABLE]: provider?.(undefined) ?? value },
    tools: [],
  }
  return renderPrompt(rendered as never)
}

describe('effective defaultOnPending in the working contract', () => {
  it('registers the variable instead of a literal section', () => {
    const { ctx, prompt } = fakeContext(true)
    apply(ctx)
    const section = prompt.sections[0] as PromptSection
    expect(section.text).toContain(`{{${DEFAULT_ON_PENDING_VARIABLE}}}`)
    expect(section.interpolate).not.toBe(false)
    expect(prompt.variables.has(DEFAULT_ON_PENDING_VARIABLE)).toBe(true)
  })

  it('renders the enabled policy with its assumption policy, or disabled', () => {
    const operational = fakeContext(true, 'operational')
    apply(operational.ctx)
    const operationalPrompt = assemble(operational.prompt, 'enabled').replace(/\s+/gu, ' ')
    expect(operationalPrompt).toContain('enabled (operational)')

    const reversible = fakeContext(true, 'reversible')
    apply(reversible.ctx)
    const reversiblePrompt = assemble(reversible.prompt, 'enabled').replace(/\s+/gu, ' ')
    expect(reversiblePrompt).toContain('enabled (reversible)')

    const disabled = fakeContext(false)
    apply(disabled.ctx)
    const disabledPrompt = assemble(disabled.prompt, 'disabled').replace(/\s+/gu, ' ')
    expect(disabledPrompt).toContain('assumptionPolicy`: disabled')
    expect(disabledPrompt).toContain('off `timeout: -1`')

    const absent = fakeContext(undefined)
    apply(absent.ctx)
    const absentPrompt = assemble(absent.prompt, 'disabled').replace(/\s+/gu, ' ')
    expect(absentPrompt).toContain('assumptionPolicy`: disabled')
  })

  it('keeps the policy and adoption clauses inside the assembled prompt', () => {
    const reversible = fakeContext(true, 'reversible')
    apply(reversible.ctx)
    const normalized = assemble(reversible.prompt, 'enabled (reversible)').replace(/\s+/gu, ' ')
    expect(normalized).toContain('A reversible default is marked `(Recommended)`')
    expect(normalized).toContain('says the choice is reversible')
    expect(normalized).toContain('host confirmation for that ask')
    expect(normalized).toContain('reuse the existing ask and its recorded outcome')
    expect(normalized).toContain('Never repeat a pending or assumed decision')
    expect(normalized).toContain('late answer supersedes')
    expect(normalized).toContain(
      'A direct turn, no goal, a failed write, or a multi-question ask has no confirmation',
    )
    expect(normalized).toContain('independent work continues, dependent work waits')
    expect(normalized).toContain(
      'Any question with no reversible default, including under an enabled policy, uses `timeout: -1`',
    )
    expect(normalized).toContain('`workspace` under either policy')
    expect(normalized).toContain('a `granted` fixture only under `reversible`')
    expect(normalized).toContain('restores the grant-covered resource after use')
    expect(normalized).toContain('choices never default: `timeout: -1`')
    expect(normalized).toContain(
      'a decision question never ends the turn while independent work continues',
    )
    expect(normalized).toContain('A `continue` checkpoint adopts one')
    expect(normalized).toContain('A `continue` checkpoint adopts one on an eligible root turn')
    expect(normalized).toContain(
      'A substantial turn adopts one only with the configured tool-call minimum',
    )
    expect(normalized).toContain('a worker start alone is not enough')
    expect(normalized).toContain('Stopped, done, one-line, and single-turn requests adopt nothing')
    expect(normalized).toContain('if only one operational option is viable, state it and take it')
    expect(normalized).toContain('records lanes, owners, and scopes in the written plan')
    expect(normalized).toContain('updates the plan at each checkpoint')
    // The dissent rule must survive into the always-on prompt.
    expect(normalized).toContain('reopen only for new evidence or harm')
    // A completion reply must still cite the commit and its passing check.
    expect(normalized).toContain('Name the commit and check in the reply')
    expect(normalized).toContain('lifecycle behavior, or acceptance scenario')
    expect(normalized).toContain('tests needed for the agreed result')
    expect(normalized).toContain('Do not edit in plan mode')
    expect(normalized).toContain("A grant's named, scoped action needs no new approval")
    expect(normalized).toContain("executes the reviewer's next action")
    expect(normalized).toContain('while an authorized route remains')
    expect(normalized).toContain('Verify tools, commands, and inputs first')
    expect(normalized).toContain('tracked files or output')
  })

  it('carries the verification-cost rule into the assembled prompt', () => {
    const { ctx, prompt } = fakeContext(true, 'operational')
    apply(ctx)
    const assembled = assemble(prompt, 'enabled').replace(/\s+/gu, ' ')
    expect(assembled).toContain('Check cost:')
    expect(assembled).toContain('a narrow check per commit')
    expect(assembled).toContain('one full gate at a shared-code handoff')
    expect(assembled).toContain('a plugin-only handoff keeps the narrow check')
    expect(assembled).toContain('reused for verdict-only rounds')
    expect(assembled).toContain('rerun after code or an asset changes')
    expect(assembled).toContain('launch an expected overrun in the background once')
    expect(assembled).toContain('a configured command outranks')
  })

  it('treats a timed-out foreground check as still running', () => {
    const { ctx, prompt } = fakeContext(true, 'operational')
    apply(ctx)
    const assembled = assemble(prompt, 'enabled').replace(/\s+/gu, ' ')
    // A blocking check that hits the tool timeout returns a background handle; the prompt must
    // direct observing that handle, not reporting failure or relaunching the check.
    expect(assembled).toContain('while a timed-out handle runs')
    expect(assembled).toContain('observe it and never relaunch')
    expect(assembled).toContain('its background result leaves the gate unmet')
    expect(assembled).toContain('one foreground retry with enough timeout')
    expect(assembled).toContain('report the unmet gate')
  })
})
