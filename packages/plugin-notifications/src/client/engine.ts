/**
 * The pure attention engine: turns session observations into finished and
 * waiting signals under the channel-precedence matrix. It owns the debounce,
 * the coalescing window, the keyed waiting reconciliation, and the two title
 * traces; it performs no I/O, so every rule is testable with a fake clock.
 *
 * The facts passed with each step are the live delivery conditions: master
 * switch, channel switches, focus, the active main panel, the retained session,
 * and the permission/audio state. Delivery rechecks those facts again before a
 * queued burst, so a decision made at enqueue time cannot surface later.
 */

/** A root session that goes from running to stopped signals after this quiet window. */
export const FINISH_DEBOUNCE_MS = 2000

/** A turn longer than this counts as long for the sound rule. */
export const LONG_TURN_MS = 15_000

/** Finished signals inside this window coalesce into one summary. */
export const BURST_WINDOW_MS = 5000

/** At most one sound plays inside this window. */
export const SOUND_RATE_LIMIT_MS = 5000

/** One pending interaction: `key` changes when the request is replaced. */
export interface PendingInteraction {
  readonly key: string
  readonly kind?: string
}

/** One session row the engine observes: status plus the catalog lineage facts. */
export interface SessionObservation {
  readonly id: string
  readonly running: boolean
  readonly pendingInteraction?: PendingInteraction
  readonly parentId?: string
  readonly origin?: string
}

/** The live conditions of one delivery decision. */
export interface AttentionFacts {
  readonly enabled: boolean
  readonly sound: boolean
  readonly system: boolean
  readonly notificationPermission: 'granted' | 'denied' | 'default' | 'unsupported'
  readonly hasNotification: boolean
  readonly audioUnlocked: boolean
  readonly hasAudio: boolean
  /** The window is focused and visible: `visibilityState` is not hidden. */
  readonly focused: boolean
  readonly conversationPanel: boolean
  readonly visibleSessionId?: string
}

/** The channels one delivered signal uses; the title trace is not listed. */
export interface ChannelPlan {
  readonly notice: boolean
  readonly system: boolean
  readonly sound: boolean
}

/** One thing the client must do, in emission order. */
export type AttentionEvent =
  | {
      readonly kind: 'waiting'
      readonly sessionId: string
      readonly key: string
      readonly interactionKind: string | undefined
      readonly channels: ChannelPlan
    }
  | { readonly kind: 'waiting-closed'; readonly sessionId: string; readonly key: string }
  | {
      readonly kind: 'finished'
      readonly sessionIds: readonly string[]
      readonly channels: ChannelPlan
    }

/** The two trace lifetimes: a waiting trace survives viewing, a finished one does not. */
export interface AttentionTrace {
  readonly sessions: readonly string[]
  readonly count: number
}

interface RunState {
  running: boolean
  startedAt: number | undefined
  /** The first observation already saw the turn running, so its start is unknown. */
  startedUnknown: boolean
}

interface PendingFinish {
  readonly due: number
  readonly long: boolean
}

interface Burst {
  readonly due: number
  readonly members: Map<string, { readonly long: boolean }>
  readonly order: string[]
}

/** The catalog root test: a projected child row carries a parent or a subagent origin. */
export function isRootSession(observation: SessionObservation): boolean {
  return observation.parentId === undefined && observation.origin !== 'subagent'
}

function viewing(facts: AttentionFacts, sessionId: string): boolean {
  return facts.focused && facts.conversationPanel && facts.visibleSessionId === sessionId
}

function canUseSystem(facts: AttentionFacts): boolean {
  return facts.system && facts.hasNotification && facts.notificationPermission === 'granted'
}

function canUseSound(facts: AttentionFacts): boolean {
  return facts.sound && facts.hasAudio && facts.audioUnlocked
}

