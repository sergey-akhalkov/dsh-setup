import { spawnSync } from 'node:child_process'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import type {
  Inventory,
  InventoryRow,
} from '../../packages/plugin-dependencies/src/host/inventory.ts'
import {
  checkDependencies,
  createFileRepo,
  INVENTORY_PATH,
  loadInventory,
  overlayRepo,
  type RepoSource,
} from '../lib/dependencies.ts'
import { rootDir } from '../lib/workspace.ts'

const PIN = 'a'.repeat(40)
const FORK = '0.2.1-rc.3'
const CODEX = '0.170.0'

function row(overrides: Partial<InventoryRow> & Pick<InventoryRow, 'id' | 'shape'>): InventoryRow {
  return {
    name: overrides.id,
    group: 'bundled',
    pinned: null,
    source: { kind: 'npm', package: overrides.id },
    owner: { document: 'docs/install.md' },
    update: { class: 'edit', command: 'Edit {target}', followUp: [] },
    risk: 'risk',
    ...overrides,
  } as InventoryRow
}

function coverage(id: string, document: string, command: string) {
  return { id, document, command }
}

function baseInventory(): Inventory {
  return {
    version: 1,
    prerequisiteCoverage: [
      coverage('openspec-cli', 'docs/install.md', 'npm install -g @fission-ai/openspec@1.0.0'),
      coverage('uv', 'docs/install.md', '`uv` on `PATH`'),
      coverage('nuphus-mcp', 'docs/install.md', 'npm install -g @nuphus/nuphus-mcp'),
      coverage('rtk', 'docs/rtk.md', 'rtk --version'),
      coverage('python', 'docs/install.md', 'python -m playwright install chromium'),
      coverage('playwright', 'docs/install.md', 'pip install playwright'),
      coverage('ffmpeg', 'docs/install.md', 'ffmpeg'),
    ],
    exclusions: {
      build: [{ package: 'typescript', reason: 'Compiler only.' }],
      host: [{ name: 'Windows PowerShell 5.1+', reason: 'Shell requirement.' }],
    },
    rows: [
      row({
        id: 'openspec-assets',
        shape: 'release',
        pinned: '1.0.0',
        source: { kind: 'github', repository: 'o/assets' },
        owner: { document: 'packages/plugin-a/openspec.lock.json' },
      }),
      row({
        id: 'openspec-cli',
        shape: 'release',
        pinned: '1.0.0',
        group: 'runtime',
        source: { kind: 'npm', package: '@fission-ai/openspec' },
        presence: { command: 'openspec', locations: ['path'] },
      }),
      row({
        id: 'serena-agent',
        shape: 'release',
        pinned: '1.7.0',
        group: 'runtime',
        source: { kind: 'pypi', package: 'serena-agent' },
        owner: { document: 'packages/setup/defaults.yml' },
      }),
      row({
        id: 'huashu-design',
        shape: 'commit',
        pinned: PIN,
        source: { kind: 'github', repository: 'o/design' },
        owner: { document: 'dsh.json' },
      }),
      row({
        id: 'codex-fork',
        shape: 'fork',
        pinned: FORK,
        source: { kind: 'npm', package: '@deepseek-ai/dsh-subagent-codex' },
        fork: {
          upstream: '@deepseek-ai/dsh-subagent-codex',
          notice: 'packages/plugin-codex/package.json'.replace('package.json', 'NOTICE'),
          bundled: [{ package: '@openai/codex', version: CODEX }],
        },
        owner: { document: 'packages/plugin-codex/NOTICE' },
      }),
      row({
        id: 'openai-codex',
        shape: 'release',
        pinned: CODEX,
        source: { kind: 'npm', package: '@openai/codex' },
        owner: { document: 'packages/plugin-codex/package.json' },
      }),
      row({
        id: 'schemastery',
        shape: 'release',
        pinned: '3.18.5',
        range: '~3.18.5',
        source: { kind: 'npm', package: '@deepseek-ai/schemastery' },
        owner: { document: 'packages/plugin-codex/package.json' },
      }),
      row({
        id: 'dsh-engine',
        shape: 'range',
        runtime: 'dsh',
        range: '>=0.2.2-rc.2 <0.3.0',
        includePrerelease: true,
        group: 'engine',
        source: { kind: 'github', repository: 'o/dsh' },
        owner: { document: 'dsh.json' },
        update: { class: 'machine', command: 'Install a runtime inside {range}', followUp: [] },
        covers: { '@deepseek-ai/dsh-brand': '0.2.2-rc.2' },
      }),
      row({
        id: 'node',
        shape: 'range',
        runtime: 'node',
        range: '>=24.18.0 <25',
        group: 'engine',
        source: { kind: 'nodejs' },
        owner: { document: 'package.json' },
        update: { class: 'machine', command: 'Install a runtime inside {range}', followUp: [] },
      }),
      row({
        id: 'pnpm',
        shape: 'release',
        pinned: '11.28.5',
        range: '>=11.28.5 <12',
        group: 'engine',
        source: { kind: 'npm', package: 'pnpm' },
        owner: { document: 'package.json' },
      }),
      row({
        id: 'fflate',
        shape: 'release',
        pinned: '0.8.3',
        source: { kind: 'npm', package: 'fflate' },
        owner: { document: 'packages/plugin-hindsight/package.json' },
      }),
      row({
        id: 'yaml',
        shape: 'release',
        pinned: '2.9.1',
        source: { kind: 'npm', package: 'yaml' },
        owner: { document: 'packages/plugin-workflows/package.json' },
      }),
      row({
        id: 'mcp-client',
        shape: 'release',
        pinned: '2.2.0',
        source: { kind: 'npm', package: '@modelcontextprotocol/client' },
        owner: { document: 'packages/plugin-mcp/package.json' },
      }),
      row({
        id: 'hindsight-embed',
        shape: 'release',
        pinned: '1.1.0',
        group: 'runtime',
        source: { kind: 'pypi', package: 'hindsight-embed' },
        owner: { document: 'install.ps1' },
        presence: { command: 'hindsight-embed', locations: ['path'] },
      }),
      row({
        id: 'uv',
        shape: 'presence',
        group: 'runtime',
        source: { kind: 'github', repository: 'o/uv' },
        presence: { command: 'uv', locations: ['path'] },
      }),
      row({
        id: 'nuphus-mcp',
        shape: 'presence',
        group: 'runtime',
        source: { kind: 'npm', package: '@nuphus/nuphus-mcp' },
        presence: { command: 'nuphus-mcp', locations: ['path'] },
      }),
      row({
        id: 'rtk',
        shape: 'presence',
        group: 'runtime',
        source: { kind: 'github', repository: 'o/rtk' },
        presence: { command: 'rtk', locations: ['path'] },
        owner: { document: 'docs/rtk.md' },
      }),
      row({
        id: 'python',
        shape: 'presence',
        group: 'runtime',
        source: { kind: 'github', repository: 'o/python' },
        presence: { command: 'python', locations: ['path'] },
      }),
      row({
        id: 'playwright',
        shape: 'presence',
        group: 'runtime',
        source: { kind: 'github', repository: 'o/playwright' },
        presence: { command: 'playwright', locations: ['path'] },
      }),
      row({
        id: 'ffmpeg',
        shape: 'presence',
        group: 'runtime',
        source: { kind: 'github', repository: 'o/ffmpeg' },
        presence: { command: 'ffmpeg', locations: ['path'] },
      }),
    ],
  }
}

