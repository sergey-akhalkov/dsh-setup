import { describe, expect, it, vi } from 'vitest'

vi.mock('react/jsx-runtime', () => ({
  jsx: (type: unknown, props: Record<string, unknown> | null) => ({ type, props: props ?? {} }),
  jsxs: (type: unknown, props: Record<string, unknown> | null) => ({ type, props: props ?? {} }),
  jsxDEV: (type: unknown, props: Record<string, unknown> | null) => ({ type, props: props ?? {} }),
  Fragment: Symbol('Fragment'),
}))
vi.mock('react/jsx-dev-runtime', () => ({
  jsxDEV: (type: unknown, props: Record<string, unknown> | null) => ({ type, props: props ?? {} }),
  jsx: (type: unknown, props: Record<string, unknown> | null) => ({ type, props: props ?? {} }),
  jsxs: (type: unknown, props: Record<string, unknown> | null) => ({ type, props: props ?? {} }),
  Fragment: Symbol('Fragment'),
}))

import { EN, type Translate } from '../src/client/i18n.ts'
import type { NotificationPermissionState } from '../src/client/permission.ts'
import { createPreferences, type PreferenceStore } from '../src/client/preferences.ts'
import {
  type NotificationsSettingsProps,
  NotificationsSettingsRow,
} from '../src/client/settings.tsx'

const t: Translate = (key, params) => {
  const template = EN[key] ?? key
  if (params === undefined) return template
  return Object.entries(params).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
    template,
  )
}

interface Element {
  type: unknown
  props: Record<string, unknown>
}

function collect(node: unknown, found: Element[] = []): Element[] {
  if (node === null || typeof node !== 'object') return found
  if (Array.isArray(node)) {
    for (const child of node) collect(child, found)
    return found
  }
  const element = node as { type?: unknown; props?: unknown }
  if (element.type === undefined || element.props === null) return found
  const props = element.props as Record<string, unknown>
  found.push({ type: element.type, props })
  if (typeof element.type === 'function') {
    const component = element.type as (value: Record<string, unknown>) => unknown
    collect(component(props), found)
    return found
  }
  collect(props.children, found)
  return found
}

function render(
  preferences: PreferenceStore,
  permissionState: NotificationPermissionState,
): {
  tree: unknown
  setPreference: ReturnType<typeof vi.fn>
  requestPermission: ReturnType<typeof vi.fn>
} {
  const setPreference = vi.fn()
  const requestPermission = vi.fn()
  const props: NotificationsSettingsProps = {
    usePreferences: <T>(selector: (value: ReturnType<PreferenceStore['getSnapshot']>) => T): T =>
      selector(preferences.getSnapshot()),
    usePermission: <T>(selector: (value: NotificationPermissionState) => T): T =>
      selector(permissionState),
    t,
    setPreference,
    requestPermission,
  }
  return { tree: NotificationsSettingsRow(props), setPreference, requestPermission }
}

describe('settings preference row', () => {
  it('renders the three switches on for a fresh store', () => {
    const view = render(createPreferences(undefined), 'granted')
    const inputs = collect(view.tree).filter((element) => element.type === 'input')
    expect(inputs).toHaveLength(3)
    expect(inputs.map((input) => input.props.checked)).toEqual([true, true, true])
    expect(collect(view.tree).find((element) => element.type === 'button')).toBeUndefined()
  })

  it('routes a switch change to the store', () => {
    const view = render(createPreferences(undefined), 'granted')
    const inputs = collect(view.tree).filter((element) => element.type === 'input')
    const second = inputs[1]
    if (second === undefined) throw new Error('the sound switch is missing')
    ;(second.props.onChange as (event: { currentTarget: { checked: boolean } }) => void)({
      currentTarget: { checked: false },
    })
    expect(view.setPreference).toHaveBeenCalledWith('sound', false)
  })

  it('offers the permission control only while the permission is unset', () => {
    const unset = render(createPreferences(undefined), 'default')
    const control = collect(unset.tree).find((element) => element.type === 'button')
    if (control === undefined) throw new Error('the permission control is missing')
    ;(control.props.onClick as () => void)()
    expect(unset.requestPermission).toHaveBeenCalledTimes(1)

    for (const state of ['granted', 'denied', 'unsupported'] as const) {
      const view = render(createPreferences(undefined), state)
      expect(collect(view.tree).find((element) => element.type === 'button')).toBeUndefined()
    }
  })

  it('states the denied and unsupported reasons', () => {
    const denied = collect(render(createPreferences(undefined), 'denied').tree).find(
      (element) => element.type === 'p',
    )
    expect(JSON.stringify(denied?.props.children)).toContain('blocked')
    const unsupported = collect(render(createPreferences(undefined), 'unsupported').tree).find(
      (element) => element.type === 'p',
    )
    expect(JSON.stringify(unsupported?.props.children)).toContain('no system notifications')
  })
})
