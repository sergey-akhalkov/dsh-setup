/**
 * Session-list live background-job marker, browser half.
 *
 * The Session list derives its activity dot from the agent turn. A job outlives
 * that turn, so this row occupies the same leading seat the active-schedule and
 * review marks use and shows the shell's ongoing spinner while the Session owns
 * a running or stopping job. A host without the jobs, slot, or locale service
 * stays inert.
 */

import type { ReactNode } from 'react'
import type { JobsService } from './jobs.ts'
import { LiveJobsMark, type Translate } from './mark.tsx'

/** Client services the mark needs; a host without them registers nothing. */
export const inject = ['jobs', 'slots', 'locale']

/** The Client locale namespace. */
export const NS = 'dsh-studio-live-jobs'

/** The registration id in the leading seat. */
export const REGISTRATION_ID = 'dsh-studio-live-jobs'

/** The slot the mark occupies. */
export const SLOT = 'sidebar.session.row.leading'

/** Every visible string the bundle owns. */
export const EN: Readonly<Record<string, string>> = {
  'mark.one': '1 background job running',
  'mark.other': '{count} background jobs running',
}

interface SlotsFace {
  inject(key: string, callback: () => () => void): () => void
  register(options: Record<string, unknown>, component: (props: never) => ReactNode): () => void
}

interface LocaleFace {
  register(namespace: string, locale: string, dictionary: Record<string, string>): () => void
  bind(namespace: string): Translate
}

interface ClientContext {
  get(name: string): unknown
  effect(callback: () => () => void): () => void
}

/**
 * Register the leading-seat mark.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  const jobs = ctx.get('jobs') as JobsService | undefined
  const slots = ctx.get('slots') as SlotsFace | undefined
  const locale = ctx.get('locale') as LocaleFace | undefined
  if (jobs === undefined || slots === undefined || locale === undefined) return
  const t = locale.bind(NS)
  ctx.effect(() => locale.register(NS, 'en', EN))
  ctx.effect(() =>
    slots.inject(SLOT, () =>
      slots.register(
        { name: SLOT, id: REGISTRATION_ID, order: 50, locale: NS },
        (props: { readonly sessionId?: string }) => (
          <LiveJobsMark sessionId={props.sessionId} jobs={jobs} t={t} />
        ),
      ),
    ),
  )
}
