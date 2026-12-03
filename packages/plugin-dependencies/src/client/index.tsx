/**
 * Dependencies Client half: the root-scoped `settings.section` page and the
 * navigation icon. The registration starts the once-per-run check; the page
 * shares it. No session or workspace is required to render.
 */

import type { ReactNode } from 'react'
import { validVersionText } from '../host/version.ts'
import { type ComposerHandoff, createHandoff, createHandoffSource } from './handoff.ts'
import type { Translate } from './page.tsx'
import { DependenciesIcon, DependenciesPage } from './page.tsx'
import { navLabel } from './plan.ts'
import { createDependenciesStore, type SnapshotRequest } from './store.ts'

/** Client services the registration needs. */
export const inject = ['slots', 'locale']

/** The section key, matching the generated row id's suffix. */
export const SECTION_ID = 'dsh-studio-dependencies'

/** Document-relative list route; relative so the Web and desktop shells agree. */
const LIST_PATH = 'api/plugins/dsh-studio-dependencies/list'

const NS = 'dsh-studio-dependencies'

const EN: Record<string, string> = {
  title: 'Dependencies',
  purpose:
    "Review the setup's upstream pins and hand one ordered update plan to the current session. Nothing is installed here.",
  'meta.noCheck': 'No check has run in this application run.',
  'meta.checkedAt': 'Last check: {time}',
  'meta.previous': 'Previous successful check: {time}',
  'action.check': 'Check now',
  'action.checking': 'Checking…',
  'action.retry': 'Retry check',
  'action.selectAll': 'Select all eligible',
  'group.updatesReady': 'Updates ready',
  'group.upToDate': 'Up to date',
  'group.needsAttention': 'Needs attention',
  'group.couldNotCheck': 'Could not check',
  'group.bundled': 'Bundled assets and pins',
  'group.runtime': 'Runtime prerequisites',
  'group.engine': 'Engine and toolchain',
  'state.current': 'Current',
  'state.update': 'Update available',
  'state.decision': 'Needs a decision',
  'state.unpinned': 'Not pinned',
  'state.installed': 'Installed',
  'state.notInstalled': 'Not installed',
  'state.needsAttention': 'Needs attention',
  'state.couldNotCheck': 'Could not check',
  'state.loading': 'Checking the declared source for each row.',
  'state.loadingNext': 'The first check runs automatically; no action is needed.',
  'state.rechecking':
    'Checking now. The rows below are from the last completed check; each row updates as the check finishes.',
  'state.partialOne': 'Could not check 1 row. Retry when its source is reachable.',
  'state.partial': 'Could not check {count} rows. Retry when their sources are reachable.',
  'state.error': 'The dependency check could not run.',
  'state.empty': 'No dependencies are recorded in this bundle.',
  'state.emptyNext':
    'The inventory is validated at release time; if this is unexpected, reinstall the bundle.',
  'state.degraded':
    'Every source could not be reached. The affected rows are unknown; retry the check.',
  'state.attemptFailed':
    'The latest attempt did not complete; affected rows report could not check.',
  'row.select': 'Select {name} for the update plan',
  'row.unpinned': 'Not pinned',
  'row.pinned': 'Pinned',
  'row.running': 'Running',
  'row.latest': 'Latest',
  'row.latestUnavailable': 'Latest unavailable',
  'row.targetLabel': 'Plan target',
  'row.presence': 'Machine',
  'row.notSelectable': 'Not selectable',
  'row.assess': 'Ask the agent to assess this release',
  'presence.installed': 'installed',
  'presence.installedAt': 'installed at {path}',
  'presence.notInstalled': 'not installed',
  'presence.unknown': 'could not check',
  'reason.range': 'a runtime window is reported, not updated',
  'reason.presence': 'a command is reported, not selected',
  'reason.current': 'it has no target',
  'reason.decision': 'a decision is required before it can be selected',
  'reason.unknown': 'the row could not be checked',
  'reason.unpinned': 'no version is pinned',
  'reason.notInstalled': 'the command is not installed',
  'reason.needsAttention': 'the running runtime is outside the supported window',
  'reason.notSelectable': 'its shape or state does not enter the plan',
  'reason.noCheck': 'Run the check first.',
  'reason.checking': 'Wait for the check to finish.',
  'reason.noSelection': 'Select at least one update.',
  'detail.result': 'Check result',
  'detail.owner': 'Owner',
  'detail.refresh': 'Refresh',
  'detail.refreshUnavailable': 'No concrete command: the check produced no target.',
  'detail.followUp': 'Then',
  'detail.release': 'Release',
  'detail.risk': 'Risk',
  'class.script': 'script',
  'class.edit': 'edit',
  'class.machine': 'machine',
  'plan.preview': 'Current handoff plan',
  'plan.copy': 'Copy plan',
  'confirm.title': 'Confirm the update plan',
  'confirm.assessTitle': 'Confirm the assessment request',
  'confirm.assessWrite': 'Add assessment request to composer',
  'confirm.occupied': 'The composer already holds text; the handoff will be added after it.',
  'confirm.empty': 'The plan will be placed in the empty composer.',
  'confirm.effects':
    'Nothing is installed by this handoff. A global install needs an application restart after the update is installed.',
  'confirm.cancel': 'Cancel',
  'confirm.write': 'Add plan to composer',
  'footer.selected': '{count} selected',
  'handoff.done':
    'The plan was added to the current session as one draft ({count} updates). Nothing was installed.',
  'notice.noSelection': 'Select at least one update before handing off a plan.',
  'notice.assessUnavailable': 'This release cannot be assessed: its version is not display-safe.',
  'notice.assessWritten': 'The assessment request was added to the composer.',
  'notice.copied': 'The update plan was copied to the clipboard.',
  'notice.copyUnavailable':
    'The clipboard is not available in this host; select the plan text instead.',
}

