import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { defaultStatePath, MAX_TIMER_MS, resolveConfig } from '../src/host/config.js'
import { UPDATE_RETENTION_MS } from '../src/host/poll.js'
import {
  defaultState,
  entryKey,
  type InboxEntry,
  isPromptBearing,
  MAX_ARCHIVED_TOPICS,
  parseState,
  StateStore,
  type TopicRecord,
} from '../src/host/state.js'

function tempPath(): string {
  return join(mkdtempSync(join(tmpdir(), 'dsh-telegram-state-')), 'state.json')
}

/** The configured identity the migration compares a stored legacy binding with. */
const configuredBinding = {
  botId: 900,
  ownerId: 42,
  chatId: -100,
  instanceId: 'instance-a',
} as const

function promptEntry(stream: number, updateId: number): InboxEntry {
  return {
    stream,
    updateId,
    offset: updateId + 1,
    kind: 'prompt',
    status: 'staged',
    createdAt: 0,
    text: 'x',
    sessionId: 'session-a',
    requestId: `telegram-900-${String(stream)}-${String(updateId)}`,
  }
}

function topic(sessionId: string, archived: boolean, updatedAt = 0): TopicRecord {
  return {
    sessionId,
    threadId: archived ? null : 7,
    title: `Session ${sessionId.slice(0, 4)}`,
    status: archived ? 'failed' : 'active',
    retryConsumed: false,
    replacements: 0,
    archived,
    messageId: null,
    createdAt: 1,
    updatedAt,
  }
}

describe('telegram bridge configuration', () => {
  it('is inert without a token, owner id, chat id, or instance id', () => {
    expect(resolveConfig(undefined).kind).toBe('inert')
    expect(resolveConfig({ token: 'secret' })?.kind).toBe('inert')
    expect(resolveConfig({ token: 'secret', ownerId: 42 }).kind).toBe('inert')
    expect(resolveConfig({ token: 'secret', ownerId: 42, chatId: -100 }).kind).toBe('inert')
    expect(
      resolveConfig({ token: 'secret', ownerId: 42, chatId: -100, instanceId: 'instance-a' }).kind,
    ).toBe('active')
    expect(
      resolveConfig({
        enabled: false,
        token: 'x',
        ownerId: 1,
        chatId: 2,
        instanceId: 'instance-a',
      }).kind,
    ).toBe('inert')
  })

  it('trims the instance id and rejects an empty, over-long, or malformed one', () => {
    const resolved = resolveConfig({
      token: 'secret',
      ownerId: 42,
      chatId: -100,
      instanceId: '  instance-a.1_2-3  ',
    })
    expect(resolved.kind).toBe('active')
    if (resolved.kind !== 'active') return
    expect(resolved.config.instanceId).toBe('instance-a.1_2-3')

    for (const instanceId of ['', '   ', 'x'.repeat(65), 'bad id', 'bad/id', 'bad🙂']) {
      expect(resolveConfig({ token: 'secret', ownerId: 42, chatId: -100, instanceId }).kind).toBe(
        'inert',
      )
    }
  })

  it('applies the documented defaults and rejects nonsensical overrides', () => {
    const resolved = resolveConfig({
      token: '  secret  ',
      ownerId: 42,
      chatId: -100,
      instanceId: 'instance-a',
      pollTimeoutSec: 1000,
      maxTextChars: 99_999,
      approvalWaitMs: -5,
      questionTtlMs: 0,
      debounceMs: -1,
    })
    expect(resolved.kind).toBe('active')
    if (resolved.kind !== 'active') return
    expect(resolved.config.token).toBe('secret')
    expect(resolved.config.ownerId).toBe(42)
    expect(resolved.config.pollTimeoutSec).toBe(60)
    expect(resolved.config.maxTextChars).toBe(4096)
    expect(resolved.config.approvalWaitMs).toBe(120_000)
    expect(resolved.config.questionTtlMs).toBe(900_000)
    expect(resolved.config.debounceMs).toBe(400)
  })

  it('clamps the long timers to Node’s maximum delay', () => {
    const resolved = resolveConfig({
      token: 'secret',
      ownerId: 42,
      chatId: -100,
      instanceId: 'instance-a',
      approvalWaitMs: MAX_TIMER_MS + 1,
      questionTtlMs: MAX_TIMER_MS + 1,
    })
    expect(resolved.kind).toBe('active')
    if (resolved.kind !== 'active') return
    expect(resolved.config.approvalWaitMs).toBe(MAX_TIMER_MS)
    expect(resolved.config.questionTtlMs).toBe(MAX_TIMER_MS)
  })

  it('uses the documented poll and text defaults when omitted', () => {
    const resolved = resolveConfig({
      token: 'secret',
      ownerId: 42,
      chatId: -100,
      instanceId: 'instance-a',
    })
    expect(resolved.kind).toBe('active')
    if (resolved.kind !== 'active') return
    expect(resolved.config.pollTimeoutSec).toBe(30)
    expect(resolved.config.maxTextChars).toBe(3500)
  })

  it('keeps the state file inside the Harness home', () => {
    expect(defaultStatePath({ DSH_HOME: 'relative-home' }, 'ignored')).toBe(
      join('relative-home', '.dsh-setup-telegram.json'),
    )
    expect(defaultStatePath({}, join('owner-home'))).toBe(
      join('owner-home', '.dsh', '.dsh-setup-telegram.json'),
    )
  })
})

