/**
 * The one write path: a composer draft in the current session. The session is
 * resolved at activation and again at write time; an occupied composer is
 * preserved by appending after a blank line. Nothing else is written.
 */

/** The live-session facts the page shows before it enables a draft action. */
export interface HandoffAvailability {
  readonly available: boolean
  readonly reason: string
}

/** What one draft attempt did. */
export type DraftResult =
  | { readonly ok: true; readonly appended: boolean }
  | { readonly ok: false; readonly reason: string }

/** The session generation a confirmation opened against. */
export interface DraftToken {
  readonly sessionId: string
}

/** The handoff operation surface. */
export interface ComposerHandoff {
  availability(): HandoffAvailability
  /** Resolve the session and read the composer before showing the confirmation. */
  begin():
    | { readonly ok: true; readonly existingDraft: string; readonly token: DraftToken }
    | { readonly ok: false; readonly reason: string }
  /** Resolve the same session generation, append the plan, and write it once. */
  write(text: string, token: DraftToken): DraftResult
  /** Leave the confirmation without writing, releasing its binding check. */
  cancel(token: DraftToken): void
  /** Observe binding changes that alter availability. */
  subscribe?(listener: () => void): () => void
}

/** A stable observable source for the availability fact. */
export interface HandoffSource {
  getSnapshot(): HandoffAvailability
  subscribe(listener: () => void): () => void
  dispose(): void
}

interface ClientContext {
  get(name: string): unknown
}

interface SessionSummary {
  readonly id?: string
  readonly retainedBy?: Readonly<Partial<Record<string, number>>>
}

interface SessionBinding {
  readonly sessionId: string
}

interface SessionsFace {
  scope(id: string): unknown
  binding?(id: string): SessionBinding | undefined
  list: {
    getSnapshot(): { readonly byId: Readonly<Record<string, SessionSummary>> }
    subscribe(listener: () => void): () => void
  }
}

interface UiSessionFace {
  adapter?: {
    current?: {
      getSnapshot(): { readonly key?: unknown }
      subscribe(listener: () => void): () => void
    }
  }
}

interface InputFace {
  readonly state?: { getSnapshot(): { readonly draft?: unknown } }
}

interface ConversationFace {
  input: {
    for(actx: unknown): InputFace
    /** Appends as new paragraphs, preserving the editor document and its reference chips. */
    requestDraftInitialization?(
      binding: SessionBinding,
      options: { readonly prompt: string; readonly whenDraftExists: 'append' },
    ): 'applied' | 'preserved' | 'blocked'
  }
}

function contextOf(ctx: ClientContext): {
  sessions?: SessionsFace
  uiSession?: UiSessionFace
  conversation?: ConversationFace
} {
  return {
    sessions: ctx.get('sessions') as SessionsFace | undefined,
    uiSession: ctx.get('uiSession') as UiSessionFace | undefined,
    conversation: ctx.get('conversation') as ConversationFace | undefined,
  }
}

function currentSessionId(services: ReturnType<typeof contextOf>): string | undefined {
  const current = services.uiSession?.adapter?.current?.getSnapshot().key
  if (typeof current === 'string') return current
  const sessions = services.sessions
  if (sessions === undefined) return undefined
  const byId = sessions.list.getSnapshot().byId
  const main = Object.entries(byId).find(([, session]) => (session.retainedBy?.mainView ?? 0) > 0)
  return main?.[0]
}

function resolve(services: ReturnType<typeof contextOf>):
  | {
      readonly conversation: ConversationFace
      readonly binding: SessionBinding
      readonly draft: string
    }
  | { readonly reason: string } {
  const id = currentSessionId(services)
  if (id === undefined) {
    return { reason: 'No live session is open. Open a session, then hand the plan to it.' }
  }
  const sessions = services.sessions
  const conversation = services.conversation
  if (sessions === undefined || conversation === undefined) {
    return { reason: 'The session composer is not available in this host.' }
  }
  const actx = sessions.scope(id)
  const binding = sessions.binding?.(id)
  if (actx === undefined || binding === undefined) {
    return { reason: 'The session is no longer live. Reopen it and retry.' }
  }
  const input = conversation.input.for(actx)
  const raw = input.state?.getSnapshot().draft
  return { conversation, binding, draft: typeof raw === 'string' ? raw : '' }
}