/** The attention engine; feed it observations, then read events and due times. */
export class AttentionEngine {
  private readonly clock: () => number
  private readonly runs = new Map<string, RunState>()
  private readonly pending = new Map<string, PendingFinish>()
  private readonly waiting = new Map<string, string>()
  private readonly finishedTrace = new Set<string>()
  private readonly waitingTrace = new Map<string, string>()
  private burst: Burst | undefined
  private lastSoundAt: number | undefined
  private muted = false

  constructor(clock: () => number = Date.now) {
    this.clock = clock
  }

  /** The earliest time `flush` has work; the client schedules a timer for it. */
  nextDue(): number | undefined {
    let due: number | undefined
    for (const finish of this.pending.values()) {
      if (due === undefined || finish.due < due) due = finish.due
    }
    if (this.burst !== undefined && (due === undefined || this.burst.due < due)) {
      due = this.burst.due
    }
    return due
  }

  /** The current title trace: waiting sessions plus unseen finished sessions. */
  trace(): AttentionTrace {
    const sessions = [...new Set([...this.waitingTrace.keys(), ...this.finishedTrace])]
    return { sessions, count: sessions.length }
  }

  /** Remove a viewed session from a queued burst and clear its unseen finished trace. */
  markViewed(sessionId: string): void {
    this.finishedTrace.delete(sessionId)
    this.pending.delete(sessionId)
    if (this.burst !== undefined) {
      this.burst.members.delete(sessionId)
      if (this.burst.members.size === 0) this.burst = undefined
    }
  }

  /** Apply one full snapshot; waiting signals and closed notices leave immediately. */
  observe(observations: readonly SessionObservation[], facts: AttentionFacts): AttentionEvent[] {
    const now = this.clock()
    const events: AttentionEvent[] = []
    const present = new Set<string>()
    const root = new Set<string>()

    for (const observation of observations) {
      present.add(observation.id)
      if (!isRootSession(observation)) continue
      root.add(observation.id)
    }

    if (facts.visibleSessionId !== undefined && viewing(facts, facts.visibleSessionId)) {
      this.markViewed(facts.visibleSessionId)
    }

    for (const observation of observations) {
      const id = observation.id
      if (!root.has(id)) {
        this.dropSession(id, events)
        continue
      }
      this.observeRun(id, observation.running, now)
      this.observeWaiting(id, observation.pendingInteraction, facts, now, events)
    }

    for (const id of [...this.runs.keys(), ...this.waiting.keys(), ...this.finishedTrace]) {
      if (!present.has(id)) this.dropSession(id, events)
    }

    if (!facts.enabled) {
      if (!this.muted) {
        this.muted = true
        for (const [id, key] of this.waiting) {
          if (this.waitingTrace.has(id)) {
            events.push({ kind: 'waiting-closed', sessionId: id, key })
          }
        }
      }
      this.pending.clear()
      this.burst = undefined
      this.finishedTrace.clear()
      this.waitingTrace.clear()
      return events
    }
    this.muted = false

    return events
  }

  /** Deliver the debounced finishes and the coalesced burst whose time arrived. */
  flush(facts: AttentionFacts): AttentionEvent[] {
    const now = this.clock()
    const events: AttentionEvent[] = []
    if (!facts.enabled) {
      this.pending.clear()
      this.burst = undefined
      this.finishedTrace.clear()
      this.waitingTrace.clear()
      return events
    }

    for (const [id, finish] of [...this.pending]) {
      if (finish.due > now) continue
      this.pending.delete(id)
      if (viewing(facts, id)) {
        this.finishedTrace.delete(id)
        continue
      }
      this.finishedTrace.add(id)
      this.enqueueBurst(id, finish.long, finish.due, now)
    }

    if (this.burst !== undefined && this.burst.due <= now) {
      const burst = this.burst
      this.burst = undefined
      const ids: string[] = []
      const longs = new Map<string, boolean>()
      for (const id of burst.order) {
        const member = burst.members.get(id)
        if (member === undefined) continue
        if (viewing(facts, id)) {
          this.markViewed(id)
          continue
        }
        ids.push(id)
        longs.set(id, member.long)
      }
      if (ids.length > 0) {
        const system = !facts.focused && canUseSystem(facts)
        const sound = this.takeSound(
          canUseSound(facts) && (system === false || [...longs.values()].some((long) => long)),
          now,
        )
        // One path per signal: the OS channel when the window is unfocused or
        // hidden, the in-app notice otherwise or when the OS cannot deliver.
        events.push({
          kind: 'finished',
          sessionIds: ids,
          channels: { notice: facts.focused || !system, system, sound },
        })
      }
    }

    return events
  }