interface ClientContext {
  get(name: string): unknown
  effect(callback: () => () => void): () => void
}

interface SlotsFace {
  inject(key: string, callback: () => () => void): () => void
  register<TProps>(options: object, component: (props: TProps) => ReactNode): () => void
}

interface LocaleFace {
  register(namespace: string, locale: string, dictionary: Record<string, string>): () => void
  bind(namespace: string): Translate
}

interface ModulesFace {
  manifest?: { release?: { version?: unknown } }
}

/** The running DSH release from the client boot graph, when the host publishes one. */
export function runningRuntimeVersion(ctx: ClientContext): string | undefined {
  const modules = ctx.get('modules') as ModulesFace | undefined
  const version = modules?.manifest?.release?.version
  return typeof version === 'string' && validVersionText(version) ? version : undefined
}

function defaultRequest(ctx: ClientContext): SnapshotRequest {
  return async (refresh) => {
    const query = new URLSearchParams()
    if (refresh) query.set('refresh', '1')
    const runtime = runningRuntimeVersion(ctx)
    if (runtime !== undefined) query.set('dsh', runtime)
    const search = query.toString()
    const suffix = search === '' ? '' : `?${search}`
    const response = await fetch(`${LIST_PATH}${suffix}`, {
      headers: { accept: 'application/json' },
    })
    if (!response.ok) {
      throw new Error(`The dependency check failed (HTTP ${String(response.status)}).`)
    }
    return (await response.json()) as unknown
  }
}

/** Mount the settings section and its navigation icon. */
export function apply(
  ctx: ClientContext,
  options: { readonly request?: SnapshotRequest } = {},
): void {
  const slots = ctx.get('slots') as SlotsFace | undefined
  const locale = ctx.get('locale') as LocaleFace | undefined
  if (slots === undefined || locale === undefined) return
  ctx.effect(() => locale.register(NS, 'en', EN))
  const store = createDependenciesStore(options.request ?? defaultRequest(ctx))
  const handoff: ComposerHandoff = createHandoff(ctx)
  const handoffSource = createHandoffSource(ctx, handoff)
  ctx.effect(() => () => {
    handoffSource.dispose()
  })
  void store.load()

  ctx.effect(() =>
    slots.inject('settings.section.icon', () =>
      slots.register(
        { name: 'settings.section.icon', id: SECTION_ID, order: 17, locale: NS },
        (props: { size: number }) => <DependenciesIcon size={props.size} />,
      ),
    ),
  )

  ctx.effect(() =>
    slots.inject('settings.section', () => {
      let dispose: (() => void) | undefined
      let label = navLabel(store.getSnapshot().data)
      const mount = (): void => {
        dispose = slots.register(
          {
            name: 'settings.section',
            id: SECTION_ID,
            order: 17,
            label: () => navLabel(store.getSnapshot().data),
            locale: NS,
            inject: () => ({
              hooks: { snapshot: store, handoffAvailability: handoffSource },
              handoff,
              check: () => {
                void store.refresh()
              },
            }),
          },
          DependenciesPage,
        )
      }
      mount()
      const unsubscribe = store.subscribe(() => {
        const next = navLabel(store.getSnapshot().data)
        if (next === label) return
        label = next
        dispose?.()
        mount()
      })
      return () => {
        unsubscribe()
        dispose?.()
      }
    }),
  )
}