/**
 * The prompt to append through DSH's paragraph API: an occupied draft needs
 * one leading newline to become the blank line between its text and the plan.
 */
export function appendPrompt(existing: string, plan: string): string {
  return existing !== '' && !existing.endsWith('\n') ? `\n${plan}` : plan
}

/** Build the composer handoff over the root client services. */
export function createHandoff(ctx: ClientContext): ComposerHandoff {
  const services = contextOf(ctx)
  const tokens = new WeakMap<DraftToken, SessionBinding>()
  const listeners = new Set<() => void>()
  let pending: DraftToken | undefined
  const notify = (): void => {
    for (const listener of listeners) listener()
  }
  const availability = (): HandoffAvailability => {
    const resolved = resolve(services)
    if ('reason' in resolved) return { available: false, reason: resolved.reason }
    if (pending !== undefined && tokens.get(pending) !== resolved.binding) {
      return {
        available: false,
        reason: 'The current session changed after confirmation opened; reopen it to retry.',
      }
    }
    return { available: true, reason: '' }
  }
  return {
    availability,
    begin() {
      const resolved = resolve(services)
      if ('reason' in resolved) return { ok: false, reason: resolved.reason }
      const token: DraftToken = { sessionId: resolved.binding.sessionId }
      tokens.set(token, resolved.binding)
      pending = token
      notify()
      return { ok: true, existingDraft: resolved.draft, token }
    },
    cancel(token) {
      if (pending !== token) return
      pending = undefined
      notify()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    write(text, token) {
      const binding = tokens.get(token)
      if (binding === undefined) {
        return { ok: false, reason: 'This confirmation is no longer bound to a session.' }
      }
      const resolved = resolve(services)
      if ('reason' in resolved) return { ok: false, reason: resolved.reason }
      if (resolved.binding !== binding) {
        return {
          ok: false,
          reason: 'The current session changed after confirmation opened; reopen it to retry.',
        }
      }
      const append = resolved.conversation.input.requestDraftInitialization
      if (append === undefined) {
        return { ok: false, reason: 'This host cannot append to the composer draft.' }
      }
      try {
        const outcome = append.call(resolved.conversation.input, binding, {
          prompt: appendPrompt(resolved.draft, text),
          whenDraftExists: 'append',
        })
        if (outcome === 'blocked') {
          return {
            ok: false,
            reason: 'The composer is busy with a submission; retry when it is idle.',
          }
        }
        if (outcome !== 'applied') {
          return { ok: false, reason: 'The composer did not accept the plan.' }
        }
      } catch (error) {
        return {
          ok: false,
          reason: error instanceof Error ? error.message : 'The draft could not be written.',
        }
      }
      tokens.delete(token)
      if (pending === token) {
        pending = undefined
        notify()
      }
      return { ok: true, appended: resolved.draft !== '' }
    },
  }
}

/** Observe availability across the session binding and the session list. */
export function createHandoffSource(ctx: ClientContext, handoff: ComposerHandoff): HandoffSource {
  const services = contextOf(ctx)
  const listeners = new Set<() => void>()
  let current = handoff.availability()
  const publish = (): void => {
    const next = handoff.availability()
    if (next.available === current.available && next.reason === current.reason) return
    current = next
    for (const listener of listeners) listener()
  }
  const unsubscribers: Array<() => void> = []
  const currentSource = services.uiSession?.adapter?.current
  if (currentSource !== undefined) unsubscribers.push(currentSource.subscribe(publish))
  if (services.sessions !== undefined) unsubscribers.push(services.sessions.list.subscribe(publish))
  if (handoff.subscribe !== undefined) unsubscribers.push(handoff.subscribe(publish))
  return {
    getSnapshot: () => current,
    subscribe(listener) {
      listeners.add(listener)
      publish()
      return () => {
        listeners.delete(listener)
      }
    },
    dispose() {
      for (const unsubscribe of unsubscribers.splice(0)) unsubscribe()
      listeners.clear()
    },
  }
}
