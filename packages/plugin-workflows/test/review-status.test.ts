import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type Definition, loadShippedDefinitions } from '../src/host/definitions.ts'
import { currentSpecDigest } from '../src/host/evidence.ts'
import {
  createSettledReviewCache,
  forgetDueReviews,
  live,
  MAX_RETAINED_REVIEWS,
  mergeSettledReviews,
  type ReviewDueEntry,
  type ReviewFeed,
  type ReviewLiveCandidate,
  type ReviewLiveEntry,
  type ReviewLiveSource,
  type ReviewSettledEntry,
  reconcileDueReviews,
  redactReviewLabel,
  retainDueReview,
  retainSettledReview,
  reviewStartCommand,
  reviewSummary,
  settled,
  settledFromRecords,
  summaries,
  uncoveredDueReviews,
} from '../src/host/review-status.ts'
import { createRun, type RunStep, type WorkflowRun } from '../src/host/runs.ts'
import { sectionRecordId } from '../src/host/tasks.ts'

/**
 * The review read model: the whole-spec record at its digest and the portable
 * task-review coverage the archive gate counts, plus the live projection of the
 * reviews the scheduler holds. Nothing here starts or observes a review.
 */

const TEMP_DIRECTORIES: string[] = []
const CHANGE = 'show-review-status'

afterEach(async () => {
  await Promise.all(
    TEMP_DIRECTORIES.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    }),
  )
})

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-review-status-'))
  TEMP_DIRECTORIES.push(directory)
  return directory
}

async function writeArtifact(workspace: string, path: string, text = 'artifact\n'): Promise<void> {
  const file = join(workspace, path)
  await mkdir(join(file, '..'), { recursive: true })
  await writeFile(file, text, 'utf8')
}

async function writeJson(workspace: string, path: string, value: unknown): Promise<void> {
  await writeArtifact(workspace, path, `${JSON.stringify(value, null, 2)}\n`)
}

/** The portable task id of one task's text, exactly as the gate parses it. */
function taskId(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16)
}

async function writeTasks(workspace: string, markdown: string): Promise<void> {
  await writeArtifact(workspace, `openspec/changes/${CHANGE}/tasks.md`, markdown)
}

/** A portable task-review PASS for one checked task. */
async function writeApproval(workspace: string, text: string, time = '2026-11-18T20:40:00.000Z') {
  await writeJson(workspace, `openspec/changes/${CHANGE}/reviews/${taskId(text)}.json`, {
    rule: 'task-review',
    change: CHANGE,
    scope: 'task',
    taskId: taskId(text),
    digest: 'c'.repeat(64),
    verdict: 'PASS',
    findings: [],
    target: { provider: 'codex-subagent', model: 'gpt-5.1-codex' },
    time,
  })
}

/** One whole-spec record at the given digest. */
/** The producer's run id shape, for fixtures that must survive the reader. */
function runIdFor(index: number): string {
  return `run-${index.toString(36)}-${index.toString(16).padStart(8, '0')}`
}

function recordValue(
  digest: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    rule: 'spec-review',
    change: CHANGE,
    phase: 'spec',
    scope: 'whole',
    verdict: 'PASS',
    digest,
    findings: [],
    reviewer: 'codex',
    target: { provider: 'codex-subagent', model: 'gpt-5.1-codex' },
    time: '2026-11-18T20:55:00.000Z',
    ...overrides,
  }
}

/** One whole-spec record at the given digest. */
async function writeRecord(
  workspace: string,
  digest: string,
  overrides: Record<string, unknown> = {},
): Promise<void> {
  await writeJson(
    workspace,
    `.dsh/workflows/records/spec-review/${CHANGE}/spec.json`,
    recordValue(digest, overrides),
  )
}

/** A change whose tasks file and whole-spec digest are current. */
async function currentChange(
  workspace: string,
  markdown = '- [x] 1.1 First task\n- [x] 1.2 Second task\n- [ ] 1.3 Pending task\n',
): Promise<string> {
  await writeArtifact(workspace, `openspec/changes/${CHANGE}/proposal.md`, '# Proposal\n')
  await writeArtifact(workspace, `openspec/changes/${CHANGE}/design.md`, '# Design\n')
  await writeTasks(workspace, markdown)
  const digest = (await currentSpecDigest(workspace, CHANGE)) as string
  await writeRecord(workspace, digest)
  return digest
}

