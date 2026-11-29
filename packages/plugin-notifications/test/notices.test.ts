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
import { NoticesHost, type NoticesHostProps } from '../src/client/notice.tsx'
import { createNoticeStore, type NoticeState, type NoticeStore } from '../src/client/notices.ts'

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
  collect(props.children, found)
  return found
}

function render(store: NoticeStore) {
  const open = vi.fn()
  const focus = vi.fn()
  const dismiss = vi.fn()
  const props: NoticesHostProps = {
    useNotices: <T>(selector: (state: NoticeState) => T): T => selector(store.getSnapshot()),
    t,
    open,
    focus,
    dismiss,
  }
  return { tree: NoticesHost(props), open, focus, dismiss, store }
}

function buttonWith(rendered: ReturnType<typeof render>, title: string): Element {
  const found = collect(rendered.tree).find(
    (element) =>
      element.type === 'button' &&
      JSON.stringify(element.props.children).includes(JSON.stringify(title)),
  )
  if (found === undefined) throw new Error(`notice button ${title} missing`)
  return found
}

describe('notice store', () => {
  it('keeps a waiting entry sticky and expires finished entries', () => {
    const store = createNoticeStore()
    store.waiting('s1', 'a', 'approval', 'Session A')
    store.finished(['s2'], { s2: 'Session B' }, 1000)
    const waiting = store.getSnapshot().entries.find((entry) => entry.kind === 'waiting')
    const finished = store.getSnapshot().entries.find((entry) => entry.kind === 'finished')
    expect(waiting?.expiresAt).toBeUndefined()
    expect(finished?.expiresAt).toBe(9000)
    store.expire(8999)
    expect(store.getSnapshot().entries).toHaveLength(2)
    store.expire(9000)
    expect(store.getSnapshot().entries.map((entry) => entry.kind)).toEqual(['waiting'])
  })

  it('replaces the interaction in one actionable waiting notice', () => {
    const store = createNoticeStore()
    store.waiting('s1', 'a', 'approval', 'Session A')
    store.waiting('s1', 'b', 'question', 'Session A')
    expect(store.getSnapshot().entries).toHaveLength(1)
    expect(store.getSnapshot().entries[0]?.interactionKey).toBe('b')
    store.closeWaiting('s1', 'a')
    expect(store.getSnapshot().entries).toHaveLength(1)
    store.closeWaiting('s1', 'b')
    expect(store.getSnapshot().entries).toHaveLength(0)
  })

  it('names the count in one summary entry', () => {
    const store = createNoticeStore()
    store.finished(['a', 'b'], {}, 1000)
    expect(store.getSnapshot().entries[0]).toMatchObject({ kind: 'summary', count: 2 })
  })
})

describe('notice overlay', () => {
  it('opens the session on a waiting click and keeps the waiting notice', () => {
    const store = createNoticeStore()
    store.waiting('s1', 'a', 'approval', 'Session A')
    const rendered = render(store)
    const button = buttonWith(rendered, 'Session A')
    ;(button.props.onClick as () => void)()
    expect(rendered.open).toHaveBeenCalledWith('s1')
    expect(rendered.dismiss).not.toHaveBeenCalled()
  })

  it('leaves a waiting notice on Escape', () => {
    const store = createNoticeStore()
    store.waiting('s1', 'a', 'approval', 'Session A')
    const rendered = render(store)
    const button = buttonWith(rendered, 'Session A')
    ;(button.props.onKeyDown as (event: { key: string; stopPropagation(): void }) => void)({
      key: 'Escape',
      stopPropagation: vi.fn(),
    })
    expect(rendered.dismiss).not.toHaveBeenCalled()
  })

  it('opens a finished session and dismisses the entry', () => {
    const store = createNoticeStore()
    store.finished(['s2'], { s2: 'Session B' }, 1000)
    const rendered = render(store)
    const button = buttonWith(rendered, 'Session B')
    ;(button.props.onClick as () => void)()
    expect(rendered.open).toHaveBeenCalledWith('s2')
    expect(rendered.dismiss).toHaveBeenCalledTimes(1)
  })

  it('dismisses a finished notice on Escape', () => {
    const store = createNoticeStore()
    store.finished(['s2'], { s2: 'Session B' }, 1000)
    const rendered = render(store)
    const button = buttonWith(rendered, 'Session B')
    ;(button.props.onKeyDown as (event: { key: string; stopPropagation(): void }) => void)({
      key: 'Escape',
      stopPropagation: vi.fn(),
    })
    expect(rendered.dismiss).toHaveBeenCalledTimes(1)
  })

  it('fronts the window and opens nothing for a summary click', () => {
    const store = createNoticeStore()
    store.finished(['a', 'b'], {}, 1000)
    const rendered = render(store)
    const button = buttonWith(rendered, '2 sessions finished')
    ;(button.props.onClick as () => void)()
    expect(rendered.focus).toHaveBeenCalledTimes(1)
    expect(rendered.open).not.toHaveBeenCalled()
    expect(rendered.dismiss).toHaveBeenCalledTimes(1)
  })
})