  private observeRun(id: string, running: boolean, now: number): void {
    const seen = this.runs.get(id)
    if (seen === undefined) {
      this.runs.set(id, {
        running,
        startedAt: running ? now : undefined,
        startedUnknown: running,
      })
      return
    }
    if (!seen.running && running) {
      seen.running = true
      seen.startedAt = now
      seen.startedUnknown = false
      this.pending.delete(id)
      return
    }
    if (seen.running && !running) {
      seen.running = false
      const long =
        seen.startedUnknown || seen.startedAt === undefined || now - seen.startedAt > LONG_TURN_MS
      seen.startedAt = undefined
      seen.startedUnknown = false
      this.pending.set(id, { due: now + FINISH_DEBOUNCE_MS, long })
    }
  }

  private observeWaiting(
    id: string,
    interaction: PendingInteraction | undefined,
    facts: AttentionFacts,
    now: number,
    events: AttentionEvent[],
  ): void {
    const known = this.waiting.get(id)
    if (interaction === undefined) {
      if (known === undefined) return
      this.waiting.delete(id)
      this.waitingTrace.delete(id)
      events.push({ kind: 'waiting-closed', sessionId: id, key: known })
      return
    }
    if (interaction.key === known) return
    if (known !== undefined) {
      this.waitingTrace.delete(id)
      events.push({ kind: 'waiting-closed', sessionId: id, key: known })
    }
    this.waiting.set(id, interaction.key)
    if (!facts.enabled) return
    const visible = viewing(facts, id)
    if (!visible) this.waitingTrace.set(id, interaction.key)
    if (visible) return
    // One path per signal: the OS channel when the window is unfocused or
    // hidden, the in-app notice otherwise or when the OS cannot deliver.
    const system = !facts.focused && canUseSystem(facts)
    const sound = this.takeSound(canUseSound(facts), now)
    events.push({
      kind: 'waiting',
      sessionId: id,
      key: interaction.key,
      interactionKind: interaction.kind,
      channels: { notice: !system, system, sound },
    })
  }

  private enqueueBurst(id: string, long: boolean, readyAt: number, now: number): void {
    if (this.burst === undefined) {
      this.burst = {
        due: Math.max(now, readyAt + BURST_WINDOW_MS),
        members: new Map(),
        order: [],
      }
    } else if (readyAt + BURST_WINDOW_MS < this.burst.due) {
      this.burst = {
        due: Math.max(now, readyAt + BURST_WINDOW_MS),
        members: this.burst.members,
        order: this.burst.order,
      }
    }
    if (!this.burst.members.has(id)) this.burst.order.push(id)
    this.burst.members.set(id, { long })
  }

  private takeSound(eligible: boolean, now: number): boolean {
    if (!eligible) return false
    if (this.lastSoundAt !== undefined && now - this.lastSoundAt < SOUND_RATE_LIMIT_MS) {
      return false
    }
    this.lastSoundAt = now
    return true
  }

  private dropSession(id: string, events: AttentionEvent[]): void {
    this.runs.delete(id)
    this.pending.delete(id)
    this.finishedTrace.delete(id)
    const key = this.waiting.get(id)
    if (key !== undefined) {
      this.waiting.delete(id)
      this.waitingTrace.delete(id)
      events.push({ kind: 'waiting-closed', sessionId: id, key })
    }
    if (this.burst !== undefined) {
      this.burst.members.delete(id)
      if (this.burst.members.size === 0) this.burst = undefined
    }
  }
}
