/**
 * Session notifications Client half: registers the frame-wide overlay notice
 * stack and the Settings → General preference row, then starts the runtime that
 * reads the session source and drives the channels.
 */

import type { ReactNode } from 'react'
import { EN, NS, type Translate } from './i18n.ts'
import { NoticesHost } from './notice.tsx'
import { createRuntime } from './runtime.ts'
import { NotificationsSettingsRow } from './settings.tsx'

/** Client services the bundle needs; a host without them stays inert. */
export const inject = ['slots', 'locale']

/** The registration id in both slots; it matches the generated row id. */
export const REGISTRATION_ID = 'dsh-studio-notifications'

interface SlotsFace {
  inject(key: string, callback: () => () => void): () => void
  register<TProps>(
    options: Record<string, unknown>,
    component: (props: TProps) => ReactNode,
  ): () => void
}

interface LocaleFace {
  register(namespace: string, locale: string, dictionary: Record<string, string>): () => void
  bind(namespace: string): Translate
}

interface ClientContext {
  get(name: string): unknown
  effect?(callback: () => () => void): () => void
}

/** Register the overlay and the preference row. */
export function apply(ctx: ClientContext): void {
  const slots = ctx.get('slots') as SlotsFace | undefined
  const locale = ctx.get('locale') as LocaleFace | undefined
  if (slots === undefined || locale === undefined) return
  const effect = (callback: () => () => void): void => {
    if (ctx.effect !== undefined) {
      ctx.effect(callback)
      return
    }
    callback()
  }
  effect(() => locale.register(NS, 'en', { ...EN }))
  const runtime = createRuntime(ctx, { translate: locale.bind(NS) })
  effect(() => runtime.start())

  effect(() =>
    slots.inject('shell.overlay', () =>
      slots.register<Parameters<typeof NoticesHost>[0]>(
        {
          name: 'shell.overlay',
          id: REGISTRATION_ID,
          order: 60,
          locale: NS,
          inject: () => ({
            hooks: { notices: runtime.notices },
            open: runtime.open,
            focus: runtime.focus,
            dismiss: runtime.dismiss,
          }),
        },
        NoticesHost,
      ),
    ),
  )

  effect(() =>
    slots.inject('settings.general.item', () =>
      slots.register<Parameters<typeof NotificationsSettingsRow>[0]>(
        {
          name: 'settings.general.item',
          id: REGISTRATION_ID,
          order: 60,
          locale: NS,
          inject: () => ({
            hooks: { preferences: runtime.preferences, permission: runtime.permission },
            setPreference: runtime.setPreference,
            requestPermission: runtime.requestPermission,
          }),
        },
        NotificationsSettingsRow,
      ),
    ),
  )
}
