/**
 * Root-session observation: topic lifecycle, completion and error
 * notifications, turn tracking for /stop, and archive reconciliation input.
 */
import { type Outbox } from './outbox.js';
import type { StateStore } from './state.js';
import { type SessionEventLike, type SessionLike } from './surfaces.js';
import type { TopicManager } from './topics.js';
/** Observer seams. */
export interface SessionObserverOptions {
    readonly topics: TopicManager;
    readonly outbox: Outbox;
    /** Durable echo watermark: read before forwarding and claimed before any send. */
    readonly state: StateStore;
    readonly maxTextChars: number;
    readonly titleFor: (sessionId: string) => string | undefined;
    readonly warn?: (message: string) => void;
    /** Delivery-gate generation; a change between arrival and lookup means suspension. */
    readonly suspension?: () => number;
}
/** Observes root sessions only; subagent and fork children stay silent. */
export declare class SessionObserver {
    private readonly options;
    private readonly openTurns;
    /** Turns that started and have not ended, per session (overlap-safe). */
    private readonly startedTurns;
    /** Per-turn error decisions so interleaved pairs share one notice. */
    private readonly errorDecisions;
    private readonly streamed;
    /** Highest turn whose end was handled per session; stale events never reopen it. */
    private readonly closedTurns;
    /** Turns whose end arrived before their queued handler ran. */
    private readonly endedAtArrival;
    /** One ordered chain per session: a stalled session never blocks another. */
    private readonly queues;
    /** The latest completion retained while the session's topic is not active. */
    private readonly pendingCompletions;
    /** Sessions whose retained queue is currently draining. */
    private readonly flushing;
    /** Sessions whose activation arrived during a drain; replayed after it settles. */
    private readonly drainRequested;
    private stopped;
    constructor(options: SessionObserverOptions);
    /** Invalidate pending observer work on unload; no side effect may start after. */
    stop(): void;
    /** The last turn still open for one session, if any. */
    openTurn(sessionId: string): number | undefined;
    /** Observe one session event; handlers stay ordered per session and errors stay contained. */
    observe(session: SessionLike, event: SessionEventLike): void;
    /** Observe an `agent/error` outside the turn-end path. */
    observeAgentError(agent: {
        readonly session: SessionLike;
    }, turn: number, error: unknown): void;
    /** Claim and warn one refused agent-error notice, once per turn. */
    private refuseErrorNotice;
    /**
     * Record an ended turn on arrival, update the open-turn marker, and stop its
     * typing refresher without waiting for the session queue. The queued handler
     * still owns the completion and clears this marker.
     */
    private recordTurnEndAtArrival;
    /** Whether a turn already reported its end before its handler ran. */
    private endedBeforeHandler;
    /** The highest started turn that has not reported its end yet. */
    private highestOpenStarted;
    /** Archive one topic quietly; called by the workspace notification and startup reconcile. */
    archive(sessionId: string): void;
    /** Reconcile every stored topic against the archive registry before the journal drain. */
    reconcileArchived(archivedSessionIds: readonly string[]): void;
    /**
     * Drain the completions retained while the session's topic was not active, in
     * turn order and exactly once. A suspended or still-missing topic keeps the
     * remaining queue for the next activation or delivery resume.
     */
    flushCompletion(sessionId: string, threadId?: number): void;
    /** Remove the exact attempted entry, keeping a same-turn replacement queued. */
    private removeRetained;
    /** Retry every retained completion, e.g. after delivery resumes. */
    flushCompletions(): void;
    /** Wait until every per-session queue settles (tests and shutdown). */
    idle(): Promise<void>;
    /** Append one handler to its session's ordered chain and forget the chain when idle. */
    private enqueue;
    private handle;
    /**
     * Claim and forward one direct owner prompt as one quoted message. The claim
     * is durable before any send and covers refused outcomes too; a refused echo
     * is warned about once and never queued, retained, or replayed.
     */
    private forwardOwnerEcho;
    /** Send to the live thread now, or retain one completion until the topic activates. */
    private sendCompletion;
    /** Forward one assistant text message, at most once per message identity. */
    private forwardAssistantText;
    /** Record a message observed while delivery is closed; true when it was refused. */
    private refuseSuspended;
    /** Record one refused identity for a turn, warning once per identity. */
    private recordRefusal;
    /** The keyed handled-message state for one turn; another turn keeps its own. */
    private streamedTurn;
    private streamedKey;
    /** Seed the open-turn state from history once per observer lifetime (a reload). */
    private recoverOutstandingTurns;
    /** The started-turn set for one session. */
    private startedTurnsFor;
    /** The highest still-open turn for one session. */
    private highestStarted;
    /** A turn is stale when it never started (or already ended) below the watermark. */
    private isStaleTurn;
    private errorDecision;
    /** Claim one turn's error decision; false when it was already decided. */
    private decideError;
    /** Retire one turn's claim at its own close; older outstanding turns keep theirs. */
    private retireErrorDecision;
    /**
     * Keep the latest completion per turn and trigger the creation whose success
     * flushes it, so a mapping left `creating` by a reload or a failed retry still
     * delivers. The queue drains in turn order once the topic is active.
     */
    private retainCompletion;
    /** The live thread of one session; an archived mapping accepts no text. */
    private threadFor;
}
