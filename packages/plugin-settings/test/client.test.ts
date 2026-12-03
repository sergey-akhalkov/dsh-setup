import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const packageDir = fileURLToPath(new URL('..', import.meta.url))

interface Registration {
  readonly id: string
  readonly factory: (require: (id: string) => unknown) => {
    readonly inject?: string[]
    readonly apply?: (ctx: unknown) => void
    readonly SectionIcon?: (props: { size: number; active?: boolean }) => unknown
    readonly SettingsPage?: (props: unknown) => unknown
  }
}

interface SlotCall {
  readonly name: string
  readonly options: Record<string, unknown>
  readonly component: unknown
}

function loadClient(): Registration {
  const file = join(packageDir, 'lib', 'client.js')
  if (!existsSync(file)) throw new Error('run `pnpm build` before this test')
  const code = readFileSync(file, 'utf8')
  let registration: Registration | undefined
  const window = {
    __ModuleLoader__: {
      load(value: Registration): void {
        registration = value
      },
    },
  }
  new Function('window', code)(window)
  if (registration === undefined) throw new Error('the client bundle did not register a module')
  return registration
}

function primitives(): Record<string, unknown> {
  const component = (name: string) => (props: Record<string, unknown>) => ({ type: name, props })
  return {
    Button: component('Button'),
    Checkbox: component('Checkbox'),
    Input: component('Input'),
    IconSlidersTwoOutlineMedium: component('IconSlidersTwoOutlineMedium'),
  }
}

function moduleOf(): ReturnType<Registration['factory']> {
  const jsx = (type: unknown, props: unknown) => ({ type, props: props ?? {} })
  return loadClient().factory((id) => {
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitives()
    if (id === 'react/jsx-runtime' || id === 'react/jsx-dev-runtime') {
      return { jsx, jsxs: jsx, jsxDEV: jsx, Fragment: Symbol('Fragment') }
    }
    if (id === 'react') {
      return {
        useState: (initial: unknown) => [
          typeof initial === 'function' ? (initial as () => unknown)() : initial,
          () => undefined,
        ],
      }
    }
    return {}
  })
}

interface FakeContextCalls {
  locale: Array<{ namespace: string; locale: string; dictionary: Record<string, string> }>
  injected: string[]
  slots: SlotCall[]
  ensured: number
  effects: number
}

function fakeContext(options: { withSettings?: boolean } = {}): {
  ctx: unknown
  calls: FakeContextCalls
  face: { getSnapshot(): unknown; subscribe(): () => void; ensure(): Promise<void> }
} {
  const calls: FakeContextCalls = { locale: [], injected: [], slots: [], ensured: 0, effects: 0 }
  const face = {
    getSnapshot: () => ({
      status: 'ready',
      view: { writable: true, hasDocument: false, namespaces: [] },
      error: null,
    }),
    subscribe: () => () => undefined,
    ensure: async () => undefined,
  }
  const settings = {
    describe: () => ({
      ...face,
      ensure: async () => {
        calls.ensured += 1
      },
    }),
    get: () => ({ getSnapshot: () => ({ writable: true }), mutate: async () => true }),
  }
  const slots = {
    inject(key: string, callback: () => () => void) {
      calls.injected.push(key)
      return callback()
    },
    register(options: Record<string, unknown>, component: unknown) {
      calls.slots.push({ name: String(options.name), options, component })
      return () => undefined
    },
  }
  const locale = {
    register(namespace: string, id: string, dictionary: Record<string, string>) {
      calls.locale.push({ namespace, locale: id, dictionary })
      return () => undefined
    },
    bind: () => (key: string) => key,
  }
  const services: Record<string, unknown> = { slots, locale }
  if (options.withSettings !== false) services.configForms = settings
  const ctx = {
    get: (name: string) => services[name],
    effect: (callback: () => () => void) => {
      calls.effects += 1
      callback()
      return () => undefined
    },
  }
  return { ctx, calls, face }
}

describe('settings Client half', () => {
  it('registers the package module with the settings services', () => {
    const registration = loadClient()
    const module = registration.factory(() => ({}))
    expect(registration.id).toBe('@dsh-studio/plugin-settings')
    expect(module.inject).toEqual(['slots', 'locale', 'configForms'])
  })

  it('registers the section and its icon with the expected ids and order', () => {
    const { ctx, calls } = fakeContext()
    moduleOf().apply?.(ctx)
    expect(calls.locale).toHaveLength(1)
    expect(calls.locale[0]).toMatchObject({ namespace: 'dsh-studio-settings', locale: 'en' })
    expect(calls.locale[0]?.dictionary.nav).toBe('DSH setup')
    expect(calls.injected).toEqual(['settings.section', 'settings.section.icon'])
    const section = calls.slots.find((call) => call.name === 'settings.section')
    expect(section?.options).toMatchObject({
      name: 'settings.section',
      id: 'dsh-studio',
      order: 40,
    })
    expect(
      calls.slots.find((call) => call.name === 'settings.section.icon')?.options,
    ).toMatchObject({
      name: 'settings.section.icon',
      id: 'dsh-studio',
    })
    expect(calls.ensured).toBe(1)
  })

  it('binds the config service and the describe mirror to the page', () => {
    const { ctx, calls } = fakeContext()
    moduleOf().apply?.(ctx)
    const section = calls.slots.find((call) => call.name === 'settings.section')
    const inject = section?.options.inject as (() => Record<string, unknown>) | undefined
    const injected = inject?.()
    expect(injected?.configForms).toBeDefined()
    expect(injected?.hooks).toMatchObject({
      settings: expect.objectContaining({ subscribe: expect.any(Function) }),
    })
  })

  it('registers nothing when the settings client service is absent', () => {
    const { ctx, calls } = fakeContext({ withSettings: false })
    expect(() => moduleOf().apply?.(ctx)).not.toThrow()
    expect(calls.slots).toEqual([])
    expect(calls.injected).toEqual([])
  })

  it('renders the navigation icon from the shipped primitives', () => {
    const module = moduleOf()
    const icon = module.SectionIcon?.({ size: 16 }) as {
      type: string
      props: { children: { type: unknown; props: Record<string, unknown> } }
    }
    expect(icon.type).toBe('span')
    const child = icon.props.children
    const rendered =
      typeof child.type === 'function'
        ? (child.type as (props: Record<string, unknown>) => unknown)(child.props)
        : child
    expect(rendered).toMatchObject({ type: 'IconSlidersTwoOutlineMedium', props: { size: 16 } })
  })
})
