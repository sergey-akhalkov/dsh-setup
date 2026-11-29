/**
 * The page-title trace: a `(n)` counter over the host's own title. The trace is
 * reapplied after a host rewrite (the layout's `DocumentTitle` effect) and
 * clearing it keeps the host's latest title.
 */

/** The document surface the trace needs. */
export interface TitleDocumentLike {
  title: string
  head?: unknown
}

/** The title trace surface. */
export interface TitleTrace {
  update(count: number): void
  /** Reapply the trace when the host rewrote the title. */
  sync(): void
  current(): string
  dispose(): void
}

const NOOP: TitleTrace = {
  update: () => undefined,
  sync: () => undefined,
  current: () => '',
  dispose: () => undefined,
}

/** Build the trace over the page document, or a no-op without one. */
export function createTitleTrace(doc: TitleDocumentLike | undefined): TitleTrace {
  if (doc === undefined) return NOOP
  let hostTitle = doc.title
  let count = 0
  let applied = doc.title
  const prefix = (): string => (count > 0 ? `(${String(count)}) ` : '')
  const apply = (): void => {
    const next = `${prefix()}${hostTitle}`
    applied = next
    if (doc.title !== next) doc.title = next
  }
  // The host owns the title; while the trace is active, a rewrite replaces the
  // base and the counter is reapplied over it.
  const sync = (): void => {
    if (doc.title === applied) return
    hostTitle = doc.title
    applied = doc.title
    if (count > 0) apply()
  }
  let observer: MutationObserver | undefined
  if (typeof MutationObserver === 'function' && doc.head !== undefined) {
    try {
      observer = new MutationObserver(sync)
      observer.observe(doc.head as Node, {
        childList: true,
        subtree: true,
        characterData: true,
      })
    } catch {
      observer = undefined
    }
  }
  return {
    update(next) {
      sync()
      count = next
      apply()
    },
    sync,
    current: () => doc.title,
    dispose() {
      observer?.disconnect()
      if (count > 0 && doc.title === applied) doc.title = hostTitle
    },
  }
}
