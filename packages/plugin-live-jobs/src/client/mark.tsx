import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives'
import { type ReactNode, useCallback, useEffect, useSyncExternalStore } from 'react'
import { type JobsService, liveOwnJobCount } from './jobs.ts'

/** The locale translate function this mark uses. */
export type Translate = (key: string, params?: Readonly<Record<string, string | number>>) => string

/** The mark's props, closed over by the slot registration. */
export interface LiveJobsMarkProps {
  /** Session this row shows; absent on a row without an identity. */
  readonly sessionId?: string
  readonly jobs: JobsService
  readonly t: Translate
}

const MARK_CSS = `
.dsh-studio-live-jobs-mark { display: inline-flex; align-items: center; justify-content: center; width: 14px; height: 14px; flex: none; }
`

/**
 * The `sidebar.session.row.leading` occupant: the shell's ongoing spinner while
 * this Session owns a running or stopping background job. The row offers the
 * seat only while its primary status is idle, so a pending interaction or
 * unviewed completion keeps its own dot. The mark is non-interactive: its
 * meaning travels in the accessible name and the tooltip.
 * @param props.sessionId - Session this row shows.
 * @param props.jobs - Client jobs service; the row watches only this Session's roster.
 * @param props.t - plugin locale seat.
 * @returns the mark, or nothing while the roster has no live owned job.
 */
export function LiveJobsMark({ sessionId, jobs, t }: LiveJobsMarkProps): ReactNode {
  const subscribe = useCallback((listener: () => void) => jobs.state.subscribe(listener), [jobs])
  // The selector returns only this row's roster, so an unrelated job's output
  // frame (which moves the whole snapshot) does not re-render every mounted mark.
  const getSnapshot = useCallback(
    () => (sessionId === undefined ? undefined : jobs.state.getSnapshot().rows[sessionId]),
    [jobs, sessionId],
  )
  useEffect(() => {
    if (sessionId === undefined) return undefined
    return jobs.watchRows(sessionId)
  }, [jobs, sessionId])
  const roster = useSyncExternalStore(subscribe, getSnapshot)
  const count = liveOwnJobCount(roster, sessionId)
  if (count === 0) return null
  const label = t(count === 1 ? 'mark.one' : 'mark.other', { count })
  return (
    <span
      className="dsh-studio-live-jobs-mark"
      data-live-jobs-mark=""
      role="status"
      aria-label={label}
      title={label}
    >
      <style>{MARK_CSS}</style>
      <StateDot state="ongoing" size={14} />
    </span>
  )
}
