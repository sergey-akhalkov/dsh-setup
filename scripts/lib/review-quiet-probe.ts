/**
 * The quiet-display probe's delivery-fact logic and staged run, kept pure so
 * the control cases can be tested without a live DSH runtime.
 *
 * Task 1.3 requires the real forwarder to deliver a notice and wake an ordinary
 * idle parent before any drain observation can qualify a host. A caller start
 * must create no catalog row, no service notice, a non-empty child id, and the
 * expected settlement result; a parent start must create exactly the
 * `delegation:<rule>` row for the rule under test and one service notice. Any
 * failed control reports no outcome and the delivery mechanism must change
 * (task 1.4). The drain is observed only after every control passes, and a
 * missing or non-boolean drain observation is a failed probe, never a safe
 * default.
 */

export interface ProbeHost {
  readonly version: string
  /** The review rule the probe activates, e.g. `task-review`. */
  readonly rule: string
  /** The successful caller activation's expected stop reason. */
  readonly expectedResult: string
  /** The live subagent catalog labels; a second read may return the same array. */
  catalog(): readonly string[]
  /** Service-authored settlement notices so far. */
  notices(): number
  start(delivery: 'caller' | 'parent'): Promise<{ childId: string; stopReason: string }>
  /** Whether the forwarded notice woke the idle parent and reached it. */
  forwardToIdleParent(): Promise<{ readonly woke: boolean; readonly noticed: boolean }>
  drainDuringPending(): Promise<boolean>
}

export interface CallerActivation {
  readonly childId: string
  readonly stopReason: string
}

/** The exact `delegation:<rule>` label for a non-empty kebab-case rule. */
export const DELEGATION_LABEL = /^delegation:[a-z][a-z0-9-]*$/u

/** Failures of the caller activation's delivery controls, checked immediately. */
export function callerFailures(
  activation: CallerActivation,
  facts: {
    readonly callerCatalogLabels: readonly string[]
    readonly callerServiceNotices: number
    readonly expectedResult: string
  },
): string[] {
  const failures: string[] = []
  if (activation.childId.trim() === '') {
    failures.push('caller delivery returned an empty child id')
  }
  if (activation.stopReason !== facts.expectedResult) {
    failures.push(
      `caller delivery settled with "${activation.stopReason}"; expected "${facts.expectedResult}"`,
    )
  }
  if (facts.callerCatalogLabels.length > 0) {
    failures.push(
      `caller delivery created ${String(facts.callerCatalogLabels.length)} catalog row(s): ${facts.callerCatalogLabels.join(', ')}`,
    )
  }
  if (facts.callerServiceNotices !== 0) {
    failures.push(
      `caller delivery received ${String(facts.callerServiceNotices)} service notice(s); the engine must own the notice`,
    )
  }
  return failures
}

/** Failures of the parent activation and the idle wake, checked before the drain. */
export function deliveryFailures(facts: {
  readonly rule: string
  readonly parentCatalogLabels: readonly string[]
  readonly parentServiceNotices: number
  readonly idleWake: boolean
  readonly idleNotice: boolean
}): string[] {
  const failures: string[] = []
  const expected = `delegation:${facts.rule}`
  if (facts.parentCatalogLabels.length !== 1) {
    failures.push(
      `parent delivery created ${String(facts.parentCatalogLabels.length)} catalog row(s); expected exactly one`,
    )
  } else if (facts.parentCatalogLabels[0] !== expected) {
    failures.push(
      `the parent catalog row is "${facts.parentCatalogLabels[0] ?? ''}"; expected "${expected}"`,
    )
  }
  if (facts.parentServiceNotices !== 1) {
    failures.push(
      `parent delivery received ${String(facts.parentServiceNotices)} service notice(s); expected exactly one`,
    )
  }
  if (facts.idleWake !== true) {
    failures.push('the forwarded notice did not start a turn on an ordinary idle parent')
  }
  if (facts.idleNotice !== true) {
    failures.push('the idle parent turn started without the forwarded settlement notice')
  }
  return failures
}

