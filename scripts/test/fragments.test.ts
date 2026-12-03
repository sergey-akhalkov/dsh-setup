import { describe, expect, it } from 'vitest'
import { FragmentError, parseCompositionFragment } from '../lib/fragments.ts'

const PACKAGE = '@dsh-studio/plugin-example'

describe('parseCompositionFragment', () => {
  it('derives the row module name from the owning package', () => {
    const fragment = parseCompositionFragment('rows:\n  - id: dsh-studio-example\n', PACKAGE)
    expect(fragment.rows).toEqual([{ id: 'dsh-studio-example', name: PACKAGE }])
  })

  it('keeps an optional row config', () => {
    const fragment = parseCompositionFragment(
      'rows:\n  - id: dsh-studio-example\n    config:\n      format: short\n',
      PACKAGE,
    )
    expect(fragment.rows[0]?.config).toEqual({ format: 'short' })
  })

  it('keeps a disabled row flag', () => {
    const fragment = parseCompositionFragment(
      'rows:\n  - id: dsh-studio-example\n    disabled: true\n',
      PACKAGE,
    )
    expect(fragment.rows[0]?.disabled).toBe(true)
  })

  it('rejects a non-boolean disabled flag', () => {
    expect(() =>
      parseCompositionFragment('rows:\n  - id: dsh-studio-example\n    disabled: 5\n', PACKAGE),
    ).toThrow(/disabled must be a boolean/)
  })

  it('rejects an unknown top-level field', () => {
    expect(() =>
      parseCompositionFragment('rows:\n  - id: dsh-studio-example\nextra: true\n', PACKAGE),
    ).toThrow(/unknown field "extra"/)
  })

  it('rejects an unknown row field', () => {
    expect(() =>
      parseCompositionFragment('rows:\n  - id: dsh-studio-example\n    command: other\n', PACKAGE),
    ).toThrow(/unknown field "command"/)
  })

  it('accepts the approved adapter target instead of the owning package', () => {
    const fragment = parseCompositionFragment(
      "rows:\n  - id: dsh-studio-adapter\n    name: '@deepseek-ai/dsh-mcp-client'\n    config:\n      serverName: serena\n",
      '@dsh-studio/plugin-example',
    )
    expect(fragment.rows).toEqual([
      {
        id: 'dsh-studio-adapter',
        name: '@deepseek-ai/dsh-mcp-client',
        config: { serverName: 'serena' },
      },
    ])
  })

  it('accepts an approved Harness preset declaration with a preset- id', () => {
    const fragment = parseCompositionFragment(
      "rows:\n  - id: preset-goal-reviewer\n    name: '@deepseek-ai/dsh-agent-preset'\n    config:\n      id: goal-reviewer\n      plugins: []\n",
      '@dsh-studio/plugin-example',
    )
    expect(fragment.rows).toEqual([
      {
        id: 'preset-goal-reviewer',
        name: '@deepseek-ai/dsh-agent-preset',
        config: { id: 'goal-reviewer', plugins: [] },
      },
    ])
  })

  it('requires a preset- id for a Harness preset declaration', () => {
    expect(() =>
      parseCompositionFragment(
        "rows:\n  - id: dsh-studio-reviewer\n    name: '@deepseek-ai/dsh-agent-preset'\n",
        PACKAGE,
      ),
    ).toThrow(/does not match \^preset-/)
  })

  it('rejects a preset- id on a row that is not a Harness preset declaration', () => {
    expect(() => parseCompositionFragment('rows:\n  - id: preset-example\n', PACKAGE)).toThrow(
      /does not match \^dsh-studio-/,
    )
  })

  it('rejects an unapproved adapter target', () => {
    expect(() =>
      parseCompositionFragment(
        "rows:\n  - id: dsh-studio-adapter\n    name: '@deepseek-ai/dsh-tools'\n",
        PACKAGE,
      ),
    ).toThrow(/not an approved adapter target/)
  })

  it('rejects a non-string row name', () => {
    expect(() =>
      parseCompositionFragment('rows:\n  - id: dsh-studio-adapter\n    name: 5\n', PACKAGE),
    ).toThrow(/name must be a string/)
  })

  it('rejects an id outside the repository namespace', () => {
    expect(() => parseCompositionFragment('rows:\n  - id: example\n', PACKAGE)).toThrow(
      FragmentError,
    )
  })

  it('rejects a duplicate id', () => {
    expect(() =>
      parseCompositionFragment(
        'rows:\n  - id: dsh-studio-example\n  - id: dsh-studio-example\n',
        PACKAGE,
      ),
    ).toThrow(/not unique/)
  })

  it('rejects an empty row list', () => {
    expect(() => parseCompositionFragment('rows: []\n', PACKAGE)).toThrow(/must not be empty/)
  })
})
