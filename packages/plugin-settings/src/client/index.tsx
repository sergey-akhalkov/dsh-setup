/**
 * The `DSH setup` Settings section, browser half.
 *
 * The section registers only once the settings client service exists: a host
 * without `configForms` never shows a page that could not write. The page
 * itself is generated from the Host's projected schema, so a row that later
 * declares a live field appears without new UI code here.
 */

import { IconSlidersTwoOutlineMedium } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ReactNode } from 'react'
import type { ConfigFormsLike } from './actions.ts'
import { EN, NS, type Translate } from './locale.ts'
import { SettingsPage } from './page.tsx'

/** Client services the section needs; a host without them stays inert. */
export const inject = ['slots', 'locale', 'configForms']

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

/** The section's navigation glyph; the shell owns the button and its label. */
export function SectionIcon(props: {
  readonly size: number
  readonly active?: boolean
}): ReactNode {
  return (
    <span aria-hidden="true">
      <IconSlidersTwoOutlineMedium size={props.size} />
    </span>
  )
}

/**
 * Register the `DSH setup` section and its navigation icon.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  const slots = ctx.get('slots') as SlotsFace | undefined
  const locale = ctx.get('locale') as LocaleFace | undefined
  const configForms = ctx.get('configForms') as ConfigFormsLike | undefined
  if (slots === undefined || locale === undefined || configForms === undefined) return
  const t = locale.bind(NS)
  ctx.effect(() => locale.register(NS, 'en', EN))
  ctx.effect(() =>
    slots.inject('settings.section', () =>
      slots.register(
        {
          name: 'settings.section',
          id: 'dsh-studio',
          order: 40,
          label: () => t('nav'),
          locale: NS,
          inject: () => ({
            hooks: { settings: configForms.describe() },
            configForms,
          }),
        },
        SettingsPage as unknown as (props: never) => ReactNode,
      ),
    ),
  )
  ctx.effect(() =>
    slots.inject('settings.section.icon', () =>
      slots.register(
        { name: 'settings.section.icon', id: 'dsh-studio', order: 40 },
        SectionIcon as unknown as (props: never) => ReactNode,
      ),
    ),
  )
  void configForms.describe().ensure()
}
