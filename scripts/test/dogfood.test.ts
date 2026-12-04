import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  checkBundleSelection,
  checkOwnerRowsPreserved,
  checkSetupDefaults,
  checkSetupRows,
  copyRetainedArchives,
  dumpEntryBlock,
  legacyBundles,
  patchExplicitDisabled,
  patchRowIds,
  RETIRED_ADAPTER_ROWS,
  readBundles,
  retainedArchivePaths,
} from '../lib/dogfood.ts'
import { rootDir } from '../lib/workspace.ts'

function profileSnapshot(directory: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(directory)
      .sort()
      .map((name) => [name, readFileSync(join(directory, name)).toString('hex')]),
  )
}

const DUMP = `# == @deepseek-ai/dsh-base
- id: ui-theme
  name: '@deepseek-ai/dsh-client-ui-theme'
  config:
    preference: dark
- id: ui-chat
  name: '@deepseek-ai/dsh-client-ui-chat'
  config:
    transcriptView: compact
    performanceUsage: compact
- id: llm-deepseek
  name: '@deepseek-ai/dsh-llm-deepseek-api-key'
  config:
    models:
      - id: deepseek-flash
        name: DeepSeek-V4.1-Flash
`

describe('dogfood installer arguments', () => {
  it('passes -NoHindsight to the installer', () => {
    const source = readFileSync(join(rootDir, 'scripts/dogfood.ts'), 'utf8')
    const start = source.indexOf('const installerArgs = [')
    expect(start).toBeGreaterThan(-1)
    const end = source.indexOf(']', start)
    expect(source.slice(start, end)).toContain("'-NoHindsight'")
  })
})