function installScript(toolVersion = '1.1.0', apiVersion = toolVersion): string {
  return [
    `$ToolVersion = '${toolVersion}'`,
    `$ApiVersion = '${apiVersion}'`,
    "Invoke-NativeCapture $UvPath @('tool', 'install', ('hindsight-embed==' + $ToolVersion))",
  ].join('\n')
}

function notice(bundled = CODEX): string {
  return `provider \`@deepseek-ai/dsh-subagent-codex\`, version
\`${FORK}\`, from the project.

The package declares the pinned npm release \`@openai/codex\` \`${bundled}\`
as a runtime dependency.
`
}

function baseFiles(): Record<string, string> {
  return {
    'package.json': JSON.stringify({
      engines: { node: '>=24.18.0 <25', pnpm: '>=11.28.5 <12' },
      packageManager: 'pnpm@11.28.5',
      devDependencies: { typescript: '5.9.3' },
    }),
    'dsh.json': JSON.stringify({
      enginesDsh: '>=0.2.2-rc.2 <0.3.0',
      installBundles: { git: [`github:o/design#${PIN}`] },
    }),
    'packages/plugin-a/openspec.lock.json': JSON.stringify({
      upstream: { repository: 'https://github.com/o/assets', version: '1.0.0' },
    }),
    'packages/setup/defaults.yml': [
      '- id: x',
      '  config:',
      '    args:',
      '      - serena-agent==1.7.0',
    ].join('\n'),
    'packages/plugin-codex/package.json': JSON.stringify({
      name: '@dsh-studio/plugin-codex',
      dependencies: {
        '@deepseek-ai/dsh-brand': '0.2.2-rc.2',
        '@deepseek-ai/schemastery': '~3.18.5',
        '@openai/codex': CODEX,
      },
    }),
    'packages/plugin-codex/NOTICE': notice(),
    'packages/plugin-hindsight/package.json': JSON.stringify({
      name: '@dsh-studio/plugin-hindsight',
      dependencies: { fflate: '0.8.3' },
    }),
    'packages/plugin-workflows/package.json': JSON.stringify({
      name: '@dsh-studio/plugin-workflows',
      dependencies: { yaml: '2.9.1' },
    }),
    'packages/plugin-mcp/package.json': JSON.stringify({
      name: '@dsh-studio/plugin-mcp',
      dependencies: { '@modelcontextprotocol/client': '2.2.0' },
    }),
    'packages/setup/node_modules/@deepseek-ai/schemastery/package.json': JSON.stringify({
      name: '@deepseek-ai/schemastery',
      version: '3.18.5',
    }),
    'packages/setup/node_modules/@deepseek-ai/dsh-brand/package.json': JSON.stringify({
      name: '@deepseek-ai/dsh-brand',
      version: '0.2.2-rc.2',
    }),
    'packages/setup/node_modules/fflate/package.json': JSON.stringify({
      name: 'fflate',
      version: '0.8.3',
    }),
    'packages/setup/node_modules/yaml/package.json': JSON.stringify({
      name: 'yaml',
      version: '2.9.1',
    }),
    'install.ps1': installScript(),
    'docs/install.md': [
      'npm install -g @fission-ai/openspec@1.0.0',
      '`uv` on `PATH`',
      'npm install -g @nuphus/nuphus-mcp',
      'python -m playwright install chromium',
      'pip install playwright',
      'ffmpeg',
    ].join('\n'),
    'docs/rtk.md': 'rtk --version',
  }
}

