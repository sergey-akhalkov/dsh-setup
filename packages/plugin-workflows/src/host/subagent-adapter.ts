import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SubagentRunEndInfo, SubagentRuntime } from '@deepseek-ai/dsh-subagent'
import { ConfigError, ProviderStartError, type ReviewSubagentRunner } from './review.js'
import { buildReviewNotice, deliverReviewNotice } from './review-notice.js'
import {
  preserveReviewRoleThread,
  type ReviewRoleKey,
  type ReviewRoleThread,
  readReviewRole,
  readReviewRoleThread,
  restoreReviewRoleThread,
  reviewRoleFingerprint,
  writeReviewRole,
} from './review-roles.js'

/**
 * Adapt the DSH subagent runtime to the engine's runner. A parent-delivered
 * review is cataloged and the service notifies the model; a caller-delivered
 * review leaves no catalog entry and receives no service notice, so the engine
 * forwards one structured notice per published activation. Cancellation after
 * publication stops the child with `dispose()`, because the start signal no
 * longer governs a published activation.
 *
 * A review request that names its stable unit runs on a durable review role:
 * the first round starts a native child and persists its identity, and a later
 * round of the same unit/reviewer/owning root continues that same child and its
 * provider thread instead of starting a fresh one. Only an in-process provider
 * continues; an external provider keeps the per-activation path.
 */

interface PendingTeardown {
  dispose(): Promise<void>
  /** The in-flight or last dispose attempt; a failure is retried on the next wait. */
  attempt?: Promise<void>
  error?: unknown
  done?: boolean
}

interface StartWaiter {
  resolve(): void
  reject(error: unknown): void
}

interface RoleState {
  readonly workspace: string
  readonly key: ReviewRoleKey
  readonly fingerprint: string
  readonly childId: string
  readonly cwd: string
  /** The validated child-to-thread entry stored with the unit. */
  readonly thread?: ReviewRoleThread
}

/**
 * The provider's trusted thread evidence. The runtime seam is schema-agnostic,
 * so a provider that reuses review threads carries these extra result fields;
 * a runtime without them yields none and the record stays inferred-or-omitted.
 */
function threadMetadataOf(value: unknown): {
  threadId?: string
  threadReuse?: 'resumed' | 'created'
} {
  if (typeof value !== 'object' || value === null) return {}
  const record = value as { threadId?: unknown; threadReuse?: unknown }
  // The shared record validator rejects a blank id; never forward evidence a
  // later reader would have to reject. Both fields are omitted together, and a
  // nonblank handle is preserved verbatim (it is opaque provider data).
  if (typeof record.threadId !== 'string' || record.threadId.trim() === '') return {}
  if (record.threadReuse !== 'resumed' && record.threadReuse !== 'created') return {}
  return { threadId: record.threadId, threadReuse: record.threadReuse }
}

/** The final text of one child settlement, joined for the review verdict. */
function textOf(
  blocks: readonly { readonly type: string; readonly text?: string }[] | undefined,
): string {
  return (blocks ?? [])
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text ?? '')
    .join('\n')
    .trim()
}

