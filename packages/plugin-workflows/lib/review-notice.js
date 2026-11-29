import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
// shortcut: cordis 4.1.0 declares FiberState as a const enum, so it has no
// runtime export; ACTIVE is the third member. Update on a cordis major upgrade.
const ACTIVE_FIBER_STATE = 2;
/**
 * The probe recorded for the shipped plugin. Run against DSH 0.2.2-rc.5 with
 * the official agent-loop testkit and the real subagent service: a forwarded
 * notice woke an ordinary idle parent, but settling the same kind of
 * activation during a real `drainDescendants` started a turn, so the drain is
 * not safe. Quiet therefore stays disabled (parent delivery) on this build;
 * record a new version with `drainSafe: true` only after a fresh probe passes.
 */
export const REVIEW_DELIVERY_PROBE = Object.freeze({
    version: '0.2.2-rc.5',
    drainSafe: false,
});
/** Validate the row switch; a missing value keeps the parent default. */
export function resolveReviewDisplay(raw) {
    if (raw === undefined)
        return 'parent';
    if (raw !== 'quiet' && raw !== 'parent') {
        throw new Error('workflows reviewDisplay must be "quiet" or "parent"');
    }
    return raw;
}
/**
 * Read the running host's DSH version from the profile context's install
 * anchor (the package.json of the owning `@deepseek-ai/dsh` package). An
 * absent context, unreadable file, or foreign package name is unproven and
 * returns undefined.
 */
export function hostDshVersion(profile, readText = (path) => readFileSync(path, 'utf8')) {
    const anchor = profile?.installAnchor;
    if (typeof anchor !== 'string' || anchor.trim() === '')
        return undefined;
    try {
        const manifest = JSON.parse(readText(anchor));
        if (manifest.name !== '@deepseek-ai/dsh')
            return undefined;
        if (typeof manifest.version !== 'string' || manifest.version.trim() === '')
            return undefined;
        return manifest.version;
    }
    catch {
        return undefined;
    }
}
/**
 * Resolve one review's effective display. Only an explicit quiet request on
 * the exact probed, drain-safe host adopts quiet; every other case resolves to
 * parent delivery before the activation starts.
 */
export function effectiveReviewDisplay(requested, profile, probe = REVIEW_DELIVERY_PROBE) {
    if (requested !== 'quiet')
        return 'parent';
    if (probe === undefined || !probe.drainSafe)
        return 'parent';
    return hostDshVersion(profile) === probe.version ? 'quiet' : 'parent';
}
/**
 * Resolve one review start's effective display. An in-process provider always
 * keeps parent delivery (its local child is cataloged); callers must resolve
 * the quiet gate first, so an explicit quiet request can only reduce to parent.
 */
export function startReviewDisplay(input) {
    if (input.inProcess)
        return 'parent';
    return effectiveReviewDisplay(input.requested, input.profile, 'probe' in input ? input.probe : REVIEW_DELIVERY_PROBE);
}
/**
 * The notice's bounded one-line summary. The host commits a notice summary durably,
 * so it must fit DSH's `CONTEXT_SUMMARY_MAX_CHARS` bound (120).
 */
export const REVIEW_NOTICE_SUMMARY_MAX_CHARS = 120;
/** `Review <rule> for change <change> (<unit>)`. */
function reviewSubject(identity) {
    return `Review ${identity.rule} for change ${identity.change} (${identity.unit})`;
}
function boundedSummary(summary) {
    return summary.length <= REVIEW_NOTICE_SUMMARY_MAX_CHARS
        ? summary
        : `${summary.slice(0, REVIEW_NOTICE_SUMMARY_MAX_CHARS - 1)}…`;
}
/** The stop-reason wording appended to the subject. */
function endingText(stopReason) {
    switch (stopReason) {
        case 'completed':
            return 'completed.';
        case 'max-tokens':
            return 'ran out of room before it finished.';
        case 'aborted':
            return 'was stopped before it finished.';
        case 'refusal':
            return 'declined the review.';
        case 'error':
            return 'failed before it finished.';
        default:
            return `ended abnormally (${stopReason}) before it finished.`;
    }
}
/**
 * Build one immutable settlement notice. A completed activation carries the
 * review answer; a fulfilled non-completed one carries its partial text, the
 * actual stop reason, and any supplied diagnostic; a rejected activation gets
 * only the generic error wording, never a raw exception.
 */
export function buildReviewNotice(childId, identity, facts) {
    const subject = reviewSubject(identity);
    const summary = boundedSummary(facts === undefined
        ? `${subject} failed before it reported.`
        : `${subject} ${endingText(facts.stopReason)}`);
    const blocks = [
        { type: 'text', text: summary },
    ];
    if (facts === undefined) {
        // The bounded summary can end mid-subject; the rejection outcome must stay
        // readable in its own block, never as the tail of a truncated subject.
        blocks.push({
            type: 'text',
            text: 'The review was rejected before it reported; the workflow failure classification is unchanged.',
        });
    }
    else {
        if (facts.text !== undefined && facts.text.trim() !== '') {
            blocks.push({
                type: 'text',
                text: facts.stopReason === 'completed' ? 'Its closing message:' : 'Its partial output:',
            });
            blocks.push({ type: 'text', text: facts.text });
        }
        if (facts.stopReason !== 'completed') {
            blocks.push({ type: 'text', text: `Stop reason: ${facts.stopReason}` });
        }
        if (facts.diagnostic !== undefined && facts.diagnostic.trim() !== '') {
            blocks.push({ type: 'text', text: `Diagnostic: ${facts.diagnostic}` });
        }
    }
    const content = Object.freeze(blocks.map((block) => Object.freeze(block)));
    return Object.freeze({
        id: randomUUID(),
        role: 'user',
        content,
        source: Object.freeze({
            kind: 'subagent-settled',
            form: 'notice',
            summary,
            stopReason: facts?.stopReason ?? 'error',
            senderSessionId: childId,
        }),
    });
}
/** The host logger or the console, always bounded to one line. */
function warnBounded(agent, message) {
    const bounded = message.slice(0, 300);
    try {
        const logger = agent.ctx.logger;
        if (typeof logger?.warn === 'function') {
            logger.warn(bounded);
            return;
        }
    }
    catch {
        // fall through to the console
    }
    console.warn(bounded);
}
/**
 * Deliver one notice to the session that started the review, and only while it
 * is live and active. A delivery failure is logged and never propagates: the
 * verdict or the provider rejection is the caller's concern, not the notice.
 */
export function deliverReviewNotice(agent, notice, childId) {
    try {
        const ctx = agent.ctx;
        // A disposed or unloading fiber must never be woken: liveness is required,
        // not merely tolerated when the context lacks a fiber.
        if (ctx.fiber?.state !== ACTIVE_FIBER_STATE) {
            warnBounded(agent, `workflows: skipped the forwarded review notice for child "${childId}"; the session is not active`);
            return false;
        }
        // The same agent must still be the one the host registers for this id, so a
        // replaced or disposed session is never woken in place of its successor.
        const registry = ctx.get?.('agents');
        if (typeof registry?.get !== 'function' || registry.get(agent.id) !== agent) {
            warnBounded(agent, `workflows: skipped the forwarded review notice for child "${childId}"; the session is not registered`);
            return false;
        }
        if (agent.status === 'idle')
            agent.followup(notice);
        else
            agent.steer(notice);
        return true;
    }
    catch (error) {
        warnBounded(agent, `workflows: the forwarded review notice for child "${childId}" was not delivered: ${error instanceof Error ? error.message : String(error)}`);
        return false;
    }
}