function repoSource(files: Record<string, string>): RepoSource {
  return {
    read(path) {
      return files[path]
    },
    list(directory) {
      const prefix = `${directory}/`
      const names = new Set<string>()
      for (const path of Object.keys(files)) {
        if (!path.startsWith(prefix)) continue
        const rest = path.slice(prefix.length)
        names.add(rest.split('/')[0] ?? rest)
      }
      return [...names]
    },
  }
}

function problems(
  files: Record<string, string> = baseFiles(),
  inventory = baseInventory(),
): string[] {
  return checkDependencies(inventory, repoSource(files))
}

function replaceRow(inventory: Inventory, id: string, patch: Partial<InventoryRow>): Inventory {
  return {
    ...inventory,
    rows: inventory.rows.map((entry) =>
      entry.id === id ? ({ ...entry, ...patch } as InventoryRow) : entry,
    ),
  }
}

describe('dependency inventory agreement', { timeout: 180_000 }, () => {
  it('passes on a consistent repository', () => {
    expect(problems()).toEqual([])
  })

  it('fails on a pin disagreement and names the document and both values', () => {
    const messages = problems(
      baseFiles(),
      replaceRow(baseInventory(), 'openspec-assets', { pinned: '1.0.1' }),
    )
    expect(messages.join('\n')).toContain('packages/plugin-a/openspec.lock.json')
    expect(messages.join('\n')).toContain('1.0.0')
    expect(messages.join('\n')).toContain('1.0.1')
  })

  it('fails on installer-owned drift', () => {
    const files = { ...baseFiles(), 'install.ps1': installScript('1.2.0') }
    expect(problems(files).join('\n')).toContain('$ToolVersion 1.2.0')
  })

  it('fails when only $ApiVersion drifts from $ToolVersion', () => {
    const files = { ...baseFiles(), 'install.ps1': installScript('1.1.0', '1.2.0') }
    expect(problems(files).join('\n')).toContain(
      '$ApiVersion 1.2.0 disagrees with $ToolVersion 1.1.0',
    )
  })

  it('fails on NOTICE drift for the bundled runtime dependency', () => {
    const files = { ...baseFiles(), 'packages/plugin-codex/NOTICE': notice('0.171.0') }
    expect(problems(files).join('\n')).toContain('bundled @openai/codex 0.171.0')
  })

  it('fails when a derived production row is removed', () => {
    const inventory = {
      ...baseInventory(),
      rows: baseInventory().rows.filter((entry) => entry.id !== 'yaml'),
    }
    expect(problems(baseFiles(), inventory).join('\n')).toContain(
      'derived production dependency yaml',
    )
  })

  it('fails when the installer-owned hindsight-embed row is deleted', () => {
    const inventory = {
      ...baseInventory(),
      rows: baseInventory().rows.filter((entry) => entry.id !== 'hindsight-embed'),
    }
    expect(problems(baseFiles(), inventory).join('\n')).toContain('hindsight-embed')
  })

  it('fails when a covered prerequisite disappears from the coverage list', () => {
    const inventory = {
      ...baseInventory(),
      prerequisiteCoverage: baseInventory().prerequisiteCoverage.filter(
        (entry) => entry.id !== 'rtk',
      ),
    }
    expect(problems(baseFiles(), inventory).join('\n')).toContain('row "rtk"')
  })

  it('fails when a covered document no longer names its command', () => {
    const files = {
      ...baseFiles(),
      'docs/install.md': (baseFiles()['docs/install.md'] ?? '').replace(
        'pip install playwright',
        'install playwright',
      ),
    }
    expect(problems(files).join('\n')).toContain('playwright')
  })

  it('fails when the documented OpenSpec CLI command names another version', () => {
    const files = {
      ...baseFiles(),
      'packages/plugin-a/openspec.lock.json': JSON.stringify({
        upstream: { repository: 'https://github.com/o/assets', version: '1.0.1' },
      }),
    }
    const inventory = replaceRow(baseInventory(), 'openspec-assets', { pinned: '1.0.1' })
    expect(problems(files, inventory).join('\n')).toContain(
      'documented OpenSpec CLI command names 1.0.0, the vendored assets are 1.0.1',
    )
  })

  it('fails when only the documented CLI command moves to another version', () => {
    const inventory = {
      ...baseInventory(),
      prerequisiteCoverage: baseInventory().prerequisiteCoverage.map((entry) =>
        entry.id === 'openspec-cli'
          ? { ...entry, command: 'npm install -g @fission-ai/openspec@1.0.0-rc.1' }
          : entry,
      ),
    }
    expect(problems(baseFiles(), inventory).join('\n')).toContain(
      'documented OpenSpec CLI command names 1.0.0, the coverage entry names 1.0.0-rc.1',
    )
  })

  it('fails when only the document names the new CLI version', () => {
    const files = {
      ...baseFiles(),
      'docs/install.md': (baseFiles()['docs/install.md'] ?? '').replace(
        'openspec@1.0.0',
        'openspec@1.0.0-rc.1',
      ),
    }
    expect(problems(files).join('\n')).toContain(
      'documented OpenSpec CLI command names 1.0.0-rc.1, the coverage entry names 1.0.0',
    )
  })

  it('identifies the Schemastery baseline by package name, not row id', () => {
    const files = baseFiles()
    const { 'packages/setup/node_modules/@deepseek-ai/schemastery/package.json': _, ...missing } =
      files
    const inventory = replaceRow(baseInventory(), 'schemastery', {
      id: 'deepseek-schemastery',
    })
    expect(problems(missing, inventory).join('\n')).toContain(
      'vendored package @deepseek-ai/schemastery is missing',
    )
  })

  it('fails when the installer argument drops its version', () => {
    const files = {
      ...baseFiles(),
      'install.ps1': [
        "$ToolVersion = '1.1.0'",
        "$ApiVersion = '1.1.0'",
        "Invoke-NativeCapture $UvPath @('tool', 'install', 'hindsight-embed==')",
      ].join('\n'),
    }
    expect(problems(files).join('\n')).toContain(
      'the tool install argument pins no version and does not use $ToolVersion',
    )
  })

  it('does not accept a pin that survives only in a YAML comment', () => {
    const files = {
      ...baseFiles(),
      'packages/setup/defaults.yml': [
        '- id: x',
        '  config:',
        '    args:',
        '      - serena-agent # previously serena-agent==1.7.0',
      ].join('\n'),
    }
    expect(problems(files).join('\n')).toContain(
      'row "serena-agent" claims serena-agent 1.7.0 but the document has no such pin',
    )
  })

  it('compares the prerelease semantics of a partial upper bound', () => {
    const files = {
      ...baseFiles(),
      'packages/plugin-codex/package.json': JSON.stringify({
        name: '@dsh-studio/plugin-codex',
        dependencies: {
          '@deepseek-ai/dsh-brand': '0.2.2-rc.2',
          '@deepseek-ai/schemastery': '>=3.19.0-rc.1 <3.19.0',
          '@openai/codex': CODEX,
        },
      }),
    }
    const inventory = replaceRow(baseInventory(), 'schemastery', {
      range: '>=3.19.0-rc.1 <3.19',
    })
    expect(problems(files, inventory).join('\n')).toContain(
      'production dependency @deepseek-ai/schemastery declares range >=3.19.0-rc.1 <3.19.0, row "schemastery" declares >=3.19.0-rc.1 <3.19',
    )
  })

  it('validates a pin bump against the proposed generated bundle', () => {
    const bumpFiles = baseFiles()
    bumpFiles['packages/plugin-hindsight/package.json'] = JSON.stringify({
      name: '@dsh-studio/plugin-hindsight',
      dependencies: { fflate: '0.8.4' },
    })
    bumpFiles['packages/setup/package.json'] = JSON.stringify({
      name: '@dsh-studio/setup',
      dependencies: { fflate: '0.8.3' },
    })
    const inventory = replaceRow(baseInventory(), 'fflate', { pinned: '0.8.4' })
    const baseRepo = repoSource(bumpFiles)
    expect(checkDependencies(inventory, baseRepo).join('\n')).toContain(
      'production dependency fflate',
    )
    const proposed = new Map([
      [
        'packages/setup/package.json',
        JSON.stringify({ name: '@dsh-studio/setup', dependencies: { fflate: '0.8.4' } }),
      ],
      [
        'packages/setup/node_modules/fflate/package.json',
        JSON.stringify({ name: 'fflate', version: '0.8.4' }),
      ],
    ])
    expect(checkDependencies(inventory, overlayRepo(baseRepo, proposed))).toEqual([])
  })

  it('fails when only the OpenSpec CLI row pin moves', () => {
    const inventory = replaceRow(baseInventory(), 'openspec-cli', { pinned: '9.9.9' })
    expect(problems(baseFiles(), inventory).join('\n')).toContain(
      'documented OpenSpec CLI command names 1.0.0, row "openspec-cli" pins 9.9.9',
    )
  })

  it('fails when the OpenSpec CLI coverage entry is removed', () => {
    const inventory = {
      ...baseInventory(),
      prerequisiteCoverage: baseInventory().prerequisiteCoverage.filter(
        (entry) => entry.id !== 'openspec-cli',
      ),
    }
    expect(problems(baseFiles(), inventory).join('\n')).toContain(
      'prerequisite coverage "openspec-cli" is missing',
    )
  })

  it('fails when the installer argument pins a different literal version', () => {
    const files = {
      ...baseFiles(),
      'install.ps1': [
        "$ToolVersion = '1.1.0'",
        "$ApiVersion = '1.1.0'",
        "Invoke-NativeCapture $UvPath @('tool', 'install', 'hindsight-embed==1.2.0')",
      ].join('\n'),
    }
    expect(problems(files).join('\n')).toContain(
      'the tool install argument names hindsight-embed 1.2.0, $ToolVersion is 1.1.0',
    )
  })

  it('fails when NOTICE drops a bundled dependency the fork row claims', () => {
    const files = {
      ...baseFiles(),
      'packages/plugin-codex/NOTICE': `provider \`@deepseek-ai/dsh-subagent-codex\`, version
\`${FORK}\`, from the project.
`,
    }
    expect(problems(files).join('\n')).toContain(
      'row "codex-fork" claims bundled @openai/codex 0.170.0 but NOTICE has no such declaration',
    )
  })

  it('fails when the pnpm row loses the owning engine range', () => {
    const inventory = replaceRow(baseInventory(), 'pnpm', {})
    const withoutRange: Inventory = {
      ...inventory,
      rows: inventory.rows.map((entry) =>
        entry.id === 'pnpm' ? ({ ...entry, range: null } as InventoryRow) : entry,
      ),
    }
    expect(problems(baseFiles(), withoutRange).join('\n')).toContain(
      'package.json: engines.pnpm >=11.28.5 <12 disagrees with row "pnpm" range none',
    )
  })

  it('fails when a defaults-owned row loses its declaration', () => {
    const files = {
      ...baseFiles(),
      'packages/setup/defaults.yml': ['- id: x', '  config:', '    args: []'].join('\n'),
    }
    expect(problems(files).join('\n')).toContain(
      'row "serena-agent" claims serena-agent 1.7.0 but the document has no such pin',
    )
  })

  it('fails when a provenance row names another source', () => {
    const inventory = replaceRow(baseInventory(), 'openspec-assets', {
      source: { kind: 'npm', package: 'unrelated' },
    })
    expect(problems(baseFiles(), inventory).join('\n')).toContain(
      'provenance row "openspec-assets" must name the locked GitHub repository',
    )
  })

  it('fails when the Windows PowerShell host exclusion is missing', () => {
    const inventory = {
      ...baseInventory(),
      exclusions: { ...baseInventory().exclusions, host: [] },
    }
    expect(problems(baseFiles(), inventory).join('\n')).toContain(
      'Windows PowerShell 5.1+ host requirement is missing',
    )
  })

  it('requires each prerequisite command as complete tokens', () => {
    const files = {
      ...baseFiles(),
      'docs/install.md': (baseFiles()['docs/install.md'] ?? '').replace('ffmpeg', 'ffmpegx'),
    }
    expect(problems(files).join('\n')).toContain('prerequisite coverage "ffmpeg"')
  })

  it('fails when a production dependency row names another registry', () => {
    const inventory = replaceRow(baseInventory(), 'yaml', {
      source: { kind: 'pypi', package: 'yaml' },
    })
    expect(problems(baseFiles(), inventory).join('\n')).toContain('uses the pypi registry, not npm')
  })

  it('fails when a defaults PyPI pin row names another registry', () => {
    const inventory = replaceRow(baseInventory(), 'serena-agent', {
      source: { kind: 'npm', package: 'serena-agent' },
    })
    expect(problems(baseFiles(), inventory).join('\n')).toContain(
      'pin serena-agent is a pypi install, row "serena-agent" uses the npm registry',
    )
  })

  it('fails when the installer-owned row names another registry', () => {
    const inventory = replaceRow(baseInventory(), 'hindsight-embed', {
      source: { kind: 'npm', package: 'hindsight-embed' },
    })
    expect(problems(baseFiles(), inventory).join('\n')).toContain(
      'installed from PyPI, row "hindsight-embed" uses the npm registry',
    )
  })

  it('fails when a production row owner does not declare the package', () => {
    const inventory = replaceRow(baseInventory(), 'yaml', {
      owner: { document: 'README.md' },
    })
    expect(problems(baseFiles(), inventory).join('\n')).toContain(
      'production dependency yaml: row "yaml" owner README.md does not declare it',
    )
  })

  it('fails on a duplicate installer row', () => {
    const inventory = baseInventory()
    const duplicate = {
      ...(inventory.rows.find((entry) => entry.id === 'hindsight-embed') as InventoryRow),
      id: 'hindsight-embed-again',
    }
    expect(
      problems(baseFiles(), { ...inventory, rows: [...inventory.rows, duplicate] }).join('\n'),
    ).toContain('derived installer pin hindsight-embed has 2 rows')
  })

  it('fails on a duplicate git row', () => {
    const inventory = baseInventory()
    const duplicate = {
      ...(inventory.rows.find((entry) => entry.id === 'huashu-design') as InventoryRow),
      id: 'huashu-design-again',
    }
    expect(
      problems(baseFiles(), { ...inventory, rows: [...inventory.rows, duplicate] }).join('\n'),
    ).toContain('derived git upstream o/design has 2 commit rows')
  })

  it('fails on a duplicate defaults pin row', () => {
    const inventory = baseInventory()
    const duplicate = {
      ...(inventory.rows.find((entry) => entry.id === 'serena-agent') as InventoryRow),
      id: 'serena-agent-again',
    }
    expect(
      problems(baseFiles(), { ...inventory, rows: [...inventory.rows, duplicate] }).join('\n'),
    ).toContain('derived pin serena-agent has 2 rows')
  })

  it('fails on a duplicate runtime row', () => {
    const inventory = baseInventory()
    const duplicate = {
      ...(inventory.rows.find((entry) => entry.id === 'node') as InventoryRow),
      id: 'node-again',
    }
    expect(
      problems(baseFiles(), { ...inventory, rows: [...inventory.rows, duplicate] }).join('\n'),
    ).toContain('derived Node range has 2 rows')
  })

  it('fails on a duplicate fork row', () => {
    const inventory = baseInventory()
    const duplicate = {
      ...(inventory.rows.find((entry) => entry.id === 'codex-fork') as InventoryRow),
      id: 'codex-fork-again',
    }
    expect(
      problems(baseFiles(), { ...inventory, rows: [...inventory.rows, duplicate] }).join('\n'),
    ).toContain('derived fork @deepseek-ai/dsh-subagent-codex has 2 rows')
  })

  it('fails when the shipped Schemastery manifest is missing or malformed', () => {
    const files = baseFiles()
    const { 'packages/setup/node_modules/@deepseek-ai/schemastery/package.json': _, ...missing } =
      files
    expect(problems(missing).join('\n')).toContain(
      'vendored package @deepseek-ai/schemastery is missing',
    )
    expect(
      problems({
        ...files,
        'packages/setup/node_modules/@deepseek-ai/schemastery/package.json': '{}',
      }).join('\n'),
    ).toContain('name is not @deepseek-ai/schemastery')
  })

  it('fails when a non-engine row enables includePrerelease', () => {
    const inventory = replaceRow(baseInventory(), 'node', { includePrerelease: true })
    expect(problems(baseFiles(), inventory).join('\n')).toContain(
      'includePrerelease is reserved for the DSH engine row',
    )
  })

  it('fails when an excluded package is a production dependency', () => {
    const files = {
      ...baseFiles(),
      'packages/plugin-hindsight/package.json': JSON.stringify({
        name: '@dsh-studio/plugin-hindsight',
        dependencies: { fflate: '0.8.3', typescript: '5.9.3' },
      }),
    }
    expect(problems(files).join('\n')).toContain(
      'exclusion "typescript" is a production dependency',
    )
  })

  it('passes on the real repository inventory', () => {
    const inventory = loadInventory(readFileSync(join(rootDir, INVENTORY_PATH), 'utf8'))
    expect(checkDependencies(inventory, createFileRepo(rootDir))).toEqual([])
  })

  it('fails through the validate:repo entry point when a required row is removed', () => {
    // Exercise the actual wiring, not only checkDependencies: copy the
    // repository, run the entry point clean, then remove one required row.
    const workspace = mkdtempSync(join(tmpdir(), 'dsh-validate-deps-'))
    // `openspec/` is not read by the validator; skipping it keeps the copy small.
    const skip = new Set(['.git', '.tmp', '.dsh', 'node_modules', 'coverage', 'market', 'openspec'])
    const run = (): ReturnType<typeof spawnSync> =>
      spawnSync(process.execPath, ['scripts/validate-repo.ts'], {
        cwd: workspace,
        encoding: 'utf8',
      })
    try {
      cpSync(rootDir, workspace, {
        recursive: true,
        filter(source) {
          const parts = relative(rootDir, source).split(sep)
          if (parts[0] === '') return true
          if (skip.has(parts[0] ?? '')) return false
          // Vendored package manifests are all the validator reads from the
          // vendored tree; copying their code would only slow the fixture.
          if (parts.slice(0, 3).join('/') !== 'packages/setup/node_modules') return true
          return statSync(source).isDirectory() || basename(source) === 'package.json'
        },
      })
      // The entry point imports only these two packages; copy their real
      // directories instead of the workspace's link layout.
      mkdirSync(join(workspace, 'node_modules'))
      for (const name of ['semver', 'yaml']) {
        cpSync(
          realpathSync(join(rootDir, 'node_modules', name)),
          join(workspace, 'node_modules', name),
          { recursive: true },
        )
      }
      const clean = run()
      expect(clean.status, clean.stderr?.toString()).toBe(0)

      const inventoryPath = join(workspace, INVENTORY_PATH)
      const document = parseYaml(readFileSync(inventoryPath, 'utf8')) as {
        rows: Array<{ id: string }>
      }
      document.rows = document.rows.filter((entry) => entry.id !== 'yaml')
      writeFileSync(inventoryPath, stringifyYaml(document), 'utf8')

      const broken = run()
      expect(broken.status).toBe(1)
      expect(broken.stderr?.toString()).toContain('derived production dependency yaml')
    } finally {
      rmSync(workspace, { recursive: true, force: true })
    }
  })
})