describe('durable bridge state', () => {
  it('resets routing when the token names a different bot', () => {
    const path = tempPath()
    const store = new StateStore(path)
    store.confirmIdentity(900, 42)
    store.bind(-100, 'instance-a')
    store.save((state) => {
      state.topics['session-a'] = topic('session-a', false)
      state.offset = 500
      state.uncommittedOffset = 500
    })
    const changed = new StateStore(path)
    const result = changed.confirmIdentity(901, 42)
    expect(result.reset).toBe(true)
    expect(result.reason).toBe('bot identity changed')
    expect(changed.state.botId).toBe(901)
    expect(changed.state.topics).toEqual({})
    expect(changed.state.offset).toBe(0)
    expect(changed.state.boundChatId).toBeUndefined()
  })

  it('keeps the instance id when a bot change resets routing', () => {
    const path = tempPath()
    const store = new StateStore(path)
    store.confirmIdentity(900, 42)
    store.bind(-100, 'instance-a')
    store.confirmIdentity(901, 42)
    expect(store.state.boundChatId).toBeUndefined()
    expect(store.state.botId).toBe(901)
    expect(store.state.instanceId).toBe('instance-a')
    expect(new StateStore(path).state.instanceId).toBe('instance-a')
  })

  it('resets routing but keeps the bot offset when only the owner changes', () => {
    const path = tempPath()
    const store = new StateStore(path)
    store.confirmIdentity(900, 42)
    store.bind(-100, 'instance-a')
    store.save((state) => {
      state.topics['session-a'] = topic('session-a', false)
      state.offset = 600
    })
    const result = store.confirmIdentity(900, 43)
    expect(result.reset).toBe(true)
    expect(store.state.boundChatId).toBeUndefined()
    expect(store.state.topics).toEqual({})
    expect(store.state.offset).toBe(600)
    expect(store.state.deliverySuspended).toBe(true)
  })

  it('detects a changed chat id and keeps delivery suspended until a rebind', () => {
    const path = tempPath()
    const store = new StateStore(path)
    store.confirmIdentity(900, 42)
    store.bind(-100, 'instance-a')
    store.setAudience(true)
    expect(store.bindingMismatch(-100, 'instance-a')).toBe(false)
    expect(store.bindingMismatch(-200, 'instance-a')).toBe(true)
    const reopened = new StateStore(path)
    expect(reopened.state.boundChatId).toBe(-100)
    // A restored file is routing data, not proof this host verified the audience.
    expect(reopened.isDeliveryEnabled()).toBe(false)
    reopened.setAudience(true)
    expect(reopened.isDeliveryEnabled()).toBe(true)
  })

  it('persists the configured instance with a fresh binding', () => {
    const path = tempPath()
    const store = new StateStore(path)
    store.confirmIdentity(900, 42)
    store.bind(-100, 'instance-a')
    expect(store.state.instanceId).toBe('instance-a')
    expect(store.state.boundChatId).toBe(-100)
    const reopened = new StateStore(path)
    expect(reopened.state.instanceId).toBe('instance-a')
    expect(reopened.state.boundChatId).toBe(-100)
  })

  it('loads a legacy state file without an instance id', () => {
    const path = tempPath()
    writeFileSync(
      path,
      JSON.stringify({ version: 1, botId: 900, ownerId: 42, boundChatId: -100, offset: 5 }),
    )
    const store = new StateStore(path)
    expect(store.state.instanceId).toBeUndefined()
    expect(store.state.boundChatId).toBe(-100)
    // A pre-instance binding is not a mismatch; adoption is the migration's call.
    expect(store.bindingMismatch(-100, 'instance-a')).toBe(false)
  })

  it('snapshots the raw stored binding before confirmIdentity fills it', () => {
    const path = tempPath()
    writeFileSync(
      path,
      JSON.stringify({ version: 1, ownerId: 42, instanceId: 'instance-b', boundChatId: -100 }),
    )
    const store = new StateStore(path)
    const stored = store.bindingSnapshot()
    // parseState cannot route a binding without its bot, but the raw values are
    // evidence that this was a legacy binding, not a fresh unbound file.
    expect(stored).toEqual({ ownerId: 42, instanceId: 'instance-b', boundChatId: -100 })
    expect(store.state.botId).toBeUndefined()
    expect(store.state.boundChatId).toBeUndefined()
    store.confirmIdentity(900, 42)
    // The identity write fills the bot; the snapshot stays the raw file.
    expect(store.bindingSnapshot()).toEqual(stored)
  })

  it('never adopts a legacy binding with a missing identity', async () => {
    const path = tempPath()
    writeFileSync(
      path,
      JSON.stringify({
        version: 1,
        botId: 900,
        boundChatId: -100,
        topics: { 'session-a': topic('session-a', false) },
        inbox: [promptEntry(0, 1)],
      }),
    )
    const store = new StateStore(path)
    const stored = store.bindingSnapshot()
    expect(stored).toEqual({ botId: 900, boundChatId: -100 })
    await store.migrateBinding(stored, configuredBinding)
    store.confirmIdentity(900, 42)
    // The configured owner id completed above must not turn this into a match.
    expect(store.state.instanceId).toBeUndefined()
    expect(store.state.boundChatId).toBeUndefined()
    expect(store.state.inbox).toEqual([])
  })

  it('adopts a complete legacy binding once and keeps its routing', async () => {
    const path = tempPath()
    writeFileSync(
      path,
      JSON.stringify({
        version: 1,
        botId: 900,
        ownerId: 42,
        boundChatId: -100,
        boundAt: 1,
        offset: 5,
        uncommittedOffset: 5,
        topics: { 'session-a': topic('session-a', false) },
        deliverySuspended: true,
      }),
    )
    const store = new StateStore(path)
    await store.migrateBinding(store.bindingSnapshot(), configuredBinding)
    store.confirmIdentity(900, 42)
    expect(store.state.instanceId).toBe('instance-a')
    expect(store.state.boundChatId).toBe(-100)
    expect(store.state.offset).toBe(5)
    expect(store.state.topics['session-a']?.threadId).toBe(7)

    // The next startup sees a complete instance binding and resets nothing.
    const reopened = new StateStore(path)
    await reopened.migrateBinding(reopened.bindingSnapshot(), configuredBinding)
    reopened.confirmIdentity(900, 42)
    expect(reopened.state.instanceId).toBe('instance-a')
    expect(reopened.state.boundAt).toBe(1)
    expect(reopened.state.topics['session-a']?.threadId).toBe(7)
    expect(reopened.state.pendingRebindReport).toBeUndefined()
  })

  it('does not adopt or overwrite a bound foreign instance', async () => {
    const path = tempPath()
    writeFileSync(
      path,
      JSON.stringify({
        version: 1,
        botId: 900,
        ownerId: 42,
        instanceId: 'instance-b',
        boundChatId: -100,
        boundAt: 1,
        topics: { 'session-a': topic('session-a', false) },
      }),
    )
    const store = new StateStore(path)
    await store.migrateBinding(store.bindingSnapshot(), configuredBinding)
    store.confirmIdentity(900, 42)
    expect(store.state.instanceId).toBe('instance-b')
    expect(store.state.boundChatId).toBe(-100)
    // The foreign routing is retired; only `/start` may rebind it.
    expect(store.state.topics).toEqual({})
  })

  it('writes the configured instance on a rebind', () => {
    const path = tempPath()
    const store = new StateStore(path)
    store.confirmIdentity(900, 42)
    store.bind(-100, 'instance-a')
    store.rebind(-200, 'instance-b', { stream: 0, updateId: 5, offset: 6 })
    expect(store.state.instanceId).toBe('instance-b')
    expect(store.state.boundChatId).toBe(-200)
    expect(new StateStore(path).state.instanceId).toBe('instance-b')
  })

  it('treats a different stored instance as a binding mismatch', () => {
    const store = new StateStore(tempPath())
    store.bind(-100, 'instance-a')
    expect(store.bindingMismatch(-100, 'instance-a')).toBe(false)
    expect(store.bindingMismatch(-100, 'instance-b')).toBe(true)
    expect(store.bindingMismatch(-200, 'instance-a')).toBe(true)
  })

  it('falls back to defaults for a corrupt or foreign file', () => {
    const path = tempPath()
    writeFileSync(path, '{not json')
    expect(new StateStore(path).state).toEqual(defaultState())
    writeFileSync(path, JSON.stringify({ version: 99, topics: { x: topic('x', false) } }))
    expect(new StateStore(path).state).toEqual(defaultState())
  })

  it('keeps a creating topic across a restart', () => {
    const path = tempPath()
    const store = new StateStore(path)
    store.save((state) => {
      state.topics['session-a'] = {
        ...topic('session-a', false),
        status: 'creating',
        threadId: null,
        retryConsumed: false,
      }
    })
    const reopened = new StateStore(path)
    const record = reopened.state.topics['session-a']
    expect(record?.status).toBe('creating')
    expect(record?.retryConsumed).toBe(false)
  })

  it('never evicts a live mapping and retires only archived mappings at the cap', () => {
    const path = tempPath()
    const store = new StateStore(path)
    store.save((state) => {
      state.topics.live = topic('live', false)
      for (let index = 0; index < MAX_ARCHIVED_TOPICS + 15; index += 1) {
        state.topics[`archived-${String(index)}`] = topic(`archived-${String(index)}`, true, index)
      }
    })
    expect(store.state.topics.live?.status).toBe('active')
    const archived = Object.values(store.state.topics).filter((record) => record.archived)
    expect(archived).toHaveLength(MAX_ARCHIVED_TOPICS)
    // The oldest archived mapping is the one retired.
    expect(store.state.topics['archived-0']).toBeUndefined()
    expect(store.state.topics[`archived-${String(MAX_ARCHIVED_TOPICS)}`]).toBeDefined()
    const reopened = new StateStore(path)
    expect(reopened.state.topics.live?.status).toBe('active')
  })

  it('keeps every live route above the archived cap', () => {
    const path = tempPath()
    const store = new StateStore(path)
    const total = MAX_ARCHIVED_TOPICS + 5
    store.save((state) => {
      for (let index = 0; index < total; index += 1) {
        const record = topic(`live-${String(index)}`, false)
        record.threadId = 100 + index
        state.topics[record.sessionId] = record
      }
    })
    const reopened = new StateStore(path)
    for (let index = 0; index < total; index += 1) {
      expect(reopened.state.topics[`live-${String(index)}`]?.threadId).toBe(100 + index)
    }
  })

  it('keeps the exact prompt text, resolved session id, thread, and request id in the journal', () => {
    const path = tempPath()
    const store = new StateStore(path)
    const entry: InboxEntry = {
      stream: 0,
      updateId: 700,
      offset: 701,
      kind: 'prompt',
      status: 'staged',
      createdAt: 1,
      text: 'please continue',
      sessionId: 'session-a',
      threadId: 12,
      requestId: 'telegram-700',
    }
    store.stage([entry])
    expect(store.state.uncommittedOffset).toBe(701)
    const reopened = new StateStore(path)
    expect(reopened.state.inbox).toEqual([entry])
    expect(reopened.state.offset).toBe(0)
  })

  it('advances the offset only across a settled contiguous prefix', () => {
    const store = new StateStore(tempPath())
    const prompt = (updateId: number): InboxEntry => ({
      stream: 0,
      updateId,
      offset: updateId + 1,
      kind: 'prompt',
      status: 'staged',
      createdAt: 0,
      text: 'x',
      sessionId: 'session-a',
      requestId: `telegram-${String(updateId)}`,
    })
    store.stage([prompt(10), prompt(11)])
    store.settle({ stream: 0, updateId: 11 }, 'delivered')
    store.advance()
    expect(store.state.offset).toBe(10)
    store.settle({ stream: 0, updateId: 10 }, 'delivered')
    store.advance()
    expect(store.state.offset).toBe(12)
    expect(store.state.inbox).toEqual([])
    expect(store.state.receipts).toHaveLength(2)
  })

  it('settles a rebind from durable receipts: admitted as delivered, never admitted as skipped', () => {
    const store = new StateStore(tempPath())
    store.save((state) => {
      state.receipts.push({
        stream: 0,
        updateId: 1,
        offset: 2,
        kind: 'prompt',
        status: 'settled',
        outcome: 'delivered',
        sessionId: 'admitted',
        createdAt: 0,
      })
      state.inbox.push({
        stream: 0,
        updateId: 2,
        offset: 3,
        kind: 'prompt',
        status: 'staged',
        sessionId: 'never-admitted',
        createdAt: 0,
      })
      state.topics['admitted'] = topic('admitted', false)
    })
    const report = store.settleForRebind(new Map([['0:2', 'skipped']]))
    expect(report).toEqual({ delivered: 1, skipped: 1 })
    expect(store.state.topics).toEqual({})
    expect(store.state.inbox).toEqual([])
    expect(store.state.receipts).toEqual([])
    expect(store.state.boundChatId).toBeUndefined()
  })

  it('settles a retired journal from per-entry admission and drops stale routing', async () => {
    const path = tempPath()
    const flushed = promptEntry(0, 8)
    const never = promptEntry(0, 9)
    writeFileSync(
      path,
      JSON.stringify({
        version: 1,
        botId: 900,
        ownerId: 42,
        instanceId: 'instance-b',
        boundChatId: -100,
        boundAt: 1,
        offset: 7,
        uncommittedOffset: 10,
        topics: { 'session-a': topic('session-a', false) },
        pendingNotices: [{ id: 'stale', chatId: -100, text: 'stale', createdAt: 0 }],
        archiveRenames: { 'session-a': { threadId: 7, title: 'Old', updatedAt: 1 } },
        inbox: [flushed, never],
        receipts: [],
        deliverySuspended: false,
      }),
    )
    const store = new StateStore(path)
    await store.migrateBinding(store.bindingSnapshot(), configuredBinding, async (entry) =>
      entry.updateId === flushed.updateId ? 'delivered' : 'skipped',
    )
    // A flushed legacy prompt reports delivered; a never-admitted one skipped.
    expect(store.state.pendingRebindReport).toEqual({ delivered: 1, skipped: 1 })
    expect(store.state.inbox).toEqual([])
    expect(store.state.topics).toEqual({})
    expect(store.state.pendingNotices).toEqual([])
    expect(store.state.archiveRenames).toEqual({})
    expect(store.state.deliverySuspended).toBe(true)
    // The stored foreign instance is kept; only `/start` may replace it.
    expect(store.state.instanceId).toBe('instance-b')
    expect(store.state.boundChatId).toBe(-100)
    // The settlement report stays durable until the rebind replaces it.
    expect(new StateStore(path).state.pendingRebindReport).toEqual({ delivered: 1, skipped: 1 })
  })

  it('drops a malformed inbox entry instead of resuming it', () => {
    const parsed = parseState({
      version: 1,
      inbox: [
        { updateId: 1, offset: 2, kind: 'prompt', status: 'staged' },
        { updateId: 'bad', offset: 2, kind: 'prompt', status: 'staged' },
      ],
    })
    expect(parsed.inbox).toEqual([])
  })

  it('keeps a stored mapping whose title is absent', () => {
    const parsed = parseState({
      version: 1,
      topics: {
        active: {
          sessionId: 'active',
          threadId: 8,
          status: 'active',
          retryConsumed: true,
          replacements: 0,
          archived: false,
          messageId: null,
          createdAt: 1,
          updatedAt: 1,
        },
        creating: {
          sessionId: 'creating',
          threadId: null,
          status: 'creating',
          retryConsumed: true,
          replacements: 0,
          archived: false,
          messageId: null,
          createdAt: 1,
          updatedAt: 1,
        },
      },
    })
    expect(parsed.topics.active?.threadId).toBe(8)
    expect(parsed.topics.active?.title).toBe('Untitled')
    expect(parsed.topics.creating?.status).toBe('creating')
    expect(parsed.topics.creating?.retryConsumed).toBe(true)
  })

  it('keeps every staged action across the inbox bound and a reload', () => {
    const path = tempPath()
    const store = new StateStore(path)
    const entries: InboxEntry[] = Array.from({ length: 501 }, (_value, index) => ({
      stream: 0,
      updateId: 1000 + index,
      offset: 1001 + index,
      kind: 'prompt',
      status: 'staged',
      createdAt: 0,
      text: 'x',
      sessionId: 'session-a',
      requestId: `telegram-${String(1000 + index)}`,
    }))
    store.stage(entries)
    expect(store.state.inbox).toHaveLength(501)
    expect(new StateStore(path).state.inbox).toHaveLength(501)
  })

  it('extends the monitoring deadline from the fetch time, not the drain completion', () => {
    let now = 0
    const store = new StateStore(tempPath(), () => now)
    store.bind(-100, 'instance-a')
    store.setAudience(true)
    now = 1000
    store.refreshAudienceDeadline(500)
    expect(store.state.audienceExpiresAt).toBe(500 + UPDATE_RETENTION_MS)
    // A fetch after the window closed cannot revive the verification.
    now = UPDATE_RETENTION_MS + 2000
    store.refreshAudienceDeadline(UPDATE_RETENTION_MS + 1000)
    expect(store.isDeliveryEnabled()).toBe(false)
  })

  it('drops restored inbox entries below the committed offset', () => {
    const parsed = parseState({
      version: 1,
      offset: 102,
      inbox: [
        {
          updateId: 1,
          offset: 2,
          kind: 'command',
          command: 'start',
          status: 'staged',
          args: { chatId: -100 },
        },
      ],
    })
    expect(parsed.inbox).toEqual([])
  })

  it('caps archived mappings and keeps the pending rename state separately', () => {
    const store = new StateStore(tempPath())
    store.save((state) => {
      for (let index = 0; index < MAX_ARCHIVED_TOPICS; index += 1) {
        const record = topic(`archived-${String(index)}`, true, index)
        record.threadId = 7
        record.archiveRenamePending = true
        state.topics[record.sessionId] = record
      }
      state.topics.live = topic('live', false, MAX_ARCHIVED_TOPICS + 1)
    })
    store.archiveTopic('live')
    // Pending renames do not bypass the mapping cap.
    expect(Object.values(store.state.topics).filter((record) => record.archived)).toHaveLength(
      MAX_ARCHIVED_TOPICS,
    )
    // The retired mapping's rename still retries from its separate record.
    expect(store.state.archiveRenames['archived-0']).toEqual({
      threadId: 7,
      title: 'Session arch',
      updatedAt: 0,
    })
    const reopened = new StateStore(store.path)
    expect(Object.values(reopened.state.topics).filter((record) => record.archived)).toHaveLength(
      MAX_ARCHIVED_TOPICS,
    )
    expect(reopened.state.archiveRenames['archived-0']?.threadId).toBe(7)
  })

  it('discards a redelivered update below the committed offset', () => {
    const store = new StateStore(tempPath())
    store.save((state) => {
      state.offset = 102
      state.uncommittedOffset = 102
    })
    store.stage([
      {
        stream: 0,
        updateId: 1,
        offset: 2,
        kind: 'ignore',
        status: 'staged',
        createdAt: 0,
      },
    ])
    expect(store.state.inbox).toEqual([])
    expect(store.state.offset).toBe(102)
  })

  it('advances across absent server-pruned update ids without dropping staged actions', () => {
    const store = new StateStore(tempPath())
    const prompt = (updateId: number): InboxEntry => ({
      stream: 0,
      updateId,
      offset: updateId + 1,
      kind: 'prompt',
      status: 'staged',
      createdAt: 0,
      text: 'x',
      sessionId: 'session-a',
      requestId: `telegram-${String(updateId)}`,
    })
    store.save((state) => {
      state.offset = 11
      state.uncommittedOffset = 11
    })
    store.stage([prompt(20), prompt(21)])
    store.settle({ stream: 0, updateId: 20 }, 'delivered')
    expect(store.advance()).toBe(21)
    expect(store.state.inbox.map((entry) => entry.updateId)).toEqual([21])
    store.settle({ stream: 0, updateId: 21 }, 'delivered')
    expect(store.advance()).toBe(22)

    // An earlier unsettled action stays queued and blocks retiring everything after it.
    const earlier = new StateStore(tempPath())
    earlier.stage([prompt(5), prompt(20)])
    earlier.settle({ stream: 0, updateId: 20 }, 'delivered')
    earlier.advance()
    expect(earlier.state.inbox.map((entry) => entry.updateId)).toEqual([5, 20])
    expect(earlier.state.receipts).toEqual([])
    earlier.settle({ stream: 0, updateId: 5 }, 'delivered')
    earlier.advance()
    expect(earlier.state.inbox).toEqual([])
    expect(earlier.state.receipts.map((entry) => entry.updateId)).toEqual([5, 20])
  })

  it('rejects a corrupt stored offset instead of retiring valid entries', () => {
    const parsed = parseState({
      version: 1,
      offset: 11,
      inbox: [
        { updateId: 10, offset: 100, kind: 'ignore', status: 'settled' },
        ...Array.from({ length: 10 }, (_value, index) => ({
          updateId: 11 + index,
          offset: 12 + index,
          kind: 'ignore',
          status: 'staged',
        })),
      ],
    })
    expect(parsed.inbox.map((entry) => entry.updateId)).toEqual([
      11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
    ])
  })

  it('expires a restored audience verification past the retention window', () => {
    let now = 0
    const store = new StateStore(tempPath(), () => now)
    store.bind(-100, 'instance-a')
    store.setAudience(true)
    expect(store.isDeliveryEnabled()).toBe(true)
    now = 24 * 60 * 60 * 1000
    expect(store.isDeliveryEnabled()).toBe(true)
    now += 1
    expect(store.isDeliveryEnabled()).toBe(false)
    store.refreshAudienceDeadline()
    expect(store.isDeliveryEnabled()).toBe(false)
    store.setAudience(true)
    expect(store.isDeliveryEnabled()).toBe(true)
  })

  it('applies the archived cap through archiveTopic itself', () => {
    const path = tempPath()
    const store = new StateStore(path)
    store.save((state) => {
      for (let index = 0; index < MAX_ARCHIVED_TOPICS; index += 1) {
        state.topics[`archived-${String(index)}`] = topic(`archived-${String(index)}`, true, index)
        state.ownerEcho[`archived-${String(index)}`] = index + 1
      }
      state.topics.live = topic('live', false, MAX_ARCHIVED_TOPICS + 1)
      state.ownerEcho.live = 99
    })
    expect(store.archiveTopic('live')?.archived).toBe(true)
    const archived = Object.values(store.state.topics).filter((record) => record.archived)
    expect(archived).toHaveLength(MAX_ARCHIVED_TOPICS)
    expect(Object.values(new StateStore(path).state.topics).filter((r) => r.archived)).toHaveLength(
      MAX_ARCHIVED_TOPICS,
    )
    // The oldest archived mapping and its watermark are retired together.
    expect(store.ownerEchoWatermark('archived-0')).toBeUndefined()
    expect(store.ownerEchoWatermark('live')).toBe(99)
  })

  it('claims the owner-echo watermark durably and only forward', () => {
    const path = tempPath()
    const store = new StateStore(path)
    expect(store.ownerEchoWatermark('session-a')).toBeUndefined()
    expect(store.claimOwnerEcho('session-a', 12)).toBe(true)
    expect(store.ownerEchoWatermark('session-a')).toBe(12)
    expect(store.claimOwnerEcho('session-a', 12)).toBe(false)
    expect(store.claimOwnerEcho('session-a', 11)).toBe(false)
    expect(store.claimOwnerEcho('session-a', 13)).toBe(true)
    expect(store.claimOwnerEcho('session-b', 3)).toBe(true)
    expect(new StateStore(path).state.ownerEcho).toEqual({ 'session-a': 13, 'session-b': 3 })
  })

  it('drops invalid persisted owner-echo watermarks', () => {
    const parsed = parseState({
      version: 1,
      ownerEcho: { 'session-a': 4, '': 5, 'session-b': -1, 'session-c': 'x', 'session-d': 2.5 },
    })
    expect(parsed.ownerEcho).toEqual({ 'session-a': 4 })
  })

  it('refuses an owner-echo claim after the state was retired', () => {
    const store = new StateStore(tempPath())
    store.revoke()
    expect(() => store.claimOwnerEcho('session-a', 6)).toThrow()
  })

  it('prunes every owner-echo watermark when a rebind retires the topics', () => {
    const path = tempPath()
    const store = new StateStore(path)
    store.confirmIdentity(900, 42)
    store.bind(-100, 'instance-a')
    store.claimOwnerEcho('session-a', 5)
    store.settleForRebind(new Map())
    expect(store.state.ownerEcho).toEqual({})
    expect(new StateStore(path).state.ownerEcho).toEqual({})
  })

  it('restores every pending entry from every stream after a reset', () => {
    const path = tempPath()
    const store = new StateStore(path)
    store.save((state) => {
      state.stream = 2
      state.offset = 4
      state.uncommittedOffset = 4
    })
    store.stage([promptEntry(0, 90), promptEntry(1, 5), promptEntry(2, 9)])
    const reopened = new StateStore(path)
    expect(reopened.state.stream).toBe(2)
    expect(reopened.state.inbox.map((entry) => [entry.stream, entry.updateId])).toEqual([
      [0, 90],
      [1, 5],
      [2, 9],
    ])
  })

  it('dedupes by stream and update id across a reset', () => {
    const path = tempPath()
    const store = new StateStore(path)
    store.save((state) => {
      state.stream = 1
      state.offset = 0
    })
    store.stage([promptEntry(0, 5), promptEntry(1, 5)])
    store.stage([promptEntry(0, 5), promptEntry(1, 5)])
    expect(store.state.inbox.map((entry) => [entry.stream, entry.updateId])).toEqual([
      [0, 5],
      [1, 5],
    ])
  })

  it('advances only the current stream cursor and never from staging or an old stream', () => {
    const store = new StateStore(tempPath())
    store.save((state) => {
      state.stream = 1
      state.offset = 3
      state.uncommittedOffset = 3
    })
    store.stage([promptEntry(1, 7), promptEntry(0, 4)])
    // Staging is not settlement: the getUpdates offset stays the settled prefix.
    expect(store.state.offset).toBe(3)
    store.settle({ stream: 0, updateId: 4 }, 'delivered')
    store.advance()
    expect(store.state.offset).toBe(3)
    expect(store.state.inbox.map((entry) => [entry.stream, entry.updateId])).toEqual([[1, 7]])
    store.settle({ stream: 1, updateId: 7 }, 'delivered')
    store.advance()
    expect(store.state.offset).toBe(8)
  })

  it('preserves later same-page commands for the new group across a rebind', () => {
    const store = new StateStore(tempPath())
    store.save((state) => {
      state.offset = 10
      state.inbox.push(promptEntry(0, 9), {
        stream: 0,
        updateId: 10,
        offset: 11,
        kind: 'command',
        command: 'start',
        status: 'staged',
        createdAt: 0,
        args: { chatId: -200 },
      })
      state.inbox.push({
        stream: 0,
        updateId: 11,
        offset: 12,
        kind: 'command',
        command: 'panel',
        status: 'staged',
        createdAt: 0,
      })
    })
    const report = store.rebind(
      -200,
      'instance-a',
      { stream: 0, updateId: 10, offset: 11 },
      new Map([['0:9', 'skipped']]),
    )
    expect(report).toEqual({ delivered: 0, skipped: 1 })
    expect(store.state.boundChatId).toBe(-200)
    expect(store.state.offset).toBe(11)
    expect(store.state.inbox.map((entry) => entry.command)).toEqual(['panel'])
  })

  it('clears an incomplete restored binding and keeps a complete one', () => {
    const incomplete = parseState({
      version: 1,
      botId: 900,
      boundChatId: -100,
      offset: 5,
    })
    expect(incomplete.boundChatId).toBeUndefined()
    const complete = parseState({
      version: 1,
      botId: 900,
      ownerId: 42,
      boundChatId: -100,
    })
    expect(complete.boundChatId).toBe(-100)
  })

  it('retires deferred archive renames on a rebind and an owner change', () => {
    const store = new StateStore(tempPath())
    store.confirmIdentity(900, 42)
    store.bind(-100, 'instance-a')
    store.save((state) => {
      state.archiveRenames.old = { threadId: 7, title: 'old title', updatedAt: 1 }
      state.ownerEcho.old = 7
    })
    store.rebind(-200, 'instance-a', { stream: 0, updateId: 5, offset: 6 })
    expect(store.state.archiveRenames).toEqual({})
    expect(store.state.ownerEcho).toEqual({})
    store.save((state) => {
      state.archiveRenames.stale = { threadId: 7, title: 'stale title', updatedAt: 1 }
      state.ownerEcho.stale = 8
    })
    store.confirmIdentity(900, 43)
    expect(store.state.archiveRenames).toEqual({})
    expect(store.state.ownerEcho).toEqual({})
  })

  it('preserves later-stream entries and the current cursor for an older /start', () => {
    const store = new StateStore(tempPath())
    store.confirmIdentity(900, 42)
    store.bind(-100, 'instance-a')
    store.save((state) => {
      state.stream = 1
      state.offset = 50
      state.uncommittedOffset = 60
      state.inbox = [
        {
          stream: 0,
          updateId: 10,
          offset: 11,
          kind: 'command',
          command: 'start',
          status: 'staged',
          createdAt: 0,
          args: { chatId: -200 },
        },
        {
          stream: 1,
          updateId: 60,
          offset: 61,
          kind: 'command',
          command: 'sessions',
          status: 'staged',
          createdAt: 0,
          sourceChatId: -200,
        },
      ]
    })
    store.rebind(-200, 'instance-a', { stream: 0, updateId: 10, offset: 11 })
    expect(store.state.stream).toBe(1)
    expect(store.state.offset).toBe(50)
    expect(store.state.inbox.map((entry) => entry.command)).toEqual(['sessions'])
    expect(store.state.uncommittedOffset).toBe(61)
  })

  it('restores an active mapping without a thread as a retryable failure', () => {
    const parsed = parseState({
      version: 1,
      topics: {
        broken: { sessionId: 'broken', threadId: null, title: 'Broken', status: 'active' },
      },
    })
    expect(parsed.topics.broken?.status).toBe('failed')
    expect(parsed.topics.broken?.lastError).toContain('no thread')
  })

  it('retires a legacy pending notice without a provable group binding', () => {
    const parsed = parseState({
      version: 1,
      pendingNotices: [{ text: 'legacy unscoped' }, { text: 'scoped', chatId: -100, threadId: 5 }],
    })
    expect(parsed.pendingNotices).toHaveLength(1)
    expect(parsed.pendingNotices[0]?.chatId).toBe(-100)
    expect(parsed.pendingNotices[0]?.text).toBe('scoped')
  })

  it('discards binding-scoped routes when a named binding cannot be restored', () => {
    const parsed = parseState({
      version: 1,
      boundChatId: -100,
      offset: 5,
      topics: {
        s: { sessionId: 's', threadId: 7, title: 'Old route', status: 'active' },
      },
      pendingNotices: [{ text: 'old route', chatId: -100 }],
      archiveRenames: { s: { threadId: 7, title: 'Old route', updatedAt: 0 } },
      ownerEcho: { s: 9 },
    })
    expect(parsed.boundChatId).toBeUndefined()
    expect(parsed.topics).toEqual({})
    expect(parsed.pendingNotices).toEqual([])
    expect(parsed.archiveRenames).toEqual({})
    expect(parsed.ownerEcho).toEqual({})
  })

  it('keeps deferred archive edits beyond the routing cap and reported identities', () => {
    const store = new StateStore(tempPath())
    store.save((state) => {
      for (let index = 0; index < 101; index += 1) {
        state.archiveRenames[`session-${String(index)}`] = {
          threadId: 100 + index,
          title: `Archived ${String(index)}`,
          updatedAt: index,
        }
      }
      state.archiveReported = Array.from({ length: 300 }, (_value, index) => `0:${String(index)}`)
    })
    expect(Object.keys(store.state.archiveRenames)).toHaveLength(101)
    expect(store.state.archiveReported).toHaveLength(300)
    const reopened = new StateStore(store.path)
    expect(Object.keys(reopened.state.archiveRenames)).toHaveLength(101)
    expect(reopened.state.archiveReported).toHaveLength(300)
  })

  it('retires later-stream actions staged from the old group on rebind', () => {
    const store = new StateStore(tempPath())
    store.confirmIdentity(900, 42)
    store.bind(-100, 'instance-a')
    store.save((state) => {
      state.stream = 1
      state.offset = 1
      state.inbox = [
        {
          stream: 1,
          updateId: 5,
          offset: 6,
          kind: 'callback',
          callbackData: 'panel',
          status: 'staged',
          createdAt: 0,
          sourceChatId: -100,
        },
        {
          stream: 0,
          updateId: 1,
          offset: 2,
          kind: 'command',
          command: 'start',
          addresseeValidated: true,
          status: 'staged',
          createdAt: 0,
          sourceChatId: -200,
          args: { chatId: -200 },
        },
      ]
    })
    store.rebind(-200, 'instance-a', { stream: 0, updateId: 1, offset: 2 })
    expect(store.state.inbox).toEqual([])
    expect(store.state.boundChatId).toBe(-200)
  })

  it('preserves the last update time across a bind and a rebind', () => {
    const store = new StateStore(tempPath())
    store.save((state) => {
      state.lastUpdateAt = 1234
    })
    store.bind(-100, 'instance-a')
    expect(store.state.lastUpdateAt).toBe(1234)
    store.bind(-200, 'instance-a')
    expect(store.state.lastUpdateAt).toBe(1234)
  })

  it('blocks writes when the state file exists but cannot be read', () => {
    const path = tempPath()
    mkdirSync(path)
    const store = new StateStore(path)
    expect(store.state).toEqual(defaultState())
    expect(() => store.save()).toThrow()
  })

  it('rejects invalid persisted offsets, threads, and staged receipts', () => {
    const parsed = parseState({
      version: 1,
      offset: 1.5,
      uncommittedOffset: -2,
      inbox: [
        {
          updateId: 1,
          offset: 2,
          kind: 'prompt',
          status: 'staged',
          text: 'x',
          sessionId: 's',
          requestId: 'r',
          threadId: -4,
        },
        {
          updateId: 2,
          offset: 3,
          kind: 'ignore',
          status: 'staged',
          threadId: 1.25,
        },
      ],
      receipts: [
        { updateId: 3, offset: 4, kind: 'ignore', status: 'staged' },
        { updateId: 4, offset: 5, kind: 'prompt', status: 'settled' },
      ],
    })
    expect(parsed.offset).toBe(0)
    expect(parsed.uncommittedOffset).toBe(0)
    // The invalid prompt is dropped; a non-prompt keeps its entry without the thread.
    expect(parsed.inbox.map((entry) => [entry.kind, entry.updateId, entry.threadId])).toEqual([
      ['ignore', 2, undefined],
    ])
    expect(parsed.receipts).toEqual([])
  })

  it('starts receipt totals from retained receipts and settled entries on load', () => {
    const parsed = parseState({
      version: 1,
      deliveredSinceBind: 0,
      skippedSinceBind: 0,
      receipts: [
        {
          updateId: 3,
          offset: 4,
          kind: 'prompt',
          status: 'settled',
          outcome: 'delivered',
          sessionId: 's',
          text: 'delivered',
          requestId: 'r1',
          createdAt: 0,
        },
      ],
      inbox: [
        {
          updateId: 5,
          offset: 6,
          kind: 'prompt',
          status: 'settled',
          outcome: 'skipped',
          sessionId: 's',
          text: 'skipped',
          requestId: 'r2',
          createdAt: 0,
        },
      ],
    })
    expect(parsed.deliveredSinceBind).toBe(1)
    expect(parsed.skippedSinceBind).toBe(1)
  })
})

