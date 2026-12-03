import {
  buildFormModel,
  type MirrorSnapshot,
  type NamespaceView,
  type SettingsRow,
  type SettingsView,
} from '../src/client/model.ts'

/**
 * One projected schema envelope with every shape the page must classify:
 * boolean, bounded number, string, enum choice, one nested plain-object group,
 * an array, a map, an object union, an unknown shape, and a secret slot.
 */

export const SCHEMA = {
  uid: 100,
  refs: {
    '100': {
      type: 'object',
      meta: {},
      dict: {
        flag: 11,
        count: 12,
        name: 13,
        mode: 14,
        group: 15,
        list: 18,
        table: 19,
        shape: 20,
        token: 23,
        any: 24,
      },
    },
    '11': { type: 'boolean', meta: { default: true, description: 'A flag' } },
    '12': { type: 'number', meta: { default: 3, min: 0, max: 10, step: 1 } },
    '13': { type: 'string', meta: { default: 'dsh', description: 'A name' } },
    '14': { type: 'union', meta: { default: 'managed' }, list: [141, 142, 143] },
    '141': { type: 'const', meta: {}, value: 'managed' },
    '142': { type: 'const', meta: {}, value: 'all' },
    '143': { type: 'const', meta: {}, value: 'off' },
    '15': {
      type: 'object',
      meta: { default: {}, description: 'A group' },
      dict: { limit: 16, note: 17 },
    },
    '16': { type: 'number', meta: { default: 5, min: 0, max: 100 } },
    '17': { type: 'string', meta: { default: 'n' } },
    '18': { type: 'array', meta: { default: [] }, inner: 13 },
    '19': { type: 'dict', meta: { default: {} }, inner: 13 },
    '20': { type: 'union', meta: {}, list: [201, 202] },
    '201': { type: 'object', meta: {}, dict: { x: 21 } },
    '202': { type: 'object', meta: {}, dict: { y: 22 } },
    '21': { type: 'number', meta: {} },
    '22': { type: 'string', meta: {} },
    '23': { type: 'string', meta: { role: 'secret' } },
    '24': { type: 'any', meta: {} },
  },
} as const

/** The effective value of the fixture row. */
export const VALUE = {
  flag: true,
  count: 3,
  name: 'dsh',
  mode: 'managed',
  group: { limit: 5, note: 'n' },
  list: ['a'],
  table: { key: 'value' },
  shape: { x: 1 },
  any: 'anything',
}

/** The inherited (composition) value of the fixture row. */
export const BASE = {
  flag: true,
  count: 3,
  name: 'dsh',
  mode: 'managed',
  group: { limit: 5, note: 'n' },
  list: [],
  table: {},
  shape: { x: 1 },
}

/** One namespace view; tests override the layers they exercise. */
export function namespaceView(overrides: Partial<NamespaceView> = {}): NamespaceView {
  return {
    ns: 'dsh-studio-worktrees',
    schema: SCHEMA,
    value: VALUE,
    base: BASE,
    user: undefined,
    secrets: [{ path: ['token'], set: true }],
    revision: 3,
    ...overrides,
  }
}

/** One listed row built from a namespace view. */
export function settingsRow(overrides: Partial<NamespaceView> = {}): SettingsRow {
  const namespace = namespaceView(overrides)
  return {
    id: namespace.ns,
    name: 'Worktrees',
    revision: namespace.revision,
    value: namespace.value,
    base: namespace.base,
    user: namespace.user,
    secrets: namespace.secrets ?? [],
    writable: true,
    model: buildFormModel(namespace),
  }
}

/** One page view over the supplied rows. */
export function settingsViewOf(
  rows: readonly SettingsRow[],
  writable = true,
  knownRows: readonly SettingsRow[] = rows,
): SettingsView {
  return { status: 'ready', writable, canExport: true, stale: false, error: null, rows, knownRows }
}

/** One ready mirror snapshot over the supplied namespaces. */
export function mirrorOf(namespaces: readonly NamespaceView[], writable = true): MirrorSnapshot {
  return {
    status: 'ready',
    view: { writable, hasDocument: false, namespaces },
    error: null,
  }
}