describe('review summaries', () => {
  it('reports a current PASS and the checked tasks with a portable PASS', async () => {
    const workspace = await tempWorkspace()
    await currentChange(workspace)
    await writeApproval(workspace, 'First task')
    const summary = await reviewSummary(workspace, CHANGE)
    expect(summary?.spec).toMatchObject({
      verdict: 'PASS',
      current: true,
      findings: 0,
      reviewer: 'codex',
      model: 'gpt-5.1-codex',
    })
    expect(summary?.tasks).toMatchObject({ checked: 2, passed: 1, missing: ['1.2'] })
    // The newest matching approval time is the task unit's timestamp.
    expect(summary?.tasks?.at).toBe('2026-11-18T20:40:00.000Z')
  })

  it('counts a valid approval that is only in the working tree', async () => {
    const workspace = await tempWorkspace()
    await currentChange(workspace)
    // Never committed: the fixture writes the file directly, and the summary
    // counts it exactly as the archive gate reads the working tree.
    await writeApproval(workspace, 'First task')
    await writeApproval(workspace, 'Second task')
    const summary = await reviewSummary(workspace, CHANGE)
    expect(summary?.tasks).toMatchObject({ checked: 2, passed: 2, missing: [] })
  })

  it('marks a PASS outdated after the artifacts changed', async () => {
    const workspace = await tempWorkspace()
    const digest = await currentChange(workspace)
    await writeArtifact(
      workspace,
      `openspec/changes/${CHANGE}/proposal.md`,
      '# Proposal\n\nEdited.\n',
    )
    const summary = await reviewSummary(workspace, CHANGE)
    expect(summary?.spec).toMatchObject({ verdict: 'PASS', current: false })
    expect(digest).not.toBe(await currentSpecDigest(workspace, CHANGE))
  })

  it('reports findings at the current digest', async () => {
    const workspace = await tempWorkspace()
    const digest = await currentChange(workspace)
    await writeRecord(workspace, digest, {
      verdict: 'FINDINGS',
      findings: [{ severity: 'P1', title: 'A gap', evidence: 'x', fix: 'y' }],
    })
    const summary = await reviewSummary(workspace, CHANGE)
    expect(summary?.spec).toMatchObject({ verdict: 'FINDINGS', current: true, findings: 1 })
  })

  it('reports an engine error record', async () => {
    const workspace = await tempWorkspace()
    const digest = await currentChange(workspace)
    await writeRecord(workspace, digest, { verdict: 'ERROR', error: 'provider did not start' })
    const summary = await reviewSummary(workspace, CHANGE)
    expect(summary?.spec?.verdict).toBe('ERROR')
  })

  it('reads a missing local record as no spec verdict', async () => {
    const workspace = await tempWorkspace()
    await writeArtifact(workspace, `openspec/changes/${CHANGE}/proposal.md`, '# Proposal\n')
    await writeTasks(workspace, '- [x] 1.1 Only task\n')
    const summary = await reviewSummary(workspace, CHANGE)
    expect(summary?.spec).toBeNull()
    expect(summary?.tasks).toMatchObject({ checked: 1, passed: 0, missing: ['1.1'] })
  })

  it('leaves the task unit null when tasks.md is missing or unreadable', async () => {
    const workspace = await tempWorkspace()
    await writeArtifact(workspace, `openspec/changes/${CHANGE}/proposal.md`, '# Proposal\n')
    expect((await reviewSummary(workspace, CHANGE))?.tasks).toBeNull()
    const directory = join(workspace, `openspec/changes/${CHANGE}/tasks.md`)
    await mkdir(directory, { recursive: true })
    expect((await reviewSummary(workspace, CHANGE))?.tasks).toBeNull()
  })

  it('counts an unparseable checked line and names its raw text', async () => {
    const workspace = await tempWorkspace()
    await currentChange(workspace, '- [x] 1.1 First task\n- [x] not a numbered task\n')
    const summary = await reviewSummary(workspace, CHANGE)
    expect(summary?.tasks).toMatchObject({
      checked: 2,
      passed: 0,
      missing: ['1.1', '- [x] not a numbered task'],
    })
  })

  it('omits a change whose directory does not exist', async () => {
    const workspace = await tempWorkspace()
    await currentChange(workspace)
    expect(await summaries(workspace, [CHANGE, 'ghost-change', 'Not A Name'])).toEqual({
      [CHANGE]: expect.objectContaining({ tasks: expect.objectContaining({ checked: 2 }) }),
    })
  })

  it('reads a record up to the publisher bound and rejects one above it', async () => {
    const workspace = await tempWorkspace()
    const digest = await currentChange(workspace)
    const record = `.dsh/workflows/records/spec-review/${CHANGE}/spec.json`
    // A published record above the ordinary 256 KiB evidence bound is still
    // readable status evidence.
    await writeJson(workspace, record, {
      ...recordValue(digest),
      pad: 'x'.repeat(300 * 1024),
    })
    expect((await reviewSummary(workspace, CHANGE))?.spec).toMatchObject({ verdict: 'PASS' })
    // Above the publisher's own bound it is not a publication.
    await writeJson(workspace, record, {
      ...recordValue(digest),
      pad: 'x'.repeat(5 * 1024 * 1024),
    })
    expect((await reviewSummary(workspace, CHANGE))?.spec).toBeNull()

    const outside = await tempWorkspace()
    await writeJson(outside, 'spec.json', recordValue(digest))
    try {
      await rm(join(workspace, record))
      await symlink(join(outside, 'spec.json'), join(workspace, record), 'file')
    } catch (error) {
      // Creating a file symlink needs developer mode on Windows; skip only the
      // host that cannot express the attack.
      if (['EPERM', 'EACCES', 'ENOSYS'].includes((error as NodeJS.ErrnoException).code ?? '')) {
        return
      }
      throw error
    }
    expect((await reviewSummary(workspace, CHANGE))?.spec).toBeNull()
  })

  it('keeps the spec state when the digest read fails on an existing change', async () => {
    const workspace = await tempWorkspace()
    await currentChange(workspace)
    // Model the digest read failing, for example an EACCES while hashing
    // tasks.md: the change still exists, so its record is reported with
    // `current` false and the unreadable task unit is omitted.
    await rm(join(workspace, `openspec/changes/${CHANGE}/tasks.md`))
    await mkdir(join(workspace, `openspec/changes/${CHANGE}/tasks.md`), { recursive: true })
    const summary = await reviewSummary(workspace, CHANGE, async () => undefined)
    expect(summary?.spec).toMatchObject({ verdict: 'PASS', current: false })
    expect(summary?.tasks).toBeNull()
  })

  it('omits a change directory that resolves outside the workspace', async () => {
    const workspace = await tempWorkspace()
    const outside = await tempWorkspace()
    await writeArtifact(outside, 'tasks.md', '- [x] 1.1 Outside task\n')
    await mkdir(join(workspace, 'openspec', 'changes'), { recursive: true })
    await symlink(
      outside,
      join(workspace, 'openspec', 'changes', CHANGE),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    expect(await reviewSummary(workspace, CHANGE)).toBeUndefined()
    expect(await summaries(workspace, [CHANGE])).toEqual({})
  })
})

const shipped = loadShippedDefinitions()

function definitionOf(id: string): Definition {
  const definition = shipped.find((entry) => entry.id === id)
  if (definition === undefined) throw new Error(`the shipped definition "${id}" is missing`)
  return definition
}

/** One pending review run of a shipped review definition. */
function reviewRun(input: {
  readonly definition: string
  readonly session?: string
  readonly change?: string
  readonly context?: Readonly<Record<string, unknown>>
  readonly now?: number
}): WorkflowRun {
  const definition = definitionOf(input.definition)
  return createRun({
    definition: definition.id,
    trigger: definition.trigger.kind,
    session: input.session ?? 'session-1',
    workspace: '/workspace',
    context: { name: input.change ?? CHANGE, ...input.context },
    steps: definition.steps.map((step) => step.id),
    now: input.now ?? 1_762_500_000_000,
  })
}

/** The same run with one step's attempt facts stamped, as an advance would. */
function withStep(run: WorkflowRun, patch: Partial<RunStep>): WorkflowRun {
  return { ...run, steps: run.steps.map((step) => ({ ...step, ...patch })) }
}

function candidate(
  run: WorkflowRun,
  liveness: ReviewLiveCandidate['liveness'],
  starting = false,
): ReviewLiveCandidate {
  return { run, liveness, starting }
}

function source(
  candidates: ReviewLiveCandidate[],
  definitions: readonly Definition[] = shipped,
  previewFor?: (runId: string) => string | undefined,
): ReviewLiveSource {
  return {
    candidatesFor: () => candidates,
    definitionsFor: () => definitions,
    ...(previewFor === undefined ? {} : { previewFor }),
  }
}

describe('live reviews', () => {
  it('maps starting, live, and waiting reviews and excludes an orphaned run', () => {
    const liveSpec = withStep(reviewRun({ definition: 'spec-review', session: 'session-2' }), {
      attempts: 2,
      requestedAt: 1_762_500_000_000,
    })
    const starting = reviewRun({ definition: 'integration-review', session: 'session-3' })
    const waiting = withStep(
      reviewRun({
        definition: 'task-review',
        context: { sectionTitle: '2. Live surface', section: '2', taskId: 'a'.repeat(16) },
      }),
      { requestedAt: 1_762_500_010_000 },
    )
    const orphan = reviewRun({ definition: 'spec-review', session: 'session-4' })
    const entries: ReviewLiveEntry[] = live(
      '/workspace',
      source([
        candidate(liveSpec, { state: 'live', attempt: 2 }),
        candidate(starting, { state: 'live' }, true),
        candidate(waiting, { state: 'waiting', waitingOn: 'run-live' }),
        candidate(orphan, { state: 'orphaned', reason: 'the host restarted' }),
      ]),
    )
    // A running review sorts before its waiter, so a first-entry lookup spins.
    expect(entries.map((entry) => [entry.definition, entry.state])).toEqual([
      ['spec-review', 'live'],
      ['integration-review', 'starting'],
      ['task-review', 'waiting'],
    ])
    expect(entries[0]).toEqual({
      session: 'session-2',
      runId: liveSpec.id,
      change: CHANGE,
      definition: 'spec-review',
      store: 'spec-review',
      unit: 'spec',
      title: 'Whole-spec review',
      state: 'live',
      attempt: 2,
      since: new Date(1_762_500_000_000).toISOString(),
    })
    expect(entries[1]).toMatchObject({ unit: 'integration', attempt: 1 })
    expect(entries[2]).toMatchObject({
      session: 'session-1',
      unit: 'tasks',
      label: '2. Live surface',
      state: 'waiting',
      since: new Date(1_762_500_000_000).toISOString(),
    })
  })

  it('carries the bound digests its attempt recorded', () => {
    const run = reviewRun({ definition: 'integration-review' })
    const entries = live('/workspace', {
      candidatesFor: () => [candidate(run, { state: 'live', attempt: 1 })],
      definitionsFor: () => shipped,
      digestFor: () => 'a'.repeat(64),
      scopeDigestFor: () => 'b'.repeat(64),
    })
    expect(entries[0]).toMatchObject({
      unit: 'integration',
      digest: 'a'.repeat(64),
      scopeDigest: 'b'.repeat(64),
    })
  })

  it('carries a distinct durable run id for each section review of one change', () => {
    // Two task-section reviews of one change share change, definition, and
    // unit; only the run id tells their settlements apart.
    const first = reviewRun({
      definition: 'task-review',
      context: { sectionTitle: '1. First lane', section: '1', taskId: 'c'.repeat(16) },
      now: 1_762_500_000_000,
    })
    const second = reviewRun({
      definition: 'task-review',
      context: { sectionTitle: '2. Second lane', section: '2', taskId: 'd'.repeat(16) },
      now: 1_762_500_001_000,
    })
    const entries = live(
      '/workspace',
      source([
        candidate(first, { state: 'live', attempt: 1 }),
        candidate(second, { state: 'live', attempt: 1 }),
      ]),
    )
    expect(
      entries.map((entry) => [entry.definition, entry.unit, entry.label, entry.runId]),
    ).toEqual([
      ['task-review', 'tasks', '1. First lane', first.id],
      ['task-review', 'tasks', '2. Second lane', second.id],
    ])
    expect(first.id).not.toBe(second.id)
  })

  it('bounds the section label and omits a non-change context', () => {
    const longTitle = reviewRun({
      definition: 'task-review',
      context: { sectionTitle: `1. ${'x'.repeat(200)}`, section: '1', taskId: 'b'.repeat(16) },
    })
    const noChange = reviewRun({
      definition: 'spec-review',
      change: '../outside',
      context: {},
    })
    const entries = live(
      '/workspace',
      source([
        candidate(longTitle, { state: 'live', attempt: 1 }),
        candidate(noChange, { state: 'live', attempt: 1 }),
      ]),
    )
    expect(entries).toHaveLength(1)
    expect(entries[0]?.label).toHaveLength(80)
    expect(entries[0]?.label?.startsWith('1. xxx')).toBe(true)
  })

  it('names an individual task review and redacts workspace paths from labels', async () => {
    const workspace = await tempWorkspace()
    await writeTasks(workspace, '- [x] 1.1 First task\n- [x] 1.2 Second task\n')
    // An individual task run records only its id; the projection resolves the
    // number and text so the card can name the task.
    const individual = reviewRun({
      definition: 'task-review',
      context: { taskId: taskId('Second task') },
    })
    const [taskEntry] = live(
      workspace,
      source([candidate(individual, { state: 'live', attempt: 1 })]),
    )
    expect(taskEntry?.label).toBe('1.2 Second task')

    // A section heading can contain the absolute workspace path; the wire label
    // must not carry it.
    const pathTitle = `2. ${workspace} section`
    const withPath = reviewRun({
      definition: 'task-review',
      context: { sectionTitle: pathTitle, section: '2', taskId: taskId('First task') },
    })
    const [sectionEntry] = live(
      workspace,
      source([candidate(withPath, { state: 'live', attempt: 1 })]),
    )
    expect(sectionEntry?.label).toContain('[path]')
    expect(sectionEntry?.label).not.toContain(workspace)
  })

  it('redacts a credential before the label cap', () => {
    const label = redactReviewLabel(`1. ${'x'.repeat(50)} token="${'S'.repeat(40)}"`, '/workspace')
    expect(label).toContain('[secret]')
    expect(label).not.toContain('S'.repeat(8))
    expect((label ?? '').length).toBeLessThanOrEqual(80)
  })

  it('reports nothing when no run is pending', () => {
    expect(live('/workspace', source([]))).toEqual([])
  })

  it('names an individual task review and redacts a workspace path from a label', async () => {
    const workspace = await tempWorkspace()
    await writeArtifact(workspace, `openspec/changes/${CHANGE}/proposal.md`, '# Proposal\n')
    await writeTasks(workspace, '- [x] 1.1 Only task\n')
    const id = taskId('Only task')
    const individual = reviewRun({ definition: 'task-review', context: { taskId: id } })
    const named = live(workspace, source([candidate(individual, { state: 'live', attempt: 1 })]))
    expect(named[0]?.label).toBe('1.1 Only task')
    // A section title that embeds the workspace must not leak the path.
    const leaky = reviewRun({
      definition: 'task-review',
      context: { sectionTitle: `1. ${workspace}/docs`, section: '1', taskId: id },
    })
    const redacted = live(workspace, source([candidate(leaky, { state: 'live', attempt: 1 })]))
    expect(redacted[0]?.label).not.toContain(workspace)
    expect(redacted[0]?.label).toContain('[path]')
  })

  it('carries the running attempt preview bounded and redacted, never the waiter preview', () => {
    const running = reviewRun({ definition: 'spec-review', session: 'session-2' })
    const waiting = reviewRun({ definition: 'task-review' })
    const preview = `${'x'.repeat(2_500)} ${'/workspace'} authorization: secret`
    const entries = live(
      '/workspace',
      source(
        [
          candidate(running, { state: 'live', attempt: 1 }),
          candidate(waiting, { state: 'waiting', waitingOn: running.id }),
        ],
        shipped,
        (runId) => (runId === running.id ? preview : undefined),
      ),
    )
    const liveEntry = entries.find((entry) => entry.runId === running.id)
    expect(liveEntry?.prompt).toBeDefined()
    expect(liveEntry?.prompt?.length).toBeLessThanOrEqual(2_000)
    expect(liveEntry?.prompt).not.toContain('/workspace')
    expect(liveEntry?.prompt).not.toContain('authorization: secret')
    // A waiting row has no attempt of its own, so the covering run's preview is
    // never attached to it.
    const waitingEntry = entries.find((entry) => entry.runId === waiting.id)
    expect(waitingEntry?.state).toBe('waiting')
    expect(waitingEntry).not.toHaveProperty('prompt')
  })
})

describe('settled reviews', () => {
  it('builds the retained row from the settlement facts without a prompt preview', () => {
    const run = reviewRun({ definition: 'task-review', context: { taskId: taskId('First task') } })
    const entry = settled(
      '/workspace',
      {
        run,
        verdict: 'FINDINGS',
        findings: 2,
        classes: [
          { class: 'state-persistence', count: 2 },
          { class: 'api-contract', count: 1 },
        ],
        attempt: 2,
        digest: 'a'.repeat(64),
        scopeDigest: 'b'.repeat(64),
        settledAt: 1_762_500_100_000,
      },
      shipped,
    )
    expect(entry).toMatchObject({
      session: 'session-1',
      runId: run.id,
      change: CHANGE,
      definition: 'task-review',
      unit: 'tasks',
      title: 'Task review',
      state: 'settled',
      verdict: 'FINDINGS',
      findings: 2,
      attempt: 2,
      digest: 'a'.repeat(64),
      scopeDigest: 'b'.repeat(64),
      since: new Date(1_762_500_000_000).toISOString(),
      settledAt: new Date(1_762_500_100_000).toISOString(),
    })
    expect(entry?.classes).toHaveLength(2)
    // The preview window closes with the review.
    expect(entry).not.toHaveProperty('prompt')
  })

  it('omits a run without a change context or review definition', () => {
    const outside = reviewRun({ definition: 'spec-review', change: '../outside', context: {} })
    expect(
      settled(
        '/workspace',
        {
          run: outside,
          verdict: 'PASS',
          findings: 0,
          classes: [],
          attempt: 1,
          settledAt: 1_762_500_100_000,
        },
        shipped,
      ),
    ).toBeUndefined()
    const inProcess = reviewRun({ definition: 'spec-review' })
    expect(
      settled(
        '/workspace',
        {
          run: inProcess,
          verdict: 'PASS',
          findings: 0,
          classes: [],
          attempt: 1,
          settledAt: 1_762_500_100_000,
        },
        [],
      ),
    ).toBeUndefined()
    const unnamed = reviewRun({ definition: 'spec-review', change: '', context: {} })
    expect(
      settled(
        '/workspace',
        {
          run: unnamed,
          verdict: 'PASS',
          findings: 0,
          classes: [],
          attempt: 1,
          settledAt: 1_762_500_100_000,
        },
        shipped,
      ),
    ).toBeUndefined()
  })
})

describe('durable settled reviews', () => {
  it('reads historical records newest-first and bounds the tail', async () => {
    const workspace = await tempWorkspace()
    const write = async (index: number): Promise<void> => {
      const change = `change-${String(index)}`
      await writeJson(workspace, `.dsh/workflows/records/spec-review/${change}/spec.json`, {
        definition: 'spec-review',
        rule: 'spec-review',
        change,
        phase: 'spec',
        scope: 'whole',
        verdict: index % 2 === 0 ? 'PASS' : 'FINDINGS',
        findings:
          index % 2 === 0
            ? []
            : [
                {
                  severity: 'P1',
                  class: 'missing-test',
                  title: 'A finding',
                  evidence: 'evidence',
                  fix: 'fix',
                },
              ],
        digest: 'd'.repeat(64),
        session: 'session-1',
        runId: runIdFor(index),
        time: new Date(1_762_500_000_000 + index * 1_000).toISOString(),
      })
    }
    await Promise.all(Array.from({ length: MAX_RETAINED_REVIEWS + 5 }, (_, index) => write(index)))
    const entries = await settledFromRecords(workspace, shipped)
    expect(entries).toHaveLength(MAX_RETAINED_REVIEWS)
    expect(entries[0]?.runId).toBe(runIdFor(MAX_RETAINED_REVIEWS + 4))
    expect(entries.at(-1)?.runId).toBe(runIdFor(5))
    expect(entries[0]).toMatchObject({
      session: 'session-1',
      definition: 'spec-review',
      unit: 'spec',
      title: 'Whole-spec review',
      state: 'settled',
      verdict: 'PASS',
    })
    expect(entries.some((entry) => entry.verdict === 'FINDINGS')).toBe(true)
  }, 60_000)

  it('skips a record without a change name and never carries a prompt', async () => {
    const workspace = await tempWorkspace()
    await writeJson(workspace, '.dsh/workflows/records/spec-review/missing-name/spec.json', {
      definition: 'spec-review',
      rule: 'spec-review',
      phase: 'spec',
      scope: 'whole',
      verdict: 'ERROR',
      findings: [],
      digest: 'e'.repeat(64),
      runId: 'run-nameless-00000001',
      time: '2026-11-18T20:56:00.000Z',
      prompt: 'must not be retained',
    })
    const entries = await settledFromRecords(workspace, shipped)
    expect(entries).toEqual([])
  })

  it('merges the host tail with durable rows once per run id, newest settlement first', () => {
    const make = (runId: string, settledAt: string): ReviewSettledEntry => ({
      session: 'session-1',
      runId,
      change: CHANGE,
      definition: 'spec-review',
      unit: 'spec',
      title: 'Whole-spec review',
      state: 'settled',
      attempt: 1,
      since: settledAt,
      verdict: 'PASS',
      findings: 0,
      classes: [],
      settledAt,
    })
    const merged = mergeSettledReviews(
      [make('run-a', '2026-11-18T20:56:00.000Z')],
      [make('run-a', '2026-11-18T20:56:00.000Z'), make('run-b', '2026-11-18T20:57:00.000Z')],
    )
    expect(merged.map((entry) => entry.runId)).toEqual(['run-b', 'run-a'])
  })
})

describe('retained review selection and disk safety', () => {
  function row(runId: string, overrides: Partial<ReviewSettledEntry> = {}): ReviewSettledEntry {
    return {
      session: 'session-1',
      runId,
      change: CHANGE,
      definition: 'spec-review',
      unit: 'spec',
      title: 'Whole-spec review',
      state: 'settled',
      attempt: 1,
      since: '2026-11-18T20:00:00.000Z',
      verdict: 'PASS',
      findings: 0,
      classes: [],
      settledAt: '2026-11-18T20:00:00.000Z',
      ...overrides,
    }
  }

  it('selects the retained tail by settlement time, not run start', () => {
    const late = row('run-late', {
      since: '2026-11-18T18:00:00.000Z',
      settledAt: '2026-11-18T22:00:00.000Z',
    })
    const laterStarted = row('run-later-started', {
      since: '2026-11-18T21:00:00.000Z',
      settledAt: '2026-11-18T21:30:00.000Z',
    })
    expect(retainSettledReview([laterStarted], late, 2).map((entry) => entry.runId)).toEqual([
      'run-late',
      'run-later-started',
    ])
    // The cap keeps the newest settlement, even though it started first.
    expect(retainSettledReview([late], laterStarted, 1).map((entry) => entry.runId)).toEqual([
      'run-late',
    ])
  })

  it('hides a discarded run from a scan already in flight', async () => {
    let release: ((entries: readonly ReviewSettledEntry[]) => void) | undefined
    const cache = createSettledReviewCache({
      read: () =>
        new Promise<readonly ReviewSettledEntry[]>((resolve) => {
          release = resolve
        }),
      now: () => 0,
    })
    const pending = cache.entriesFor('/workspace', shipped)
    cache.discard('run-discarded')
    release?.([row('run-discarded'), row('run-kept')])
    const entries = await pending
    expect(entries.map((entry) => entry.runId)).toEqual(['run-kept'])
    // The warm cache serves the filtered result, never the discarded PASS.
    const warm = await cache.entriesFor('/workspace', shipped)
    expect(warm.map((entry) => entry.runId)).toEqual(['run-kept'])
  })

  it('drops a discarded run from a warm cache without rescanning', async () => {
    let reads = 0
    const cache = createSettledReviewCache({
      read: async () => {
        reads += 1
        return [row('run-a'), row('run-b')]
      },
      now: () => 0,
    })
    await cache.entriesFor('/workspace', shipped)
    cache.discard('run-a')
    const entries = await cache.entriesFor('/workspace', shipped)
    expect(entries.map((entry) => entry.runId)).toEqual(['run-b'])
    expect(reads).toBe(1)
  })

  it('restores only the latest record of one unit after a restart', async () => {
    const workspace = await tempWorkspace()
    const path = '.dsh/workflows/records/spec-review/auth/spec.json'
    await writeJson(workspace, path, {
      definition: 'spec-review',
      rule: 'spec-review',
      change: 'auth',
      phase: 'spec',
      scope: 'whole',
      verdict: 'FINDINGS',
      findings: [{ severity: 'P1', class: 'missing-test', title: 't', evidence: 'e', fix: 'f' }],
      digest: 'a'.repeat(64),
      session: 'session-1',
      runId: 'run-first-00000001',
      time: '2026-11-18T20:00:00.000Z',
    })
    await writeJson(workspace, path, {
      definition: 'spec-review',
      rule: 'spec-review',
      change: 'auth',
      phase: 'spec',
      scope: 'whole',
      verdict: 'PASS',
      findings: [],
      digest: 'b'.repeat(64),
      session: 'session-1',
      runId: 'run-second-00000002',
      time: '2026-11-18T21:00:00.000Z',
    })
    const entries = await settledFromRecords(workspace, shipped)
    expect(entries.map((entry) => entry.runId)).toEqual(['run-second-00000002'])
    expect(entries[0]?.verdict).toBe('PASS')
  })

  it('keeps valid history beside a malformed record', async () => {
    const workspace = await tempWorkspace()
    await writeJson(
      workspace,
      '.dsh/workflows/records/spec-review/valid/spec.json',
      recordValue('c'.repeat(64), {
        change: 'valid',
        runId: 'run-valid-00000001',
        session: 'session-1',
        time: '2026-11-18T21:00:00.000Z',
      }),
    )
    // A null finding would throw the class summary; the file is skipped.
    await writeJson(workspace, '.dsh/workflows/records/spec-review/bad/spec.json', {
      ...recordValue('d'.repeat(64), { change: 'bad', runId: 'run-bad-00000002' }),
      findings: [null],
    })
    await writeArtifact(workspace, '.dsh/workflows/records/spec-review/broken/spec.json', '{')
    // A supplied run id with whitespace is malformed; only the valid row stays.
    await writeJson(
      workspace,
      '.dsh/workflows/records/spec-review/spaced/spec.json',
      recordValue('e'.repeat(64), {
        change: 'spaced',
        runId: 'invalid run',
        session: 'session-1',
      }),
    )
    // A single-word run id passes the old shape but is not the producer's.
    await writeJson(
      workspace,
      '.dsh/workflows/records/spec-review/word-run/spec.json',
      recordValue('f'.repeat(64), {
        change: 'word-run',
        runId: 'run-badword',
        session: 'session-1',
      }),
    )
    // A session with punctuation passes the generic identity check but not the
    // producer's session guard.
    await writeJson(
      workspace,
      '.dsh/workflows/records/spec-review/punct-session/spec.json',
      recordValue('0'.repeat(64), {
        change: 'punct-session',
        runId: 'run-punct-00000001',
        session: 'session:1',
      }),
    )
    // A non-string supplied session is invalid, not an absent one.
    await writeJson(
      workspace,
      '.dsh/workflows/records/spec-review/numeric-session/spec.json',
      recordValue('1'.repeat(64), {
        change: 'numeric-session',
        runId: 'run-numsession-00000001',
        session: 42,
      }),
    )
    // A supplied non-string definition, a blank session, and a non-string
    // settledAt are invalid, not legacy omissions.
    for (const [change, runId, values] of [
      ['numeric-definition', 'run-numdef-00000001', { definition: 42 }],
      ['blank-session', 'run-blanksess-00000002', { session: '  ' }],
      [
        'numeric-settled',
        'run-numsettled-00000003',
        { settledAt: 42, time: '2026-11-18T21:00:00.000Z' },
      ],
    ] as const) {
      await writeJson(
        workspace,
        `.dsh/workflows/records/spec-review/${change}/spec.json`,
        recordValue('2'.repeat(64), { change, runId, session: 'session-1', ...values }),
      )
    }
    const entries = await settledFromRecords(workspace, shipped)
    expect(entries.map((entry) => entry.runId)).toEqual(['run-valid-00000001'])
  })

  it('skips a disk record whose identity looks like a path', async () => {
    const workspace = await tempWorkspace()
    const pathShaped = join(workspace, 'secret', 'run.json')
    for (const [change, identity] of [
      ['path-run', { runId: pathShaped }],
      ['path-session', { session: pathShaped }],
      ['path-definition', { definition: pathShaped }],
      ['space-definition', { definition: 'task review' }],
    ] as const) {
      await writeJson(
        workspace,
        `.dsh/workflows/records/spec-review/${change}/spec.json`,
        recordValue(
          'e'.repeat(64),
          Object.assign(
            {
              change,
              runId: 'run-fixture-00000000',
              session: 'session-1',
              time: '2026-11-18T21:00:00.000Z',
            },
            identity,
          ),
        ),
      )
    }
    await writeJson(
      workspace,
      '.dsh/workflows/records/spec-review/valid/spec.json',
      recordValue('f'.repeat(64), {
        change: 'valid',
        runId: 'run-valid-00000001',
        session: 'session-1',
        time: '2026-11-18T21:00:00.000Z',
      }),
    )
    const entries = await settledFromRecords(workspace, shipped)
    expect(entries.map((entry) => entry.runId)).toEqual(['run-valid-00000001'])
    expect(JSON.stringify(entries)).not.toContain('secret')
  })

  it('drops a disk-derived task id that is not the producer hash', async () => {
    const workspace = await tempWorkspace()
    const pathShaped = join(workspace, 'secret', 'taskid')
    await writeJson(
      workspace,
      '.dsh/workflows/records/task-review/path-task/tasks/bad.json',
      recordValue('a'.repeat(64), {
        change: 'path-task',
        runId: 'run-task-00000001',
        session: 'session-1',
        scope: 'task',
        taskId: pathShaped,
        time: '2026-11-18T21:00:00.000Z',
      }),
    )
    await writeJson(
      workspace,
      '.dsh/workflows/records/task-review/valid-task/tasks/good.json',
      recordValue('b'.repeat(64), {
        change: 'valid-task',
        runId: 'run-valid-00000001',
        session: 'session-1',
        scope: 'task',
        taskId: 'a'.repeat(16),
        time: '2026-11-18T21:00:00.000Z',
      }),
    )
    // A supplied numeric or blank task id is invalid, not an omitted field.
    for (const [change, runId, taskId] of [
      ['numeric-task', 'run-tasknum-00000002', 42],
      ['blank-task', 'run-taskblank-00000003', ''],
    ] as const) {
      await writeJson(
        workspace,
        `.dsh/workflows/records/task-review/${change}/tasks/x.json`,
        recordValue('c'.repeat(64), {
          change,
          runId,
          session: 'session-1',
          scope: 'task',
          taskId,
          time: '2026-11-18T21:00:00.000Z',
        }),
      )
    }
    const entries = await settledFromRecords(workspace, shipped)
    expect(entries.map((entry) => entry.runId)).toEqual(['run-valid-00000001'])
    expect(entries[0]?.unitKey).toBe(`task:${'a'.repeat(16)}`)
    expect(JSON.stringify(entries)).not.toContain('secret')
  })

  it('skips a settlement timestamp the producer cannot write', async () => {
    const workspace = await tempWorkspace()
    const pathShaped = join(workspace, 'secret')
    await writeJson(
      workspace,
      '.dsh/workflows/records/spec-review/date-path/spec.json',
      recordValue('c'.repeat(64), {
        change: 'date-path',
        runId: 'run-date-00000001',
        session: 'session-1',
        time: `2026-11-18T21:00:00.000Z (${pathShaped})`,
      }),
    )
    const entries = await settledFromRecords(workspace, shipped)
    expect(entries).toEqual([])
    expect(JSON.stringify(entries)).not.toContain('secret')
  })

  it('restores the run start time for panel order', async () => {
    const workspace = await tempWorkspace()
    const startA = Date.parse('2026-11-18T20:00:00.000Z')
    const startB = Date.parse('2026-11-18T20:10:00.000Z')
    const runA = 'run-aaaaaa-11111111'
    const runB = 'run-bbbbbb-22222222'
    await writeJson(workspace, `.dsh/workflows/runs/${runA}.json`, {
      v: 1,
      id: runA,
      createdAt: startA,
    })
    await writeJson(workspace, `.dsh/workflows/runs/${runB}.json`, {
      v: 1,
      id: runB,
      createdAt: startB,
    })
    // A starts first but finishes last; B finishes first.
    await writeJson(
      workspace,
      '.dsh/workflows/records/spec-review/change-a/spec.json',
      recordValue('a'.repeat(64), {
        change: 'change-a',
        runId: runA,
        session: 'session-1',
        time: '2026-11-18T21:00:00.000Z',
      }),
    )
    await writeJson(
      workspace,
      '.dsh/workflows/records/spec-review/change-b/spec.json',
      recordValue('b'.repeat(64), {
        change: 'change-b',
        runId: runB,
        session: 'session-1',
        time: '2026-11-18T20:30:00.000Z',
      }),
    )
    const entries = await settledFromRecords(workspace, shipped)
    // The retained tail is selected by settlement time: A (21:00) first.
    expect(entries.map((entry) => entry.runId)).toEqual([runA, runB])
    // The panel order uses the recovered start time: A started before B.
    expect(entries.map((entry) => entry.since)).toEqual([
      new Date(startA).toISOString(),
      new Date(startB).toISOString(),
    ])
  })

  it('restores both review phases of one run with their own unit and verdict', async () => {
    const workspace = await tempWorkspace()
    const runId = 'run-phases-0a1b2c0d'
    await writeJson(
      workspace,
      '.dsh/workflows/records/spec-review/change-a/spec.json',
      recordValue('a'.repeat(64), {
        change: 'change-a',
        runId,
        phase: 'spec',
        verdict: 'PASS',
        session: 'session-1',
        settledAt: '2026-11-18T22:00:00.000Z',
      }),
    )
    await writeJson(
      workspace,
      '.dsh/workflows/records/integration-review/change-a/integration.json',
      recordValue('b'.repeat(64), {
        definition: 'integration-review',
        rule: 'integration-review',
        change: 'change-a',
        runId,
        phase: 'integration',
        verdict: 'FINDINGS',
        session: 'session-1',
        findings: [{ severity: 'P1', class: 'missing-test', title: 't', evidence: 'e', fix: 'f' }],
        settledAt: '2026-11-18T21:00:00.000Z',
      }),
    )
    const entries = await settledFromRecords(workspace, shipped)
    expect(entries.map((entry) => [entry.runId, entry.unit, entry.verdict])).toEqual([
      [runId, 'spec', 'PASS'],
      [runId, 'integration', 'FINDINGS'],
    ])
    expect(entries[1]?.findings).toBe(1)
  })

  it('recovers a legacy intake settlement from the producing definition', async () => {
    const workspace = await tempWorkspace()
    const runId = 'run-intake-00000001'
    await writeJson(workspace, `.dsh/workflows/runs/${runId}.json`, {
      v: 1,
      id: runId,
      definition: { id: 'change-intake', name: 'Change intake' },
      createdAt: Date.parse('2026-11-18T20:00:00.000Z'),
      steps: [
        { id: 'spec-review', state: 'completed', at: Date.parse('2026-11-18T23:00:00.000Z') },
      ],
    })
    await writeJson(
      workspace,
      '.dsh/workflows/records/spec-review/intake-change/spec.json',
      recordValue('a'.repeat(64), {
        change: 'intake-change',
        runId,
        phase: 'spec',
        session: 'session-1',
        time: '2026-11-18T20:05:00.000Z',
      }),
    )
    const intake = {
      id: 'change-intake',
      name: 'Change intake',
      steps: [
        {
          id: 'spec-review',
          title: 'Spec review',
          executor: 'review',
          review: { target: 'codex', instruction: 'review-spec', scope: 'whole', phase: 'spec' },
        },
      ],
    } as unknown as Definition
    const entries = await settledFromRecords(workspace, [...shipped, intake])
    expect(entries[0]?.settledAt).toBe('2026-11-18T23:00:00.000Z')
    expect(entries[0]?.definition).toBe('change-intake')
    expect(entries[0]?.title).toBe('Change intake')
    // The record's own store is the identity a gated flow's due row names; the
    // producing workflow stays the display identity.
    expect(entries[0]?.store).toBe('spec-review')
    const due: ReviewDueEntry = {
      session: 'session-1',
      change: 'intake-change',
      definition: 'spec-review',
      unit: 'spec',
      title: 'Whole-spec review',
      digest: 'a'.repeat(64),
      command: reviewStartCommand('intake-change', 'spec-review'),
    }
    expect(uncoveredDueReviews([due], [], entries)).toEqual([])
  })

  it('suppresses a fenced run PASS on a fresh scan', async () => {
    const workspace = await tempWorkspace()
    const runId = 'run-fenced-00000001'
    await writeJson(workspace, `.dsh/workflows/runs/${runId}.json`, {
      v: 1,
      id: runId,
      status: 'completed',
      reason: 'completed-soft',
      createdAt: Date.parse('2026-11-18T20:00:00.000Z'),
    })
    await writeJson(
      workspace,
      '.dsh/workflows/records/spec-review/fenced-change/spec.json',
      recordValue('a'.repeat(64), {
        change: 'fenced-change',
        runId,
        phase: 'spec',
        session: 'session-1',
        verdict: 'PASS',
        time: '2026-11-18T21:00:00.000Z',
      }),
    )
    const entries = await settledFromRecords(workspace, shipped)
    expect(entries).toEqual([])
  })

  it('orders the feed by the publication time, not the attempt start', async () => {
    const workspace = await tempWorkspace()
    const finishedLast = 'run-early-00000001'
    const finishedFirst = 'run-late-00000002'
    for (const [change, runId, time, settledAt] of [
      ['change-a', finishedLast, '2026-11-18T20:00:00.000Z', '2026-11-18T22:00:00.000Z'],
      ['change-b', finishedFirst, '2026-11-18T21:00:00.000Z', '2026-11-18T21:30:00.000Z'],
    ] as const) {
      await writeJson(
        workspace,
        `.dsh/workflows/records/spec-review/${change}/spec.json`,
        recordValue('c'.repeat(64), { change, runId, session: 'session-1', time, settledAt }),
      )
    }
    const entries = await settledFromRecords(workspace, shipped)
    expect(entries.map((entry) => [entry.runId, entry.settledAt])).toEqual([
      [finishedLast, '2026-11-18T22:00:00.000Z'],
      [finishedFirst, '2026-11-18T21:30:00.000Z'],
    ])
  })

  it('skips a settledAt carrying arbitrary parenthesized text', async () => {
    const workspace = await tempWorkspace()
    const pathShaped = join(workspace, 'secret')
    await writeJson(
      workspace,
      '.dsh/workflows/records/spec-review/date-field/spec.json',
      recordValue('d'.repeat(64), {
        change: 'date-field',
        runId: 'run-datefield-00000003',
        session: 'session-1',
        time: '2026-11-18T21:00:00.000Z',
        settledAt: `2026-11-18T22:00:00.000Z (${pathShaped})`,
      }),
    )
    await writeJson(
      workspace,
      '.dsh/workflows/records/spec-review/date-february/spec.json',
      recordValue('f'.repeat(64), {
        change: 'date-february',
        runId: 'run-datefeb-00000005',
        session: 'session-1',
        time: '2026-11-18T21:00:00.000Z',
        settledAt: '2026-02-31T12:00:00.000Z',
      }),
    )
    await writeJson(
      workspace,
      '.dsh/workflows/records/spec-review/date-valid/spec.json',
      recordValue('e'.repeat(64), {
        change: 'date-valid',
        runId: 'run-datevalid-00000004',
        session: 'session-1',
      }),
    )
    const entries = await settledFromRecords(workspace, shipped)
    expect(entries.map((entry) => entry.runId)).toEqual(['run-datevalid-00000004'])
    expect(JSON.stringify(entries)).not.toContain('secret')
  })

  it('reads the newest record beyond the first 1,000 traversal entries', async () => {
    const workspace = await tempWorkspace()
    const old = new Date('2026-11-18T20:00:00.000Z')
    const newest = new Date('2026-11-19T20:00:00.000Z')
    const writeFiller = async (index: number): Promise<void> => {
      const change = `change-${String(index).padStart(4, '0')}`
      const path = `.dsh/workflows/records/spec-review/${change}/spec.json`
      await writeJson(workspace, path, {
        ...recordValue('0'.repeat(64), {
          change,
          runId: runIdFor(index),
          session: 'session-1',
          time: old.toISOString(),
        }),
      })
      await utimes(join(workspace, path), old, old)
    }
    // More than the 1,000-file read budget, all traversed before zzz-late.
    for (let index = 0; index < 1_000; index += 1) await writeFiller(index)
    const path = '.dsh/workflows/records/spec-review/zzz-late/spec.json'
    await writeJson(
      workspace,
      path,
      recordValue('9'.repeat(64), {
        change: 'zzz-late',
        runId: 'run-newest-00000009',
        session: 'session-1',
        time: newest.toISOString(),
      }),
    )
    await utimes(join(workspace, path), newest, newest)
    const entries = await settledFromRecords(workspace, shipped)
    expect(entries[0]?.runId).toBe('run-newest-00000009')
  }, 180_000)
})

describe('due review units', () => {
  it('names the explicit start in the close gate action format', () => {
    expect(reviewStartCommand('auth', 'task-review', 'section: "2"')).toBe(
      'workflows(action: "start", definitionId: "task-review", change: "auth", section: "2")',
    )
    expect(reviewStartCommand('auth', 'integration-review', 'task: "abc"')).toBe(
      'workflows(action: "start", definitionId: "integration-review", change: "auth", task: "abc")',
    )
    expect(reviewStartCommand('auth', 'spec-review')).toBe(
      'workflows(action: "start", definitionId: "spec-review", change: "auth")',
    )
  })

  it('carries a due unit with no run id and no verdict beside the live and settled arrays', () => {
    const due: ReviewDueEntry = {
      session: 'session-1',
      change: CHANGE,
      definition: 'integration-review',
      unit: 'integration',
      title: 'Integration review',
      command: reviewStartCommand(CHANGE, 'integration-review'),
    }
    const feed: ReviewFeed = { live: [], settled: [], due: [due] }
    expect(feed.due).toEqual([due])
    // A due unit is an obligation, never a review instance: a panel row must
    // not find a run or verdict to render as live or settled.
    expect('runId' in due).toBe(false)
    expect('verdict' in due).toBe(false)
  })

  it('retains one row per unit, forgets a re-evaluated kind, and stays bounded', () => {
    const task = (label: string): ReviewDueEntry => ({
      session: 'session-1',
      change: CHANGE,
      definition: 'task-review',
      unit: 'tasks',
      label,
      title: 'Task review',
      command: reviewStartCommand(CHANGE, 'task-review', `section: "${label}"`),
    })
    const first = retainDueReview([], task('1. One'))
    expect(first).toHaveLength(1)
    // A later evaluation of the same unit replaces its row instead of adding one.
    const revised = retainDueReview(first, {
      ...task('1. One'),
      command: 'workflows(action: "start")',
    })
    expect(revised).toHaveLength(1)
    expect(revised[0]?.command).toBe('workflows(action: "start")')
    // A sibling lane keeps its own row.
    const two = retainDueReview(revised, task('2. Two'))
    expect(two.map((entry) => entry.label)).toEqual(['2. Two', '1. One'])
    // A close forgets the task rows of the change it re-evaluates, and only those.
    const spec: ReviewDueEntry = {
      session: 'session-1',
      change: CHANGE,
      definition: 'spec-review',
      unit: 'spec',
      command: reviewStartCommand(CHANGE, 'spec-review'),
    }
    expect(forgetDueReviews([...two, spec], CHANGE, 'tasks')).toEqual([spec])
    expect(forgetDueReviews(two, 'another-change', 'tasks')).toEqual(two)
    // Every outstanding unit stays reachable: no cap drops an older row.
    let kept: readonly ReviewDueEntry[] = []
    for (let index = 0; index < 1_205; index += 1) {
      kept = retainDueReview(kept, task(`${String(index)}. Kept`))
    }
    expect(kept).toHaveLength(1_205)
  })

  it('keeps the observation and every session while the obligation is unchanged', () => {
    const row = (since: string, covered: string[], session: string): ReviewDueEntry => ({
      session,
      sessions: [session],
      change: CHANGE,
      definition: 'task-review',
      unit: 'tasks',
      unitKey: 'section:1',
      covered,
      title: 'Task review',
      command: reviewStartCommand(CHANGE, 'task-review', 'section: "1"'),
      since,
    })
    const first = retainDueReview([], row('2026-11-30T10:00:00.000Z', ['a', 'b'], 'session-1'))
    const again = retainDueReview(first, row('2026-11-30T10:05:00.000Z', ['b', 'a'], 'session-2'))
    expect(again[0]?.since).toBe('2026-11-30T10:00:00.000Z')
    expect(again[0]?.sessions).toEqual(['session-1', 'session-2'])
    // Expanded coverage is a new obligation: it is observed anew.
    const expanded = retainDueReview(
      again,
      row('2026-11-30T10:06:00.000Z', ['a', 'b', 'c'], 'session-1'),
    )
    expect(expanded[0]?.since).toBe('2026-11-30T10:06:00.000Z')
  })

  it("reconciles one change's rows from an evaluation and clears them when it is empty", () => {
    const row = (
      change: string,
      unit: ReviewDueEntry['unit'],
      definition = 'task-review',
    ): ReviewDueEntry => ({
      session: 'session-1',
      change,
      definition,
      unit,
      label: `${change} ${unit}`,
      title: definition,
      command: reviewStartCommand(change, definition),
      since: '2026-11-30T10:00:00.000Z',
    })
    const previous = [
      row(CHANGE, 'tasks'),
      row(CHANGE, 'spec', 'spec-review'),
      row('other-change', 'tasks'),
    ]
    const reconciled = reconcileDueReviews(previous, CHANGE, 'task-review', 'tasks', [
      row(CHANGE, 'tasks'),
    ])
    expect(reconciled.map((entry) => `${entry.change}:${entry.definition}`)).toEqual([
      `${CHANGE}:task-review`,
      `${CHANGE}:spec-review`,
      'other-change:task-review',
    ])
    const cleared = reconcileDueReviews(reconciled, CHANGE, 'task-review', 'tasks', [])
    expect(cleared.map((entry) => `${entry.change}:${entry.definition}`)).toEqual([
      `${CHANGE}:spec-review`,
      'other-change:task-review',
    ])
  })

  it('hides a due unit once a live or settled row covers it at its identity', () => {
    const digest = 'd'.repeat(64)
    const due: ReviewDueEntry = {
      session: 'session-1',
      change: CHANGE,
      definition: 'integration-review',
      unit: 'integration',
      title: 'Integration review',
      command: reviewStartCommand(CHANGE, 'integration-review'),
      digest,
    }
    const started: ReviewLiveEntry = {
      session: 'session-1',
      runId: 'run-1',
      change: CHANGE,
      definition: 'integration-review',
      unit: 'integration',
      title: 'Integration review',
      state: 'live',
      attempt: 1,
      since: '2026-11-30T10:00:00.000Z',
      digest,
    }
    expect(uncoveredDueReviews([due], [started], [])).toEqual([])
    expect(uncoveredDueReviews([due], [{ ...started, state: 'waiting' }], [])).toEqual([])
    const settledEntry: ReviewSettledEntry = {
      ...started,
      title: 'Integration review',
      state: 'settled',
      verdict: 'PASS',
      findings: 0,
      classes: [],
      digest,
      settledAt: '2026-11-30T09:01:00.000Z',
    }
    expect(uncoveredDueReviews([due], [], [settledEntry])).toEqual([])
    // Another digest, definition, or unit does not cover the due row.
    expect(uncoveredDueReviews([due], [{ ...started, digest: 'e'.repeat(64) }], [])).toEqual([due])
    expect(uncoveredDueReviews([due], [{ ...started, definition: 'spec-review' }], [])).toEqual([
      due,
    ])
    // A task row is covered by the live coverage that contains its task.
    const sectionDue: ReviewDueEntry = {
      session: 'session-1',
      change: CHANGE,
      definition: 'task-review',
      unit: 'tasks',
      unitKey: 'section:x',
      label: '1. One',
      title: 'Task review',
      command: reviewStartCommand(CHANGE, 'task-review', 'section: "x"'),
      covered: ['a'],
    }
    // A section row is covered only at its current checked set; a live run of a
    // superset no longer covers the shrunk section.
    expect(
      uncoveredDueReviews(
        [sectionDue],
        [{ ...started, definition: 'task-review', unit: 'tasks', covered: ['a'] }],
        [],
      ),
    ).toEqual([])
    expect(
      uncoveredDueReviews(
        [sectionDue],
        [{ ...started, definition: 'task-review', unit: 'tasks', covered: ['a', 'b'] }],
        [],
      ),
    ).toEqual([sectionDue])
    expect(
      uncoveredDueReviews(
        [sectionDue],
        [{ ...started, definition: 'task-review', unit: 'tasks', covered: ['b'] }],
        [],
      ),
    ).toEqual([sectionDue])
  })

  it('derives a public unit key from the section hash, never raw heading text', () => {
    const workspace = '/tmp/workflows-status-keys'
    const definition = loadShippedDefinitions().find((entry) => entry.id === 'task-review')
    if (definition === undefined) throw new Error('the task-review definition is missing')
    const heading = '1.1 Secret heading mentioning /tmp/private/workspace'
    const run = createRun({
      definition: 'task-review',
      trigger: 'fs.change',
      session: 'session-1',
      workspace,
      context: {
        name: CHANGE,
        taskId: '0123456789abcdef',
        section: heading,
        sectionTitle: heading,
        taskIds: ['0123456789abcdef'],
      },
      steps: ['review', 'complete-review'],
      now: 1_000,
    })
    const entry = settled(
      workspace,
      {
        run,
        verdict: 'FINDINGS',
        findings: 0,
        classes: [],
        attempt: 1,
        settledAt: 2_000,
      },
      [definition],
    )
    expect(entry?.unitKey).toBe(`section:${sectionRecordId(heading)}`)
    expect(entry?.unitKey).not.toContain('private')
  })

  it('matches a due unit by its covered tasks when the display label truncates', () => {
    const longText = 'A task whose display label is far longer than the eighty character cap'
    const due: ReviewDueEntry = {
      session: 'session-1',
      change: CHANGE,
      definition: 'task-review',
      unit: 'tasks',
      unitKey: 'task:0123456789abcdef',
      label: longText,
      title: 'Task review',
      command: reviewStartCommand(CHANGE, 'task-review', 'task: "0123456789abcdef"'),
      covered: ['0123456789abcdef'],
    }
    const live: ReviewLiveEntry = {
      session: 'session-1',
      runId: 'run-1',
      change: CHANGE,
      definition: 'task-review',
      unit: 'tasks',
      unitKey: 'task:0123456789abcdef',
      label: `${longText.slice(0, 79)}…`,
      title: 'Task review',
      state: 'live',
      attempt: 1,
      since: '2026-11-30T10:00:00.000Z',
      covered: ['0123456789abcdef'],
    }
    expect(uncoveredDueReviews([due], [live], [])).toEqual([])
    // The covered task set, not the display label, is the identity.
    expect(uncoveredDueReviews([due], [{ ...live, covered: ['fedcba9876543210'] }], [])).toEqual([
      due,
    ])
  })

  it('covers a whole-scope row only at its reviewed digest', () => {
    const digest = 'd'.repeat(64)
    const due: ReviewDueEntry = {
      session: 'session-1',
      change: CHANGE,
      definition: 'integration-review',
      unit: 'integration',
      title: 'Integration review',
      command: reviewStartCommand(CHANGE, 'integration-review'),
      digest,
      since: '2026-11-30T10:00:00.000Z',
    }
    const settledEntry: ReviewSettledEntry = {
      session: 'session-1',
      runId: 'run-0',
      change: CHANGE,
      definition: 'integration-review',
      unit: 'integration',
      title: 'Integration review',
      state: 'settled',
      attempt: 1,
      since: '2026-11-30T09:00:00.000Z',
      verdict: 'PASS',
      findings: 0,
      classes: [],
      digest,
      settledAt: '2026-11-30T09:01:00.000Z',
    }
    expect(uncoveredDueReviews([due], [], [settledEntry])).toEqual([])
    // Another digest never covers it, whatever the clock says.
    expect(uncoveredDueReviews([due], [], [{ ...settledEntry, digest: 'e'.repeat(64) }])).toEqual([
      due,
    ])
    // A record with no identity at all cannot cover it either.
    const unidentified = { ...settledEntry, digest: undefined } as ReviewSettledEntry
    expect(uncoveredDueReviews([due], [], [unidentified])).toEqual([due])
  })

  it('decides settlement coverage by the reviewed identity, not the clock', () => {
    const due: ReviewDueEntry = {
      session: 'session-1',
      change: CHANGE,
      definition: 'integration-review',
      unit: 'integration',
      title: 'Integration review',
      command: reviewStartCommand(CHANGE, 'integration-review'),
      digest: 'd'.repeat(64),
      since: '2026-11-30T10:00:00.000Z',
    }
    const settledEntry: ReviewSettledEntry = {
      session: 'session-1',
      runId: 'run-0',
      change: CHANGE,
      definition: 'integration-review',
      unit: 'integration',
      title: 'Integration review',
      state: 'settled',
      attempt: 1,
      since: '2026-11-30T09:00:00.000Z',
      verdict: 'PASS',
      findings: 0,
      classes: [],
      digest: 'd'.repeat(64),
      settledAt: '2026-11-30T09:01:00.000Z',
    }
    // A backward clock cannot hide the due row: only the reviewed digest decides.
    expect(uncoveredDueReviews([due], [], [settledEntry])).toEqual([])
    expect(uncoveredDueReviews([due], [], [{ ...settledEntry, digest: 'e'.repeat(64) }])).toEqual([
      due,
    ])
    // A whole-scope record binds its scoped digest; that covers the same unit.
    expect(
      uncoveredDueReviews(
        [due],
        [],
        [
          {
            ...settledEntry,
            digest: undefined,
            scopeDigest: 'd'.repeat(64),
          } as ReviewSettledEntry,
        ],
      ),
    ).toEqual([])
  })

  it('requires the reviewed digest for whole-scope live and settled coverage', () => {
    const due: ReviewDueEntry = {
      session: 'session-1',
      change: CHANGE,
      definition: 'integration-review',
      unit: 'integration',
      title: 'Integration review',
      command: reviewStartCommand(CHANGE, 'integration-review'),
      digest: 'd'.repeat(64),
    }
    const live: ReviewLiveEntry = {
      session: 'session-1',
      runId: 'run-1',
      change: CHANGE,
      definition: 'integration-review',
      unit: 'integration',
      title: 'Integration review',
      state: 'live',
      attempt: 1,
      since: '2026-11-30T10:00:00.000Z',
    }
    // A live review without the bound digest cannot cover the row.
    expect(uncoveredDueReviews([due], [live], [])).toEqual([due])
    expect(uncoveredDueReviews([due], [{ ...live, digest: 'd'.repeat(64) }], [])).toEqual([])
    // The scoped worktree binding is the whole-scope identity when present.
    expect(uncoveredDueReviews([due], [{ ...live, scopeDigest: 'd'.repeat(64) }], [])).toEqual([])
    expect(uncoveredDueReviews([due], [{ ...live, scopeDigest: 'e'.repeat(64) }], [])).toEqual([
      due,
    ])
    const settled: ReviewSettledEntry = {
      ...live,
      title: 'Integration review',
      state: 'settled',
      verdict: 'PASS',
      findings: 0,
      classes: [],
      digest: 'd'.repeat(64),
      settledAt: '2026-11-30T11:00:00.000Z',
    }
    expect(uncoveredDueReviews([due], [], [settled])).toEqual([])
    expect(uncoveredDueReviews([due], [], [{ ...settled, digest: 'e'.repeat(64) }])).toEqual([due])
  })

  it('does not hide an expanded section behind a live review of its earlier tasks', () => {
    const due: ReviewDueEntry = {
      session: 'session-1',
      change: CHANGE,
      definition: 'task-review',
      unit: 'tasks',
      unitKey: 'section:0123456789abcdef',
      covered: ['a', 'b'],
      title: 'Task review',
      command: reviewStartCommand(CHANGE, 'task-review', 'section: "1"'),
      since: '2026-11-30T10:00:00.000Z',
    }
    const live: ReviewLiveEntry = {
      session: 'session-1',
      runId: 'run-1',
      change: CHANGE,
      definition: 'task-review',
      unit: 'tasks',
      unitKey: 'section:0123456789abcdef',
      covered: ['a'],
      title: 'Task review',
      state: 'live',
      attempt: 1,
      since: '2026-11-30T10:00:00.000Z',
    }
    expect(uncoveredDueReviews([due], [live], [])).toEqual([due])
    expect(uncoveredDueReviews([due], [{ ...live, covered: ['a', 'b'] }], [])).toEqual([])
  })
})
