import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { defaultStatePath, resolveConfig } from '../src/host/config.js'
import { UPDATE_RETENTION_MS } from '../src/host/poll.js'
import {
  defaultState,
  type InboxEntry,
  MAX_ARCHIVED_TOPICS,
  parseState,
  StateStore,
  type TopicRecord,
} from '../src/host/state.js'

function tempPath(): string {
  return join(mkdtempSync(join(tmpdir(), 'dsh-telegram-state-')), 'state.json')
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
  it('is inert without a token, owner id, or chat id', () => {
    expect(resolveConfig(undefined).kind).toBe('inert')
    expect(resolveConfig({ token: 'secret' })?.kind).toBe('inert')
    expect(resolveConfig({ token: 'secret', ownerId: 42 }).kind).toBe('inert')
    expect(resolveConfig({ token: 'secret', ownerId: 42, chatId: -100 }).kind).toBe('active')
    expect(resolveConfig({ enabled: false, token: 'x', ownerId: 1, chatId: 2 }).kind).toBe('inert')
  })

  it('applies the documented defaults and rejects nonsensical overrides', () => {
    const resolved = resolveConfig({
      token: '  secret  ',
      ownerId: 42,
      chatId: -100,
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
    store.bind(-100)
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

  it('resets routing but keeps the bot offset when only the owner changes', () => {
    const path = tempPath()
    const store = new StateStore(path)
    store.confirmIdentity(900, 42)
    store.bind(-100)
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
    store.bind(-100)
    store.setAudience(true)
    expect(store.bindingMismatch(-100)).toBe(false)
    expect(store.bindingMismatch(-200)).toBe(true)
    const reopened = new StateStore(path)
    expect(reopened.state.boundChatId).toBe(-100)
    // A restored file is routing data, not proof this host verified the audience.
    expect(reopened.isDeliveryEnabled()).toBe(false)
    reopened.setAudience(true)
    expect(reopened.isDeliveryEnabled()).toBe(true)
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

  it('keeps the exact prompt text, resolved session id, thread, and request id in the journal', () => {
    const path = tempPath()
    const store = new StateStore(path)
    const entry: InboxEntry = {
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
    store.settle(11, 'delivered')
    store.advance()
    expect(store.state.offset).toBe(10)
    store.settle(10, 'delivered')
    store.advance()
    expect(store.state.offset).toBe(12)
    expect(store.state.inbox).toEqual([])
    expect(store.state.receipts).toHaveLength(2)
  })

  it('settles a rebind from durable receipts: admitted as delivered, never admitted as skipped', () => {
    const store = new StateStore(tempPath())
    store.save((state) => {
      state.receipts.push({
        updateId: 1,
        offset: 2,
        kind: 'prompt',
        status: 'settled',
        outcome: 'delivered',
        sessionId: 'admitted',
        createdAt: 0,
      })
      state.inbox.push({
        updateId: 2,
        offset: 3,
        kind: 'prompt',
        status: 'staged',
        sessionId: 'never-admitted',
        createdAt: 0,
      })
      state.topics['admitted'] = topic('admitted', false)
    })
    const report = store.settleForRebind()
    expect(report).toEqual({ delivered: 1, skipped: 1 })
    expect(store.state.topics).toEqual({})
    expect(store.state.inbox).toEqual([])
    expect(store.state.receipts).toEqual([])
    expect(store.state.boundChatId).toBeUndefined()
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
    store.bind(-100)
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

  it('keeps pending archive renames beyond the routing-map retention cap', () => {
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
    expect(Object.values(store.state.topics).filter((record) => record.archived)).toHaveLength(
      MAX_ARCHIVED_TOPICS + 1,
    )
    // Once a rename succeeds, ordinary retention applies again.
    store.save((state) => {
      const oldest = state.topics['archived-0']
      if (oldest !== undefined) delete oldest.archiveRenamePending
    })
    expect(Object.values(store.state.topics).filter((record) => record.archived)).toHaveLength(
      MAX_ARCHIVED_TOPICS,
    )
  })

  it('discards a redelivered update below the committed offset', () => {
    const store = new StateStore(tempPath())
    store.save((state) => {
      state.offset = 102
      state.uncommittedOffset = 102
    })
    store.stage([
      {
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
    store.settle(20, 'delivered')
    expect(store.advance()).toBe(21)
    expect(store.state.inbox.map((entry) => entry.updateId)).toEqual([21])
    store.settle(21, 'delivered')
    expect(store.advance()).toBe(22)

    // An earlier unsettled action stays queued and blocks retiring everything after it.
    const earlier = new StateStore(tempPath())
    earlier.stage([prompt(5), prompt(20)])
    earlier.settle(20, 'delivered')
    earlier.advance()
    expect(earlier.state.inbox.map((entry) => entry.updateId)).toEqual([5, 20])
    expect(earlier.state.receipts).toEqual([])
    earlier.settle(5, 'delivered')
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
    store.bind(-100)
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
      }
      state.topics.live = topic('live', false, MAX_ARCHIVED_TOPICS + 1)
    })
    expect(store.archiveTopic('live')?.archived).toBe(true)
    const archived = Object.values(store.state.topics).filter((record) => record.archived)
    expect(archived).toHaveLength(MAX_ARCHIVED_TOPICS)
    expect(Object.values(new StateStore(path).state.topics).filter((r) => r.archived)).toHaveLength(
      MAX_ARCHIVED_TOPICS,
    )
  })
})
