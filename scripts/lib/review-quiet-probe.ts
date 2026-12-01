/**
 * The quiet-display probe's delivery-fact decision, kept pure so the control
 * cases can be tested without a live DSH runtime.
 *
 * Task 1.3 requires the real forwarder to deliver a notice and wake an ordinary
 * idle parent before any drain observation can qualify a host. A caller start
 * must create no catalog row and no service notice, and a parent start must
 * create exactly one `delegation:<rule>` row and one service notice; otherwise
 * the probe reports no outcome and the delivery mechanism must change (task 1.4).
 */

export interface ProbeFacts {
  /** Catalog labels added by the caller-delivery activation. */
  readonly callerCatalogLabels: readonly string[]
  /** Settlement notices the service delivered for the caller activation. */
  readonly callerServiceNotices: number
  /** Catalog labels added by the parent-delivery activation. */
  readonly parentCatalogLabels: readonly string[]
  /** Settlement notices the service delivered for the parent activation. */
  readonly parentServiceNotices: number
  /** Whether a forwarded notice started a turn on an ordinary idle parent. */
  readonly idleWake: boolean
  /** Whether the same notice started a turn during a descendant drain. */
  readonly drainWake: boolean
}

export type ProbeDecision =
  | { readonly ok: true; readonly outcome: 'quiet' | 'parent' }
  | { readonly ok: false; readonly failures: readonly string[] }

/** Judge one real-host observation: controls first, then the drain selection. */
export function judgeProbeFacts(facts: ProbeFacts): ProbeDecision {
  const failures: string[] = []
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
  if (facts.parentCatalogLabels.length !== 1) {
    failures.push(
      `parent delivery created ${String(facts.parentCatalogLabels.length)} catalog row(s); expected exactly one`,
    )
  } else if (!facts.parentCatalogLabels[0]?.startsWith('delegation:')) {
    failures.push(
      `the parent catalog row is "${facts.parentCatalogLabels[0] ?? ''}"; expected a delegation:<rule> label`,
    )
  }
  if (facts.parentServiceNotices !== 1) {
    failures.push(
      `parent delivery received ${String(facts.parentServiceNotices)} service notice(s); expected exactly one`,
    )
  }
  if (!facts.idleWake) {
    failures.push('the forwarded notice did not start a turn on an ordinary idle parent')
  }
  if (failures.length > 0) return { ok: false, failures }
  // A drain wake is the unsafe case: parent delivery remains the effective mode.
  return { ok: true, outcome: facts.drainWake ? 'parent' : 'quiet' }
}