describe('staged /new operation state', () => {
  function newCommand(overrides: Partial<InboxEntry> = {}): InboxEntry {
    return {
      stream: 0,
      updateId: 4,
      offset: 5,
      kind: 'command',
      command: 'new',
      addresseeValidated: true,
      status: 'staged',
      createdAt: 0,
      text: 'Build the parser\nwith tests',
      sessionId: 'created-1',
      requestId: 'telegram-new-900-0-4',
      args: {
        creation: 'created',
        topic: 'failed',
        admission: 'delivered',
        confirmation: 'claimed',
        notice: 1,
      },
      ...overrides,
    }
  }

  it('reloads the command, its idea, identity, and phase flags', () => {
    const path = tempPath()
    const store = new StateStore(path)
    store.stage([newCommand()])
    const reloaded = new StateStore(path)
    const entry = reloaded.state.inbox[0]
    expect(entry?.command).toBe('new')
    expect(entry?.text).toBe('Build the parser\nwith tests')
    expect(entry?.sessionId).toBe('created-1')
    expect(entry?.requestId).toBe('telegram-new-900-0-4')
    expect(entry?.args).toEqual({
      creation: 'created',
      topic: 'failed',
      admission: 'delivered',
      confirmation: 'claimed',
      notice: 1,
    })
  })

  it('reloads the dedicated-topic marker that suppresses the automatic retry', () => {
    const path = tempPath()
    const store = new StateStore(path)
    store.save((state) => {
      state.topics['created-1'] = {
        sessionId: 'created-1',
        threadId: null,
        title: 'Untitled',
        status: 'failed',
        retryConsumed: false,
        replacements: 0,
        archived: false,
        messageId: null,
        createdAt: 0,
        updatedAt: 0,
        lastAttempt: 'unknown',
        newOperation: true,
      }
    })
    const record = new StateStore(path).state.topics['created-1']
    expect(record?.newOperation).toBe(true)
    expect(record?.lastAttempt).toBe('unknown')
  })

  it('counts a prompt-bearing /new like a prompt in settlements and rebind reports', () => {
    const store = new StateStore(tempPath())
    store.stage([newCommand()])
    const staged = store.state.inbox[0]
    expect(staged).toBeDefined()
    if (staged === undefined) return
    expect(isPromptBearing(staged)).toBe(true)
    expect(isPromptBearing({ ...staged, sessionId: undefined })).toBe(false)
    store.settle(staged, 'delivered')
    expect(store.state.deliveredSinceBind).toBe(1)

    const second = new StateStore(tempPath())
    second.stage([newCommand({ updateId: 8, offset: 9 })])
    const report = second.settleForRebind(new Map([[entryKey(0, 8), 'delivered']]))
    expect(report).toEqual({ delivered: 1, skipped: 0 })
    expect(second.state.inbox).toEqual([])

    const third = new StateStore(tempPath())
    third.stage([newCommand({ updateId: 9, offset: 10 })])
    const skipped = third.settleForRebind(new Map([[entryKey(0, 9), 'skipped']]))
    expect(skipped).toEqual({ delivered: 0, skipped: 1 })
  })
})
