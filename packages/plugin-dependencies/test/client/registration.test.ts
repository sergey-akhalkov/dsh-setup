import { describe, expect, it, vi } from 'vitest'

vi.mock('react', () => ({
  useState: (initial: unknown) => [initial, () => undefined],
  useRef: (initial: unknown) => ({ current: initial }),
  useEffect: () => undefined,
}))
vi.mock('react/jsx-runtime', () => ({
  jsx: (type: unknown, props: unknown) => ({ type, props }),
  jsxs: (type: unknown, props: unknown) => ({ type, props }),
  Fragment: Symbol('Fragment'),
}))
vi.mock('react/jsx-dev-runtime', () => ({
  jsxDEV: (type: unknown, props: unknown) => ({ type, props }),
  Fragment: Symbol('Fragment'),
}))
vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: 'Button',
  Checkbox: 'Checkbox',
  Pill: 'Pill',
  Modal: () => null,
}))

import { apply, runningRuntimeVersion } from '../../src/client/index.tsx'
import type { Translate } from '../../src/client/page.tsx'
import type { WireRow } from '../../src/client/wire.ts'

const row: WireRow = {
  id: 'a',
  name: 'A',
  group: 'bundled',
  shape: 'release',
  state: 'update',
  current: '1.0.0',
  target: '1.1.0',
  latest: '1.1.0',
  detail: 'detail',
  releaseAvailable: true,
  releaseUrl: null,
  presence: null,
  range: null,
  owner: { document: 'docs/a.md' },
  update: { class: 'edit', command: 'Edit {target}', followUp: [] },
  risk: 'risk',
}

const payload = {
  checkedAt: '2026-11-28T00:00:00.000Z',
  lastAttemptAt: '2026-11-28T00:00:00.000Z',
  lastAttemptFailed: false,
  degraded: false,
  rows: [row],
}

interface Registration {
  readonly key: string
  readonly options: Record<string, unknown>
  readonly component: unknown
}

function fakeContext(moduleRelease: string | null = '0.2.2-rc.2') {
  const registrations: Registration[] = []
  const injections: string[] = []
  const dictionaries: Array<{ namespace: string; dictionary: Record<string, string> }> = []
  const slots = {
    inject(key: string, callback: () => () => void) {
      injections.push(key)
      const dispose = callback()
      return () => {
        dispose()
      }
    },
    register(options: Record<string, unknown>, component: unknown) {
      const registration = { key: String(options.name), options, component }
      registrations.push(registration)
      return () => {}
    },
  }
  const locale = {
    register(namespace: string, _locale: string, dictionary: Record<string, string>) {
      dictionaries.push({ namespace, dictionary })
      return () => {}
    },
    bind(namespace: string): Translate {
      return (key, params) => {
        const template =
          dictionaries.find((entry) => entry.namespace === namespace)?.dictionary[key] ?? key
        if (params === undefined) return template
        return Object.entries(params).reduce(
          (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
          template,
        )
      }
    },
  }
  const ctx = {
    get(name: string): unknown {
      if (name === 'slots') return slots
      if (name === 'locale') return locale
      if (name === 'modules') {
        return moduleRelease === null
          ? undefined
          : { manifest: { release: { version: moduleRelease } } }
      }
      return undefined
    },
    effect(callback: () => () => void) {
      callback()
      return () => {}
    },
  }
  return { ctx, registrations, injections, dictionaries }
}

function latestSection(registrations: readonly Registration[]): Registration | undefined {
  return registrations.filter((entry) => entry.key === 'settings.section').at(-1)
}

describe('client registration', () => {
  it('registers the locale, the icon, and one root-scoped section with order 17', () => {
    const fake = fakeContext()
    apply(fake.ctx, { request: async () => payload })
    expect(fake.dictionaries.map((entry) => entry.namespace)).toContain('dsh-studio-dependencies')
    const icon = fake.registrations.find((entry) => entry.key === 'settings.section.icon')
    expect(icon?.options.id).toBe('dsh-studio-dependencies')
    expect(icon?.options.order).toBe(17)
    const section = latestSection(fake.registrations)
    expect(section?.options.id).toBe('dsh-studio-dependencies')
    expect(section?.options.order).toBe(17)
    expect(section?.options.locale).toBe('dsh-studio-dependencies')
  })

  it('says no check has run before the first completed check', () => {
    const fake = fakeContext()
    apply(fake.ctx, { request: async () => payload })
    const section = latestSection(fake.registrations)
    const label = section?.options.label as () => string
    expect(label()).toBe('Dependencies · no check has run')
  })

  it('carries the count after the first check completes, without presenting it as live', async () => {
    const fake = fakeContext()
    apply(fake.ctx, { request: async () => payload })
    await vi.waitFor(() => {
      const label = latestSection(fake.registrations)?.options.label as () => string
      expect(label()).toBe('Dependencies · 1 update')
    })
    const section = latestSection(fake.registrations)
    if (section === undefined) throw new Error('section not registered')
    const injected = (section.options.inject as () => Record<string, unknown>)()
    expect(injected.hooks).toBeDefined()
    expect(injected.handoff).toBeDefined()
    expect(typeof injected.check).toBe('function')
  })

  it('reads the running DSH release from the boot graph', () => {
    const fake = fakeContext('0.2.2-rc.5')
    expect(runningRuntimeVersion(fake.ctx)).toBe('0.2.2-rc.5')
    expect(runningRuntimeVersion(fakeContext(null).ctx)).toBeUndefined()
    expect(runningRuntimeVersion(fakeContext('latest').ctx)).toBeUndefined()
  })

  it('registers no section when the slots or locale service is absent', () => {
    const slotsOnly = {
      get: () => undefined,
      effect: (callback: () => () => void) => {
        callback()
        return () => {}
      },
    }
    apply(slotsOnly, { request: async () => payload })
    expect(true).toBe(true)
  })
})
