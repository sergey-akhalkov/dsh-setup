import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  checkedTaskIds,
  isTaskChecked,
  resolveTaskSection,
  sectionCoverage,
  sectionRecordId,
  sectionSelectable,
  sectionSelector,
  taskIdOf,
  taskLanes,
} from '../src/host/tasks.ts'

const SECTIONS = `# Tasks

## 1. Compose the profile (lane 1, owns \`packages/plugin-workflows/**\`)

- [x] 1.1 First covered
- [x] 1.2 Second covered
- [ ] 1.3 Unchecked follow-up

## 2. Docs (lane 2, owns \`docs/**\`)

- [ ] 2.1 Doc task
`

const SECTION_PLAN_UNCHECKED = SECTIONS.replace('- [x] 1.2', '- [ ] 1.2')

describe('section selectors', () => {
  it('resolves the heading number, its wildcard form, and the title', () => {
    for (const selector of [
      '1',
      '1.x',
      '1.*',
      'Compose the profile (lane 1, owns `packages/plugin-workflows/**`)',
      sectionSelector('1'),
    ]) {
      const section = resolveTaskSection(SECTIONS, selector, 'auth')
      expect(section.key, selector).toBe('1')
      expect(
        section.covered.map((task) => task.text),
        selector,
      ).toEqual(['First covered', 'Second covered'])
      expect(
        section.unchecked.map((task) => task.text),
        selector,
      ).toEqual(['Unchecked follow-up'])
    }
    expect(sectionRecordId('1')).toMatch(/^[0-9a-f]{16}$/u)
  })

  it('keeps unnumbered headings distinct by their record id', () => {
    const plan = '# Tasks\n\n## Alpha lane\n\n- [x] 1.1 A\n\n## Beta lane\n\n- [x] 1.2 B\n'
    const alpha = resolveTaskSection(plan, sectionSelector('Alpha lane'), 'auth')
    const beta = resolveTaskSection(plan, sectionSelector('Beta lane'), 'auth')
    expect(alpha.title).toBe('Alpha lane')
    expect(beta.title).toBe('Beta lane')
    // A duplicate unnumbered heading is ambiguous and never selectable.
    const duplicate = '# Tasks\n\n## Same lane\n\n- [x] 1.1 A\n\n## Same lane\n\n- [x] 1.2 B\n'
    expect(sectionSelectable(duplicate, 'Same lane')).toBe(false)
  })

  it('resolves an advertised record id even when a heading text equals it', () => {
    const advertised = sectionSelector('Build')
    const plan = `# Tasks\n\n## Build\n\n- [x] 1.1 A\n\n## ${advertised}\n\n- [x] 1.2 B\n`
    const section = resolveTaskSection(plan, advertised, 'auth')
    expect(section.title).toBe('Build')
    // An unnumbered section's key is its title, so a rename is a new identity.
    expect(sectionRecordId('Storage')).not.toBe(sectionRecordId('Persistence'))
  })

  it('rejects an unknown section and a section with no checked task', () => {
    expect(() => resolveTaskSection(SECTIONS, '9', 'auth')).toThrow(
      /section "9" was not found in change "auth"; available sections/u,
    )
    expect(() => resolveTaskSection(SECTIONS, '2', 'auth')).toThrow(
      /section "2" in change "auth" has no checked task/u,
    )
  })

  it('keeps the submitted coverage and refuses a checked task that moved away', () => {
    const covered = resolveTaskSection(SECTIONS, '1', 'auth')
    const ids = covered.covered.map((task) => task.id)
    const kept = sectionCoverage(SECTIONS, '1', ids)
    expect('section' in kept).toBe(true)
    const unchecked = SECTION_PLAN_UNCHECKED
    const moved = sectionCoverage(unchecked, '1', ids)
    expect('error' in moved && moved.error).toMatch(/is not checked in section "1"/u)
  })
})