/** The drain selection after every delivery control passed. */
export function drainOutcome(drainWake: boolean): 'quiet' | 'parent' {
  // A drain wake is the unsafe case: parent delivery remains the effective mode.
  return drainWake ? 'parent' : 'quiet'
}

/** The labels the second catalog read added, in order; the baseline is copied. */
export function addedLabels(before: readonly string[], after: readonly string[]): string[] {
  const remaining = [...before]
  const added: string[] = []
  for (const label of after) {
    const index = remaining.indexOf(label)
    if (index === -1) added.push(label)
    else remaining.splice(index, 1)
  }
  return added
}

export interface ProbeRun {
  readonly version: string
  readonly caller: CallerActivation
  readonly callerCatalogLabels: readonly string[]
  readonly callerServiceNotices: number
  readonly parent?: CallerActivation
  readonly parentCatalogLabels?: readonly string[]
  readonly parentServiceNotices?: number
  readonly idleWake?: boolean
  readonly idleNotice?: boolean
  readonly drainWake?: boolean
  readonly outcome?: 'quiet' | 'parent'
  readonly failures: readonly string[]
  /** The last control stage that completed: caller, parent, or the drain. */
  readonly stage: 'caller' | 'parent' | 'done'
}

/**
 * Run the probe stages in order: the caller controls stop the run before the
 * parent start, and the parent and idle-wake controls stop it before the drain.
 */
export async function runProbe(host: ProbeHost): Promise<ProbeRun> {
  // Snapshot each baseline before the activation: a host may return its live
  // catalog array and append to it between reads.
  const catalogBefore = [...host.catalog()]
  const noticesBefore = host.notices()
  const caller = await host.start('caller')
  const callerCatalogLabels = addedLabels(catalogBefore, host.catalog())
  const callerServiceNotices = host.notices() - noticesBefore
  const callerProblems = callerFailures(caller, {
    callerCatalogLabels,
    callerServiceNotices,
    expectedResult: host.expectedResult,
  })
  if (callerProblems.length > 0) {
    return {
      version: host.version,
      caller,
      callerCatalogLabels,
      callerServiceNotices,
      failures: callerProblems,
      stage: 'caller',
    }
  }
  const parentCatalogBefore = [...host.catalog()]
  const parentNoticesBefore = host.notices()
  const parent = await host.start('parent')
  const parentCatalogLabels = addedLabels(parentCatalogBefore, host.catalog())
  const parentServiceNotices = host.notices() - parentNoticesBefore
  const idle = await host.forwardToIdleParent()
  const parentProblems = deliveryFailures({
    rule: host.rule,
    parentCatalogLabels,
    parentServiceNotices,
    idleWake: idle.woke,
    idleNotice: idle.noticed,
  })
  if (parentProblems.length > 0) {
    return {
      version: host.version,
      caller,
      callerCatalogLabels,
      callerServiceNotices,
      parent,
      parentCatalogLabels,
      parentServiceNotices,
      idleWake: idle.woke,
      idleNotice: idle.noticed,
      failures: parentProblems,
      stage: 'parent',
    }
  }
  const drainWake = await host.drainDuringPending()
  if (typeof drainWake !== 'boolean') {
    return {
      version: host.version,
      caller,
      callerCatalogLabels,
      callerServiceNotices,
      parent,
      parentCatalogLabels,
      parentServiceNotices,
      idleWake: idle.woke,
      idleNotice: idle.noticed,
      failures: ['the drain observation is missing or not a boolean'],
      stage: 'parent',
    }
  }
  return {
    version: host.version,
    caller,
    callerCatalogLabels,
    callerServiceNotices,
    parent,
    parentCatalogLabels,
    parentServiceNotices,
    idleWake: idle.woke,
    idleNotice: idle.noticed,
    drainWake,
    outcome: drainOutcome(drainWake),
    failures: [],
    stage: 'done',
  }
}