describe.skipIf(process.platform !== 'win32')('dogfood legacy refusal', () => {
  it('refuses a throwaway legacy profile before invoking the CLI', () => {
    const home = mkdtempSync(join(tmpdir(), 'dogfood-legacy-'))
    try {
      const profile = join(home, 'profiles', 'legacy-copy')
      mkdirSync(profile, { recursive: true })
      writeFileSync(
        join(profile, 'package.json'),
        `${JSON.stringify(
          {
            dependencies: {
              '@dsh-setup/setup': 'stub',
              '@dsh-setup/plugin-ponytail': 'stub',
            },
            dsh: {
              profile: {
                bundles: ['@dsh-setup/setup', '@dsh-setup/plugin-ponytail'],
              },
            },
          },
          null,
          2,
        )}\n`,
      )
      writeFileSync(
        join(profile, 'cordis.patch.yml'),
        '- id: owner-row\n  config:\n    keep: true\n',
      )
      const before = profileSnapshot(profile)
      const marker = join(home, 'cli-invoked.txt')
      const stub = join(home, 'dsh-stub.cmd')
      writeFileSync(stub, `@echo invoked> "${marker}"\r\n@exit /b 0\r\n`)
      const result = spawnSync(process.execPath, [join(rootDir, 'scripts', 'dogfood.ts')], {
        cwd: rootDir,
        env: {
          ...process.env,
          DSH_HOME: home,
          DSH_PROFILE: 'legacy-copy',
          DSH_CLI: stub,
        },
        encoding: 'utf8',
        timeout: 120_000,
      })
      const output = `${result.stdout}\n${result.stderr}`
      expect(result.status).toBe(1)
      expect(output).toContain('@dsh-setup/setup')
      expect(output).toContain('@dsh-setup/plugin-ponytail')
      expect(output).toContain('Rehearse the copy-only migration in docs/install.md')
      expect(output).toContain('left unchanged')
      expect(existsSync(marker)).toBe(false)
      expect(profileSnapshot(profile)).toEqual(before)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }, 120_000)
})

describe('patchRowIds', () => {
  it('reads only top-level row targets', () => {
    const patch = [
      '- id: ui-theme',
      '  config:',
      '    preference: dark',
      '- id: llm-deepseek',
      '  config:',
      '    models:',
      '      - id: deepseek-flash',
    ].join('\n')
    expect(patchRowIds(patch)).toEqual(['ui-theme', 'llm-deepseek'])
  })

  it('accepts quoted ids and removes duplicates', () => {
    const patch = ["- id: 'ui-theme'", '- id: "ui-chat"', "- id: 'ui-theme'"].join('\n')
    expect(patchRowIds(patch)).toEqual(['ui-theme', 'ui-chat'])
  })

  it('ignores a line that only looks like a row target', () => {
    expect(patchRowIds('  - id: ui-theme\n- insert:\n    - id: nested\n')).toEqual([])
  })

  it('reads a top-level target with an inline comment, flow style, or a reordered id', () => {
    expect(patchRowIds('- id: commented # keep memory off\n  disabled: true\n')).toEqual([
      'commented',
    ])
    expect(patchRowIds('[{ id: flow, disabled: true }]')).toEqual(['flow'])
    expect(patchRowIds('- disabled: true\n  id: reordered\n')).toEqual(['reordered'])
  })
})

describe('dumpEntryBlock', () => {
  it('captures the row config and stops at the next entry or layer comment', () => {
    expect(dumpEntryBlock(DUMP, 'ui-chat')).toBe(
      [
        '- id: ui-chat',
        "  name: '@deepseek-ai/dsh-client-ui-chat'",
        '  config:',
        '    transcriptView: compact',
        '    performanceUsage: compact',
      ].join('\n'),
    )
  })

  it('does not match a nested id inside another row', () => {
    expect(dumpEntryBlock(DUMP, 'deepseek-flash')).toBeUndefined()
  })

  it('returns undefined for a missing row', () => {
    expect(dumpEntryBlock(DUMP, 'agent-default-model')).toBeUndefined()
  })
})

describe('checkOwnerRowsPreserved', () => {
  it('accepts identical owner rows', () => {
    expect(checkOwnerRowsPreserved(['ui-theme', 'ui-chat'], DUMP, DUMP)).toEqual([])
  })

  it('reports a changed owner row', () => {
    const installed = DUMP.replace('preference: dark', 'preference: light')
    expect(checkOwnerRowsPreserved(['ui-theme'], DUMP, installed)).toEqual([
      'owner row "ui-theme" changed after installation',
    ])
  })

  it('reports a disappeared owner row', () => {
    const installed = DUMP.replace(
      /# == @deepseek-ai\/dsh-base\n- id: ui-theme[\s\S]*?(?=- id:)/,
      '',
    )
    expect(checkOwnerRowsPreserved(['ui-theme'], DUMP, installed)).toContain(
      'owner row "ui-theme" disappeared after installation',
    )
  })

  it('requires only presence when the baseline did not compose the row', () => {
    const baseline = DUMP.replace(
      /# == @deepseek-ai\/dsh-base\n- id: ui-theme[\s\S]*?(?=- id:)/,
      '',
    )
    expect(checkOwnerRowsPreserved(['ui-theme'], baseline, DUMP)).toEqual([])
    expect(checkOwnerRowsPreserved(['ui-theme'], baseline, baseline)).toEqual([
      'owner row "ui-theme" is missing from both dumps',
    ])
  })

  it('allows a setup-added disable when the owner did not set it', () => {
    const before =
      "- id: dsh-setup-adapter\n  name: '@deepseek-ai/dsh-mcp-client'\n  config:\n    serverName: nuphus-mcp\n"
    const after =
      "- id: dsh-setup-adapter\n  name: '@deepseek-ai/dsh-mcp-client'\n  disabled: true\n  config:\n    serverName: nuphus-mcp\n"
    expect(checkOwnerRowsPreserved(['dsh-setup-adapter'], before, after)).toEqual([])
    expect(
      checkOwnerRowsPreserved(['dsh-setup-adapter'], before, after, new Set(['dsh-setup-adapter'])),
    ).toContain('owner row "dsh-setup-adapter" changed after installation')
    expect(
      checkOwnerRowsPreserved(
        ['dsh-setup-adapter'],
        before,
        after.replace('serverName: nuphus-mcp', 'serverName: other'),
      ),
    ).toContain('owner row "dsh-setup-adapter" changed after installation')
  })
})

describe('checkOwnerRowsPreserved retired adapter rows', () => {
  const nuphusRow =
    "- id: dsh-setup-nuphus-mcp\n  name: '@deepseek-ai/dsh-mcp-client'\n  config:\n    serverName: nuphus-mcp\n"
  const serenaRow =
    "- id: dsh-setup-serena\n  name: '@deepseek-ai/dsh-mcp-client'\n  config:\n    serverName: serena\n"

  it('allows a retired adapter row to disappear after installation', () => {
    expect(
      checkOwnerRowsPreserved(
        ['dsh-setup-nuphus-mcp'],
        nuphusRow,
        '',
        undefined,
        RETIRED_ADAPTER_ROWS,
      ),
    ).toEqual([])
  })

  it('allows a retired adapter row that is absent from both dumps', () => {
    expect(
      checkOwnerRowsPreserved(['dsh-setup-serena'], '', '', undefined, RETIRED_ADAPTER_ROWS),
    ).toEqual([])
  })

  it('still reports a changed retired row that survives', () => {
    expect(
      checkOwnerRowsPreserved(
        ['dsh-setup-serena'],
        serenaRow,
        serenaRow.replace('serverName: serena', 'serverName: other'),
        undefined,
        RETIRED_ADAPTER_ROWS,
      ),
    ).toEqual(['owner row "dsh-setup-serena" changed after installation'])
  })

  it('still fails when a non-retired owner-patched row disappears', () => {
    expect(
      checkOwnerRowsPreserved(['ui-theme'], DUMP, '', undefined, RETIRED_ADAPTER_ROWS),
    ).toEqual(['owner row "ui-theme" disappeared after installation'])
  })

  it('accepts the orphaned delegation row but still fails for an active missing row', () => {
    const delegation = '- id: dsh-setup-delegation-rules\n  config:\n    reviewers: {}\n'
    expect(
      checkOwnerRowsPreserved(
        ['dsh-setup-delegation-rules'],
        delegation,
        '',
        undefined,
        RETIRED_ADAPTER_ROWS,
      ),
    ).toEqual([])
    expect(
      checkOwnerRowsPreserved(['ui-theme'], DUMP, '', undefined, RETIRED_ADAPTER_ROWS),
    ).toEqual(['owner row "ui-theme" disappeared after installation'])
  })
})

describe('legacyBundles', () => {
  it('detects the legacy setup and standalone plugin as dependencies or selections', () => {
    expect(
      legacyBundles({
        dependencies: { '@dsh-setup/setup': 'stub', '@dsh-setup/plugin-ponytail': 'stub' },
        dsh: { profile: { bundles: ['@dsh-setup/plugin-rtk'] } },
      }),
    ).toEqual(['@dsh-setup/plugin-ponytail', '@dsh-setup/plugin-rtk', '@dsh-setup/setup'])
  })

  it('accepts the current identity alone and a retired row id', () => {
    expect(
      legacyBundles({
        dependencies: { '@dsh-studio/setup': 'stub' },
        dsh: { profile: { bundles: ['@dsh-studio/setup'] } },
      }),
    ).toEqual([])
  })

  it('detects a mixed profile whose only legacy copy is optional', () => {
    expect(
      legacyBundles({
        dependencies: { '@dsh-studio/setup': 'stub' },
        optionalDependencies: { '@dsh-setup/setup': 'stub' },
        dsh: { profile: { bundles: ['@dsh-studio/setup'] } },
      }),
    ).toEqual(['@dsh-setup/setup'])
  })

  it('detects a mixed profile whose only legacy copy is a development dependency', () => {
    expect(
      legacyBundles({
        dependencies: { '@dsh-studio/setup': 'stub' },
        devDependencies: { '@dsh-setup/plugin-ponytail': 'stub' },
        dsh: { profile: { bundles: ['@dsh-studio/setup'] } },
      }),
    ).toEqual(['@dsh-setup/plugin-ponytail'])
  })
})

describe('retainedArchivePaths', () => {
  it('returns every profile-local retained archive once, from any dependency field', () => {
    expect(
      retainedArchivePaths({
        dependencies: {
          '@dsh-studio/setup': 'file:.dsh-studio-archives/setup-2.0.0-abc123.tgz',
          other: 'file:./.dsh-studio-archives/other-1.0.0-def456.tar.gz',
        },
        devDependencies: {
          tool: 'file:./.dsh-studio-archives/tool-1.0.0-ghi789.tgz',
        },
        optionalDependencies: {
          optional: 'file:./.dsh-studio-archives/optional-1.0.0-jkl012.tgz',
          // The same archive may be named by more than one field.
          duplicate: 'file:./.dsh-studio-archives/setup-2.0.0-abc123.tgz',
        },
      }),
    ).toEqual([
      '.dsh-studio-archives/setup-2.0.0-abc123.tgz',
      '.dsh-studio-archives/other-1.0.0-def456.tar.gz',
      '.dsh-studio-archives/tool-1.0.0-ghi789.tgz',
      '.dsh-studio-archives/optional-1.0.0-jkl012.tgz',
    ])
  })

  it('ignores absolute, escaping, and unrelated file specs', () => {
    expect(
      retainedArchivePaths({
        dependencies: {
          absolute: 'file:/var/lib/setup.tgz',
          escaping: 'file:../outside/setup.tgz',
          plain: 'file:./vendor/setup.tgz',
          registry: '2.0.0',
        },
        optionalDependencies: { absoluteOptional: 'file:/var/lib/setup.tgz' },
      }),
    ).toEqual([])
  })
})

describe('copyRetainedArchives', () => {
  it('copies each referenced archive once into the profile copy', () => {
    const owner = mkdtempSync(join(tmpdir(), 'dogfood-owner-'))
    const copy = mkdtempSync(join(tmpdir(), 'dogfood-copy-'))
    try {
      mkdirSync(join(owner, '.dsh-studio-archives'), { recursive: true })
      writeFileSync(join(owner, '.dsh-studio-archives', 'setup.tgz'), 'setup')
      writeFileSync(join(owner, '.dsh-studio-archives', 'tool.tgz'), 'tool')
      const copied = copyRetainedArchives(
        {
          dependencies: { setup: 'file:.dsh-studio-archives/setup.tgz' },
          devDependencies: { setupAgain: 'file:./.dsh-studio-archives/setup.tgz' },
          optionalDependencies: { tool: 'file:./.dsh-studio-archives/tool.tgz' },
        },
        owner,
        copy,
      )
      expect(copied).toEqual(['.dsh-studio-archives/setup.tgz', '.dsh-studio-archives/tool.tgz'])
      expect(readFileSync(join(copy, '.dsh-studio-archives', 'setup.tgz'), 'utf8')).toBe('setup')
      expect(readFileSync(join(copy, '.dsh-studio-archives', 'tool.tgz'), 'utf8')).toBe('tool')
    } finally {
      rmSync(owner, { recursive: true, force: true })
      rmSync(copy, { recursive: true, force: true })
    }
  })

  it('refuses a referenced archive that is missing from the owner profile', () => {
    const owner = mkdtempSync(join(tmpdir(), 'dogfood-owner-'))
    const copy = mkdtempSync(join(tmpdir(), 'dogfood-copy-'))
    try {
      expect(() =>
        copyRetainedArchives(
          { optionalDependencies: { setup: 'file:./.dsh-studio-archives/setup.tgz' } },
          owner,
          copy,
        ),
      ).toThrow(/retained archive .* referenced by the profile is missing/u)
    } finally {
      rmSync(owner, { recursive: true, force: true })
      rmSync(copy, { recursive: true, force: true })
    }
  })
})

describe('patchExplicitDisabled', () => {
  it('finds only rows whose entry sets disabled', () => {
    const patch =
      '- id: dsh-setup-adapter\n  config:\n    serverName: nuphus-mcp\n- id: dsh-setup-other\n  disabled: false\n'
    expect([...patchExplicitDisabled(patch)]).toEqual(['dsh-setup-other'])
  })

  it('finds an explicit disabled set on a commented id or before the id', () => {
    expect([
      ...patchExplicitDisabled('- id: commented # keep memory off\n  disabled: true\n'),
    ]).toEqual(['commented'])
    expect([...patchExplicitDisabled('- disabled: false\n  id: reordered\n')]).toEqual([
      'reordered',
    ])
  })
})

describe('checkSetupDefaults', () => {
  const themeDefault = { id: 'ui-theme', config: { preference: 'dark' } }
  const modelDefault = {
    id: 'agent-default-model',
    config: { provider: 'deepseek-account', reasoningEffort: 'high' },
  }
  const defaults = [themeDefault, modelDefault]

  it('accepts a default present in the composed profile', () => {
    expect(checkSetupDefaults([themeDefault], [], DUMP)).toEqual([])
  })

  it('reports a missing default row', () => {
    expect(checkSetupDefaults(defaults, [], DUMP)).toContain(
      'setup default row "agent-default-model" is missing from the composed profile',
    )
  })

  it('reports a default value that did not become effective', () => {
    const installed = DUMP.replace('preference: dark', 'preference: light')
    expect(checkSetupDefaults([themeDefault], [], installed)).toContain(
      'setup default "ui-theme" does not match the shipped config',
    )
  })

  it('compares the composed signal map structurally', () => {
    const shipped = {
      id: 'dsh-studio-quoted',
      config: {
        rows: [
          { id: 'delegation-rules', kind: 'signal', match: [{ tool: 'delegate' }] },
          { id: 'mcp-lazy', kind: 'signal', match: [{ tool: 'mcp_tools' }] },
        ],
      },
    }
    const dump = [
      '- id: dsh-studio-quoted',
      "  name: '@dsh-studio/plugin-observability'",
      '  config:',
      '    rows:',
      '      - id: delegation-rules',
      '        kind: signal',
      '        match:',
      '          - tool: delegate',
      '      - id: mcp-lazy',
      '        kind: signal',
      '        match:',
      '          - tool: mcp_tools',
    ].join('\n')
    expect(checkSetupDefaults([shipped], [], dump)).toEqual([])
    const renamed = dump.replace('tool: delegate', 'tool: delegate_nonexistent')
    expect(checkSetupDefaults([shipped], [], renamed)).toEqual([
      'setup default "dsh-studio-quoted" does not match the shipped config',
    ])
    const swapped = dump
      .replace('tool: delegate', 'tool: TEMP')
      .replace('tool: mcp_tools', 'tool: delegate')
      .replace('tool: TEMP', 'tool: mcp_tools')
    expect(checkSetupDefaults([shipped], [], swapped)).toEqual([
      'setup default "dsh-studio-quoted" does not match the shipped config',
    ])
  })

  it('accepts a composed value YAML had to quote', () => {
    const quoted = {
      id: 'dsh-studio-quoted',
      config: { rows: [{ id: 'loop-guard', match: [{ abortPrefix: 'loop-guard:reset:' }] }] },
    }
    const dump = [
      '- id: dsh-studio-quoted',
      "  name: '@dsh-studio/plugin-observability'",
      '  config:',
      '    rows:',
      '      - id: loop-guard',
      '        match:',
      "          - abortPrefix: 'loop-guard:reset:'",
    ].join('\n')
    expect(checkSetupDefaults([quoted], [], dump)).toEqual([])
  })

  it('skips rows the owner patch overrides because the owner value wins', () => {
    expect(checkSetupDefaults(defaults, ['ui-theme'], DUMP)).toEqual([
      'setup default row "agent-default-model" is missing from the composed profile',
    ])
  })

  it('checks an explicit disable default against the composed row', () => {
    const disabledDump =
      "- id: dsh-setup-adapter\n  name: '@deepseek-ai/dsh-mcp-client'\n  disabled: true\n"
    const enabledDump = "- id: dsh-setup-adapter\n  name: '@deepseek-ai/dsh-mcp-client'\n"
    expect(
      checkSetupDefaults([{ id: 'dsh-setup-adapter', disabled: true }], [], disabledDump),
    ).toEqual([])
    expect(
      checkSetupDefaults([{ id: 'dsh-setup-adapter', disabled: true }], [], enabledDump),
    ).toContain('setup default "dsh-setup-adapter" is not disabled in the composed profile')
    expect(
      checkSetupDefaults([{ id: 'dsh-setup-adapter', disabled: false }], [], disabledDump),
    ).toContain('setup default "dsh-setup-adapter" is disabled in the composed profile')
  })

  it('ignores a nested config disabled value', () => {
    const mixed =
      "- id: dsh-setup-adapter\n  name: '@deepseek-ai/dsh-mcp-client'\n  disabled: false\n  config:\n    disabled: true\n"
    expect(checkSetupDefaults([{ id: 'dsh-setup-adapter', disabled: true }], [], mixed)).toContain(
      'setup default "dsh-setup-adapter" is not disabled in the composed profile',
    )
    expect(checkSetupDefaults([{ id: 'dsh-setup-adapter', disabled: false }], [], mixed)).toEqual(
      [],
    )
  })
})

describe('checkSetupRows', () => {
  it('accepts composed setup rows', () => {
    expect(checkSetupRows(['ui-theme'], DUMP)).toEqual([])
  })

  it('reports a missing setup row', () => {
    expect(checkSetupRows(['dsh-studio-example'], DUMP)).toEqual([
      'setup row "dsh-studio-example" is missing from the composed profile',
    ])
  })
})

describe('checkBundleSelection', () => {
  const before = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']
  const installBundles = ['@deepseek-ai/dsh-experimental-terminal-bundle']
  const after = [...before, '@deepseek-ai/dsh-experimental-terminal-bundle', '@dsh-studio/setup']

  it('accepts the installer append-only selection', () => {
    expect(checkBundleSelection(before, after, installBundles)).toEqual([])
  })

  it('accepts moving an existing setup bundle last without reordering the owner bundles', () => {
    const owner = [
      '@deepseek-ai/dsh-base',
      '@dsh-studio/setup',
      '@deepseek-ai/dsh-experimental-inspector-profile',
    ]
    const selected = [
      '@deepseek-ai/dsh-base',
      '@deepseek-ai/dsh-experimental-inspector-profile',
      '@dsh-studio/setup',
    ]
    expect(checkBundleSelection(owner, selected, [])).toEqual([])
  })

  it('reports removed or reordered bundles', () => {
    expect(
      checkBundleSelection(before, ['@deepseek-ai/dsh-web-app', '@dsh-studio/setup'], []),
    ).toContain('bundle "@deepseek-ai/dsh-base" was removed or reordered')
  })

  it('reports a setup bundle that is not last', () => {
    const selection = [
      ...before,
      '@dsh-studio/setup',
      '@deepseek-ai/dsh-experimental-terminal-bundle',
    ]
    expect(checkBundleSelection(before, selection, installBundles)).toContain(
      'the setup bundle is not the last selected bundle',
    )
  })

  it('reports duplicate and missing installer bundles', () => {
    const problems = checkBundleSelection(
      before,
      [...before, '@dsh-studio/setup', '@dsh-studio/setup'],
      installBundles,
    )
    expect(problems).toContain('the setup bundle is selected 2 time(s)')
    expect(problems).toContain(
      'installer bundle "@deepseek-ai/dsh-experimental-terminal-bundle" is not selected',
    )
  })
})

describe('readBundles', () => {
  it('reads the recorded selection and tolerates an empty profile', () => {
    expect(readBundles({ dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } } })).toEqual([
      '@deepseek-ai/dsh-base',
    ])
    expect(readBundles({})).toEqual([])
  })
})