describe('task ids', () => {
  it('is checked only while the live task is checked', () => {
    const workspace = mkdtempSync(join(tmpdir(), 'dsh-task-'))
    const dir = join(workspace, 'openspec', 'changes', 'auth')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'tasks.md'), '- [x] 1.1 Done task\n- [ ] 1.2 Waiting task\n')
    expect(isTaskChecked(workspace, 'auth', taskIdOf('Done task'))).toBe(true)
    expect(isTaskChecked(workspace, 'auth', taskIdOf('Waiting task'))).toBe(false)
    rmSync(workspace, { recursive: true, force: true })
  })

  it('matches the delegation engine id and parses checked tasks in file order', () => {
    const expected = createHash('sha256').update('Implement the intake').digest('hex').slice(0, 16)
    expect(taskIdOf('Implement  the\nintake')).toBe(expected)
    const markdown = [
      '# Tasks',
      '',
      '- [x] 1.1 First  task',
      '- [ ] 1.2 Not done',
      '- [X] 2.3 Third',
    ].join('\n')
    expect(checkedTaskIds(markdown)).toEqual([taskIdOf('First task'), taskIdOf('Third')])
  })

  it('owns only paths inside an explicit ownership clause', () => {
    const version = taskLanes('# Tasks\n\n## 1. Version (owns `VERSION`)\n\n- [ ] 1.1 Bump it\n')
    expect(version[0]?.owned).toEqual(['VERSION'])
    const prose = taskLanes(
      '# Tasks\n\n## 1. Generate our own build ID (owns `BUILD_ID`, `src/build.ts`)\n\n- [ ] 1.1 Build\n',
    )
    expect(prose[0]?.owned).toEqual(['BUILD_ID', 'src/build.ts'])
    const packet = taskLanes(
      '# Tasks\n\n## 1. Encode `Packet` (owns `src/encode.ts`) for `Packet`\n\n- [ ] 1.1 Encode\n',
    )
    expect(packet[0]?.owned).toEqual(['src/encode.ts'])
    const disjoint = taskLanes(
      '# Tasks\n\n## 1. Encode our own `Packet` (owns `src/a.ts`)\n\n- [ ] 1.1 A\n\n## 2. Decode our own `Packet` (owns `docs/a.md`)\n\n- [ ] 2.1 B\n',
    )
    expect(disjoint.map((lane) => lane.owned)).toEqual([['src/a.ts'], ['docs/a.md']])
    // Trailing prose "our own releases" must not override the clause.
    const trailing = taskLanes(
      '# Tasks\n\n## 1. Generate build IDs (owns `BUILD_ID`, `src/build.ts`) for our own releases\n\n- [ ] 1.1 Build\n',
    )
    expect(trailing[0]?.owned).toEqual(['BUILD_ID', 'src/build.ts'])
    const trailingVerb = taskLanes(
      '# Tasks\n\n## 1. Generate build IDs (owns `BUILD_ID`, `src/build.ts`) for releases the team owns\n\n- [ ] 1.1 Build\n',
    )
    expect(trailingVerb[0]?.owned).toEqual(['BUILD_ID', 'src/build.ts'])
    const formerly = taskLanes(
      '# Tasks\n\n## 1. Generate build IDs (formerly owned by `BuildService`) (owns `BUILD_ID`, `src/build.ts`)\n\n- [ ] 1.1 Build\n',
    )
    expect(formerly[0]?.owned).toEqual(['BUILD_ID', 'src/build.ts'])
    const activeVoice = taskLanes(
      '# Tasks\n\n## 1. Generate build IDs (the old service formerly owned `BuildConfig`) (owns `BUILD_ID`, `src/build.ts`)\n\n- [ ] 1.1 Build\n',
    )
    expect(activeVoice[0]?.owned).toEqual(['BUILD_ID', 'src/build.ts'])
    const colon = taskLanes(
      '# Tasks\n\n## 1. Generate build IDs (owns: `BUILD_ID`, `src/build.ts`)\n\n- [ ] 1.1 Build\n',
    )
    expect(colon[0]?.owned).toEqual(['BUILD_ID', 'src/build.ts'])
    const bareFormerly = taskLanes(
      '# Tasks\n\n## 1. Generate build IDs (the old service formerly owned `BuildConfig`) — owns `BUILD_ID`, `src/build.ts`\n\n- [ ] 1.1 Build\n',
    )
    expect(bareFormerly[0]?.owned).toEqual(['BUILD_ID', 'src/build.ts'])
    const quotedKeyword = taskLanes(
      '# Tasks\n\n## 1. Update the `owns` field (write, owns `VERSION`)\n\n- [ ] 1.1 Bump\n',
    )
    expect(quotedKeyword[0]?.owned).toEqual(['VERSION'])
    const quotedThenBare = taskLanes(
      '# Tasks\n\n## 1. Update the `owns` field — owns `BUILD_ID`\n\n- [ ] 1.1 Bump\n',
    )
    expect(quotedThenBare[0]?.owned).toEqual(['BUILD_ID'])
    // A compound adjective "client-owned" is prose, not a declaration.
    const owned = taskLanes(
      '# Tasks\n\n## 1. Version (owned files: `VERSION`)\n\n- [ ] 1.1 Bump\n',
    )
    expect(owned[0]?.owned).toEqual(['VERSION'])
    const adjectival = taskLanes(
      '# Tasks\n\n## 1. Encode (our own `Packet`) in `src/a.ts`\n\n- [ ] 1.1 A\n\n## 2. Decode (our own `Packet`) in `src/b.ts`\n\n- [ ] 2.1 B\n',
    )
    expect(adjectival.map((lane) => lane.owned)).toEqual([['src/a.ts'], ['src/b.ts']])
    const compound = taskLanes(
      '# Tasks\n\n## 1. Encode the client-owned `Packet` in `src/a.ts`\n\n- [ ] 1.1 A\n\n## 2. Decode the client-owned `Packet` in `src/b.ts`\n\n- [ ] 2.1 B\n',
    )
    expect(compound.map((lane) => lane.owned)).toEqual([['src/a.ts'], ['src/b.ts']])
    // Without a declaration, a bare symbol stays prose and a pathlike token a path.
    const proseOnly = taskLanes(
      '# Tasks\n\n## 1. Encode our own `Packet` in `src/encode.ts`\n\n- [ ] 1.1 A\n\n## 2. Decode our own `Packet` in `src/ui.ts`\n\n- [ ] 2.1 B\n',
    )
    expect(proseOnly.map((lane) => lane.owned)).toEqual([['src/encode.ts'], ['src/ui.ts']])
  })

  it('accepts every ownership-clause form and rejects prose', () => {
    const cases: [string, string[]][] = [
      ['1. Engine (lane 1, owns `VERSION`, `build.ts`)', ['VERSION', 'build.ts']],
      ['1. Engine (lane 1, `mode: read`, owns `VERSION`)', ['VERSION']],
      ['1. Engine (`mode: read`, owns `VERSION`)', ['VERSION']],
      ['1. Engine (owning: `VERSION`)', ['VERSION']],
      ['1. Engine (owns files: `VERSION`, `build.ts`)', ['VERSION', 'build.ts']],
      ['1. Engine (serial, owns `VERSION`)', ['VERSION']],
      ['1. Engine (mode: write, owns `VERSION`)', ['VERSION']],
      ['1. Version (the old service: owns `BuildConfig`) — owns `VERSION`', ['VERSION']],
      ['1. Version (formerly owned `VERSION`)', []],
      ['1. Engine (previously, owns `VERSION`)', []],
      // A group opened inside a code span quotes the keyword: its fields stay prose.
      ['1. Code `the (owns ` X `FOO`) done', []],
      // A quoted `owns` field is never the clause.
      ['1. Update the `owns` field with `VERSION`', []],
      ['1. Document the `config: owns` field with `VERSION`', []],
      ['1. Keep the aria-owns `VERSION` field', []],
      // A bare clause needs a boundary: title start, dash, colon, or semicolon.
      ['Owns `VERSION`', ['VERSION']],
      ['1. Version: owns `VERSION`', ['VERSION']],
      ['1. Version; owns `VERSION`', ['VERSION']],
      ['1. Version - owns `VERSION`', ['VERSION']],
      ['1. Version — owned `VERSION`', ['VERSION']],
      ['1. Version: owning `VERSION`', ['VERSION']],
      ['1. Version — owns files: `VERSION`', ['VERSION']],
      // The bare list stops at the next parenthetical, not the next ")".
      ['1. Build — owns `VERSION` (see `BUILD_ID`)', ['VERSION']],
      ['1. Build — owns `VERSION` (notes) and `BUILD_ID`', ['VERSION']],
      // Plain whitespace before the verb is prose, not a clause.
      ['1. Version owns `VERSION`', []],
      ['1. Version owns files: `VERSION`', []],
      ['1. Version formerly owned `VERSION`', []],
      ['1. Version locally owned `VERSION`', []],
      ['1. Build IDs the team owns `VERSION`', []],
    ]
    for (const [line, owned] of cases) {
      expect(taskLanes(`# Tasks\n\n## ${line}\n\n- [ ] 1.1 T\n`)[0]?.owned, line).toEqual(owned)
    }
  })
})
