import type { Agent } from '@deepseek-ai/dsh-agent';
/**
 * The quiet review display and its forwarded settlement notice. A caller-
 * delivered external review leaves no catalog row and receives no service
 * notice, so the engine forwards one structured notice per published
 * activation. The delivery mode is bound to the running host: quiet is adopted
 * only for the exact DSH version whose forwarder/drain probe passed, read from
 * the host's `profileContext` install anchor, never from the shell environment.
 */
/** The review display switch; `parent` keeps the pre-change delivery path. */
export type ReviewDisplay = 'quiet' | 'parent';
/** The install anchor the host profile context publishes (its `@deepseek-ai/dsh` package.json). */
export interface ProfileContextLike {
    readonly installAnchor?: unknown;
}
/** One recorded forwarder/drain capability probe. */
export interface ReviewDeliveryProbe {
    /** The exact DSH package version the probe ran against. */
    readonly version: string;
    /** Whether a notice delivered during a real descendant drain started no turn. */
    readonly drainSafe: boolean;
}
/**
 * The probe recorded for the shipped plugin. Run against DSH 0.2.2-rc.5 with
 * the official agent-loop testkit and the real subagent service: a forwarded
 * notice woke an ordinary idle parent, but settling the same kind of
 * activation during a real `drainDescendants` started a turn, so the drain is
 * not safe. Quiet therefore stays disabled (parent delivery) on this build;
 * record a new version with `drainSafe: true` only after a fresh probe passes.
 * `scripts/review-quiet-probe.ts` repeats the probe where the testkit and the
 * matching runtime are importable and otherwise reports the missing pieces.
 */
export declare const REVIEW_DELIVERY_PROBE: ReviewDeliveryProbe | undefined;
/** Validate the row switch; a missing value keeps the parent default. */
export declare function resolveReviewDisplay(raw: unknown): ReviewDisplay;
/**
 * Read the running host's DSH version from the profile context's install
 * anchor (the package.json of the owning `@deepseek-ai/dsh` package). An
 * absent context, unreadable file, or foreign package name is unproven and
 * returns undefined.
 */
export declare function hostDshVersion(profile: ProfileContextLike | undefined, readText?: (path: string) => string): string | undefined;
/**
 * Resolve one review's effective display. Only an explicit quiet request on
 * the exact probed, drain-safe host adopts quiet; every other case resolves to
 * parent delivery before the activation starts.
 */
export declare function effectiveReviewDisplay(requested: ReviewDisplay, profile: ProfileContextLike | undefined, probe?: ReviewDeliveryProbe | undefined): ReviewDisplay;
/**
 * Resolve one review start's effective display. An in-process provider always
 * keeps parent delivery (its local child is cataloged); callers must resolve
 * the quiet gate first, so an explicit quiet request can only reduce to parent.
 */
export declare function startReviewDisplay(input: {
    readonly requested: ReviewDisplay;
    readonly profile?: ProfileContextLike;
    readonly inProcess: boolean;
    readonly probe?: ReviewDeliveryProbe;
}): ReviewDisplay;
/**
 * The notice's bounded one-line summary. The host commits a notice summary durably,
 * so it must fit DSH's `CONTEXT_SUMMARY_MAX_CHARS` bound (120).
 */
export declare const REVIEW_NOTICE_SUMMARY_MAX_CHARS = 120;
/** The identity a forwarded notice names: rule, change, and reviewed unit. */
export interface ReviewNoticeIdentity {
    readonly rule: string;
    readonly change: string;
    readonly unit: string;
}
/** The settlement facts the forwarder turns into one message. */
export interface ReviewNoticeFacts extends ReviewNoticeIdentity {
    /** The provider's exact stop reason; a rejection is reported as `error`. */
    readonly stopReason: string;
    /** The completed answer or the available partial reviewer text. */
    readonly text?: string;
    /** The provider-supplied diagnostic, when it supplied one. */
    readonly diagnostic?: string;
}
/** The exact message shape the Agent API accepts. */
export type ReviewNotice = Parameters<Agent['steer']>[0];
/**
 * Build one immutable settlement notice. A completed activation carries the
 * review answer; a fulfilled non-completed one carries its partial text, the
 * actual stop reason, and any supplied diagnostic; a rejected activation gets
 * only the generic error wording, never a raw exception.
 */
export declare function buildReviewNotice(childId: string, identity: ReviewNoticeIdentity, facts: ReviewNoticeFacts | undefined): ReviewNotice;
/**
 * Deliver one notice to the session that started the review, and only while it
 * is live and active. A delivery failure is logged and never propagates: the
 * verdict or the provider rejection is the caller's concern, not the notice.
 */
export declare function deliverReviewNotice(agent: Agent, notice: ReviewNotice, childId: string): boolean;