export function hostSubagentRunner(runtime: SubagentRuntime, agent: Agent): ReviewSubagentRunner {
  const pendingTeardowns: PendingTeardown[] = []
  let startState: 'idle' | 'started' | 'failed' = 'idle'
  let startError: unknown
  const startWaiters: StartWaiter[] = []
  // The owning review unit is bound to its subagent tree root, not to a
  // delegate that happened to invoke the review tool. DSH publishes
  // `subagent/end` on the root scope, so settlement and cancellation both
  // address that root while admission may still come from the delegate.
  const rootAgent = ((): Agent => {
    try {
      return runtime.rootOf?.(agent) ?? agent
    } catch {
      return agent
    }
  })()
  const owner = String(rootAgent.id)

  const settleStart = (error?: unknown): void => {
    startState = error === undefined ? 'started' : 'failed'
    startError = error
    for (const waiter of startWaiters.splice(0)) {
      if (startState === 'started') waiter.resolve()
      else waiter.reject(error)
    }
  }

  /** Run one dispose attempt and remember whether it confirmed the teardown. */
  const teardown = (item: PendingTeardown): Promise<void> => {
    item.error = undefined
    item.done = false
    let pending: Promise<void>
    try {
      pending = item.dispose()
    } catch (error) {
      item.error = error
      return Promise.resolve()
    }
    const attempt = pending.then(
      () => {
        item.done = true
      },
      (error: unknown) => {
        item.error = error
      },
    )
    item.attempt = attempt
    return attempt
  }

  /** The stable role key of a review request; absent for a non-review caller. */
  const roleKeyOf = (request: {
    readonly reviewer?: string
    readonly provider: string
    readonly role?: { readonly unit: string }
  }): ReviewRoleKey | undefined =>
    request.role === undefined
      ? undefined
      : { unit: request.role.unit, reviewer: request.reviewer ?? request.provider, owner }

  /** Resolve the role identity a review request names, when its provider is continuable. */
  const roleTargetOf = (
    request: {
      readonly provider: string
      readonly reviewer?: string
      readonly model?: string
      readonly reasoningEffort?: string
      readonly agentOptions?: Readonly<Record<string, unknown>>
      readonly cwd?: string
      readonly role?: { readonly workspace: string; readonly unit: string }
    },
    provider: unknown,
  ): { workspace: string; key: ReviewRoleKey; fingerprint: string; cwd: string } | undefined => {
    if (request.role === undefined || request.cwd === undefined) return undefined
    if (
      typeof (provider as { prepareContinuable?: unknown } | undefined)?.prepareContinuable !==
      'function'
    ) {
      return undefined
    }
    const key = roleKeyOf(request)
    if (key === undefined) return undefined
    return {
      workspace: request.role.workspace,
      key,
      fingerprint: reviewRoleFingerprint(request),
      cwd: request.cwd,
    }
  }

  return {
    // Resolves only after the most recent target actually started; a failed
    // activation rejects with its cause so the queue can classify and retry it.
    awaitStart: () =>
      startState === 'started'
        ? Promise.resolve()
        : startState === 'failed'
          ? Promise.reject(startError)
          : new Promise<void>((resolve, reject) => {
              startWaiters.push({ resolve, reject })
            }),
    // A dispose failure is preserved, never swallowed: the scheduler keeps the
    // queue slot, conversation key, and snapshot in quarantine until a later
    // call confirms the child is gone.
    waitForTeardown: async () => {
      let failure: unknown
      for (const item of [...pendingTeardowns]) {
        if (item.attempt !== undefined) await item.attempt
        if (item.done !== true) await teardown(item)
        if (item.done === true) {
          const index = pendingTeardowns.indexOf(item)
          if (index >= 0) pendingTeardowns.splice(index, 1)
        } else if (failure === undefined) {
          failure = item.error ?? new Error('the reviewer child could not be torn down')
        }
      }
      if (failure !== undefined) throw failure
    },
    run: async (request, signal) => {
      startState = 'idle'
      startError = undefined
      const controller = signal ?? new AbortController().signal
      // A missing provider is a run-time review failure with the target id and
      // the recovery action, not the provider's bare "no provider" message. A
      // runtime that cannot list providers skips the pre-check and lets the
      // start surface its own error.
      let provider: unknown
      if (typeof runtime.getProvider === 'function') {
        provider = runtime.getProvider(request.provider)
        if (provider === undefined) {
          const subject =
            request.reviewer === undefined
              ? `provider "${request.provider}"`
              : `review target "${request.reviewer}" (provider "${request.provider}")`
          const error = new ConfigError(
            `${subject} is not registered; install or enable that provider, or set reviewers.${request.reviewer ?? '<target>'}.provider in the workflows row, then re-run`,
          )
          settleStart(error)
          throw error
        }
      }
      const role = roleTargetOf(request, provider)
      // A changed reviewer configuration or a moved checkout is a different
      // child: the record must always name the configuration that ran. The
      // codex-cli route also needs its stored thread entry: a partial entry
      // written before the first settlement would otherwise continue a child
      // with no thread to resume.
      const stored =
        role === undefined
          ? undefined
          : await readReviewRole(role.workspace, role.key).catch(() => undefined)
      const needsStoredThread =
        typeof request.agentOptions?.provider === 'string' &&
        request.agentOptions.provider === 'codex-cli'
      // The stored thread must belong to this child and this checkout; a
      // well-formed entry naming another child would restore a thread the
      // Codex adapter cannot resume for the reviewer.
      const storedThread =
        stored !== undefined &&
        stored.thread !== undefined &&
        stored.thread.sessionId === stored.childId &&
        stored.thread.cwd === role?.cwd
          ? stored.thread
          : undefined
      const subject =
        request.reviewer === undefined
          ? `provider "${request.provider}"`
          : `review target "${request.reviewer}" (provider "${request.provider}")`
      if (
        role !== undefined &&
        stored !== undefined &&
        stored.fingerprint === role.fingerprint &&
        stored.cwd === role.cwd &&
        (!needsStoredThread || storedThread !== undefined) &&
        typeof runtime.sendMessage === 'function'
      ) {
        try {
          return await continueRole(
            {
              ...role,
              childId: stored.childId,
              ...(storedThread === undefined ? {} : { thread: storedThread }),
            },
            request.prompt,
            request.provider,
            controller,
          )
        } catch (error) {
          if (controller.aborted) throw error
          // Only a proven-missing or unusable stored child starts fresh: the
          // spec's recovery case. A capacity or live protocol failure fails the
          // round and keeps the stored child, so a retry can continue it.
          const code =
            typeof error === 'object' && error !== null
              ? (error as { code?: unknown }).code
              : undefined
          const message = error instanceof Error ? error.message : String(error)
          const catalogAbsent =
            code === 'UNAUTHORIZED' && message.includes('absent from its creator catalog')
          if (code !== 'NOT_RESUMABLE' && code !== 'DUPLICATE_CHILD' && !catalogAbsent) {
            settleStart(error)
            throw error
          }
        }
      }
      const options = {
        ...(request.agentOptions ?? {}),
        ...(request.model === undefined ? {} : { model: request.model }),
        ...(request.reasoningEffort === undefined
          ? {}
          : { reasoningEffort: request.reasoningEffort }),
      }
      // A review role child is a cataloged native subagent in every display
      // mode: its row is the execution surface the owner reads and stops, and
      // later rounds continue that same row. Parent delivery supplies exactly
      // one native notice, so the engine never forwards a second one.
      const delivery = role === undefined ? (request.delivery ?? 'caller') : 'parent'
      let activation: Awaited<ReturnType<SubagentRuntime['startActivation']>>
      // An activation that never resolves still owns the review slot and
      // snapshot: track it as a pending teardown until it settles.
      let resolveActivation: (value: typeof activation) => void = () => undefined
      let rejectActivation: (error: unknown) => void = () => undefined
      const activationGate = new Promise<typeof activation>((resolve, reject) => {
        resolveActivation = resolve
        rejectActivation = reject
      })
      const unresolved: PendingTeardown = {
        dispose: async () => {
          const value = await activationGate.catch(() => undefined)
          await value?.dispose()
        },
      }
      pendingTeardowns.push(unresolved)
      void activationGate.catch(() => undefined)
      try {
        activation = await runtime.startActivation({
          provider: request.provider,
          label: (request.label ?? `workflows ${request.provider}`).slice(0, 120),
          parent: agent,
          prompt: [{ type: 'text', text: request.prompt }],
          ...(request.schema === undefined ? {} : { outputSchema: request.schema as never }),
          ...(Object.keys(options).length === 0 ? {} : { agentOptions: options as never }),
          ...(request.cwd === undefined ? {} : { cwd: request.cwd }),
          signal: controller,
          delivery,
        })
        resolveActivation(activation)
        unresolved.dispose = () => activation.dispose()
      } catch (error) {
        rejectActivation(error)
        // Keep the untruncated provider cause for classification and the
        // public message bounded and actionable; the classifier honors a
        // retry-after hint carried on either.
        const providerMessage = error instanceof Error ? error.message : String(error)
        const hint =
          typeof error === 'object' && error !== null
            ? ((error as { retryAfterMs?: unknown }).retryAfterMs ??
              (error as { retryAfter?: unknown }).retryAfter)
            : undefined
        const retryAfterMs =
          typeof hint === 'number' && Number.isFinite(hint) && hint > 0
            ? Math.round(hint)
            : undefined
        const failure = new ProviderStartError(
          `${subject} could not start: ${providerMessage.slice(0, 300)}; check reviewers.${request.reviewer ?? '<target>'} against provider "${request.provider}", then re-run the review`,
          providerMessage,
          retryAfterMs,
        )
        settleStart(failure)
        throw failure
      }
      settleStart()
      const childId = String(activation.childId)
      if (role !== undefined && request.role !== undefined) {
        // Persist the child identity before the verdict: a host restart must be
        // able to continue this unit's role child. Persistence is best effort.
        await writeReviewRole(role.workspace, {
          ...role.key,
          provider: request.provider,
          fingerprint: role.fingerprint,
          childId,
          name: activation.name,
          cwd: role.cwd,
          updatedAt: new Date().toISOString(),
        }).catch(() => undefined)
      }
      // A published activation outlives the start signal: cancellation must
      // dispose the child explicitly, whether the abort arrived before or
      // after publication. Teardown is fire-and-forget here; failures stay
      // pending for `waitForTeardown` to retry.
      // The activation's pending item is the one teardown path: before it
      // resolves it holds the slot; after, it disposes the child once.
      const item = unresolved
      const stop = (): void => {
        if (!pendingTeardowns.includes(item)) pendingTeardowns.push(item)
        void teardown(item)
      }
      if (controller.aborted) stop()
      else controller.addEventListener('abort', stop, { once: true })
      // Caller delivery has no service notice; the engine forwards one per
      // published activation. A role child is parent-delivered and needs none.
      const noticeIdentity = delivery === 'caller' ? request.notice : undefined
      // Forwarding is best effort and can never change the activation outcome:
      // a delivery exception is caught here, never handed to the result caller.
      const forward = (facts: Parameters<typeof buildReviewNotice>[2]): void => {
        if (noticeIdentity === undefined) return
        try {
          deliverReviewNotice(agent, buildReviewNotice(childId, noticeIdentity, facts), childId)
        } catch {
          // The workflow classifier owns the provider failure; a notice is not it.
        }
      }
      // One outer try/finally: the abort listener is removed on fulfillment,
      // rejection, and a throwing notice build alike, so a settled child is
      // never disposed by a later cancellation.
      try {
        let result: Awaited<typeof activation.result>
        try {
          result = await activation.result
        } catch (error) {
          // A rejected activation still notifies its activation, but the notice
          // never carries the raw exception: the workflow classifier owns that.
          // The original rejection is rethrown unchanged even if forwarding fails.
          forward(undefined)
          throw error
        }
        const text = result.output
          .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
          .map((block) => block.text)
          .join('\n')
          .trim()
        if (noticeIdentity !== undefined) {
          forward({
            ...noticeIdentity,
            stopReason: result.stopReason,
            ...(text === '' ? {} : { text }),
            ...(result.diagnostic === undefined ? {} : { diagnostic: result.diagnostic }),
          })
        }
        return {
          childId,
          completed: result.stopReason === 'completed',
          ...(text === '' ? {} : { text }),
          ...(result.structured === undefined ? {} : { result: result.structured }),
          ...(result.diagnostic === undefined ? {} : { error: result.diagnostic }),
          ...threadMetadataOf(result),
        }
      } finally {
        controller.removeEventListener('abort', stop)
        if (role !== undefined) {
          // Keep the unit's provider thread before the disposable checkout is
          // removed; losing it costs continuity, never the verdict.
          await preserveReviewRoleThread(role.workspace, role.key, childId, role.cwd).catch(
            () => undefined,
          )
        }
      }
    },
  }

  /** Continue one unit's durable child and translate its settlement into a result. */
  async function continueRole(
    role: RoleState,
    prompt: string,
    provider: string,
    controller: AbortSignal,
  ): Promise<{
    childId: string
    completed: boolean
    text?: string
    threadId?: string
    threadReuse?: 'resumed' | 'created'
  }> {
    const childId = role.childId
    const target = childId as SessionId
    const before = role.thread
    // The disposable checkout is rebuilt at the unit's stable path: put the
    // stored thread into it before the child resumes.
    if (before !== undefined) await restoreReviewRoleThread(role.cwd, before).catch(() => undefined)
    let settled = false
    let off: (() => boolean) | undefined
    // The settlement must belong to the activation that consumed the accepted
    // prompt. A closing manual follow-up can settle after this listener is
    // registered but before admission; that end is stale and is ignored.
    let accepted = false
    const end = new Promise<SubagentRunEndInfo>((resolve) => {
      off = rootAgent.ctx.on('subagent/end', (info: SubagentRunEndInfo) => {
        if (String(info.id) !== childId) return
        if (!accepted) return
        off?.()
        settled = true
        resolve(info)
      })
    })
    let interrupted = false
    const stop = (): void => {
      if (interrupted) return
      interrupted = true
      try {
        runtime.interrupt(target, { kind: 'ancestor', agent: rootAgent })
      } catch {
        // A child that already settled needs no interrupt.
      }
    }
    // The round's teardown waits on admission first: a prompt rejected before
    // acceptance can never settle, so its teardown releases immediately rather
    // than holding the review slot and snapshot until a host restart.
    let admission: Promise<unknown> | undefined
    const item: PendingTeardown = {
      dispose: async () => {
        stop()
        if (admission === undefined) return
        const outcome = await admission.then(
          () => 'accepted' as const,
          () => 'rejected' as const,
        )
        if (outcome === 'rejected') return
        await end.catch(() => undefined)
      },
    }
    pendingTeardowns.push(item)
    if (controller.aborted) stop()
    else controller.addEventListener('abort', stop, { once: true })
    try {
      admission = runtime.sendMessage(agent, target, [{ type: 'text', text: prompt }], {
        signal: controller,
      })
      await admission
      accepted = true
      settleStart()
      const ended = await end
      const text = textOf(ended.lastAssistantMessage)
      // The settled turn already wrote its provider thread into the checkout.
      const after = await readReviewRoleThread(role.cwd, childId).catch(() => undefined)
      await preserveReviewRoleThread(role.workspace, role.key, childId, role.cwd).catch(
        () => undefined,
      )
      const thread =
        // Thread evidence is confirmed only by a completed adapter turn: the
        // restored entry alone also exists when the child failed before Codex
        // ever started, and a failed round must not claim a resume.
        after === undefined || ended.stopReason !== 'completed'
          ? undefined
          : {
              threadId: after.threadId,
              // The adapter resumes the stored thread when it is usable; a
              // changed cwd/model/effort starts a fresh persistent thread.
              threadReuse:
                before !== undefined && after.threadId === before.threadId
                  ? ('resumed' as const)
                  : ('created' as const),
            }
      return {
        childId,
        completed: ended.stopReason === 'completed',
        ...(text === '' ? {} : { text }),
        ...(thread === undefined ? {} : thread),
      }
    } catch (error) {
      // A pre-acceptance failure is an unusable stored child: the caller starts
      // a fresh one. A failure after acceptance is a live round failure.
      if (!accepted) throw error
      const providerMessage = error instanceof Error ? error.message : String(error)
      const failure = new ProviderStartError(
        `review target "${role.key.reviewer}" (provider "${provider}") was interrupted while continuing review-unit child ${childId}: ${providerMessage.slice(0, 300)}; the review failed instead of starting a fresh child`,
        providerMessage,
      )
      settleStart(failure)
      throw failure
    } finally {
      controller.removeEventListener('abort', stop)
      // A settled round needs no teardown wait; an accepted prompt that is
      // still running is held until its settlement confirms. Nothing else can
      // settle this round, so its listener is removed and no hold remains.
      const held = accepted && interrupted && !settled
      if (!held) {
        const index = pendingTeardowns.indexOf(item)
        if (index >= 0) pendingTeardowns.splice(index, 1)
        off?.()
      }
    }
  }
}
