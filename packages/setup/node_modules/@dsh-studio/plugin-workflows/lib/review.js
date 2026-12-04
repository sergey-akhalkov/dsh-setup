import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { link, lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHANGE_NAME } from './command-parse.js';
import { retryReviewDefinitionId, reviewIdentityOf, reviewStoreOf, } from './definitions.js';
import { currentSpecDigest, MAX_REVIEW_RECORD_BYTES, readWorkspaceFile, reviewDigest, verifyEvidence, } from './evidence.js';
import { isInside } from './fs-change.js';
import { defaultGit, repositoryRoot, worktreeDigest } from './git.js';
import { localRecordError } from './projection.js';
import { classifyFailure } from './review-queue.js';
import { reviewInputTree } from './review-snapshot.js';
import { setRunStatus, settleStep } from './runs.js';
import { sectionSelector } from './tasks.js';
/**
 * The native review executor. It resolves a reviewer from the row's
 * `reviewers` map, renders a bundled instruction with the change, task and
 * digest context, accepts exactly one fenced JSON verdict that echoes the
 * prepared digest, writes the local record (and, for a task PASS, the committed
 * approval first), and settles the step from its own evidence. Every failure
 * writes an ERROR record and publishes no PASS.
 */
export const TASK_ID_PATTERN = /^[0-9a-f]{16}$/u;
/**
 * Typed review failures: the queue's classifier reads the name and provider
 * message, so a permanent cause is never retried as a transient one.
 */
export class ConfigError extends Error {
    constructor(message) {
        super(message);
        this.name = 'ConfigError';
    }
}
export class ProviderStartError extends Error {
    providerMessage;
    retryAfterMs;
    constructor(message, providerMessage, retryAfterMs) {
        super(message);
        this.providerMessage = providerMessage;
        this.retryAfterMs = retryAfterMs;
        this.name = 'ProviderStartError';
    }
}
export class ProviderResultError extends Error {
    providerMessage;
    retryAfterMs;
    constructor(message, providerMessage, retryAfterMs) {
        super(message);
        this.providerMessage = providerMessage;
        this.retryAfterMs = retryAfterMs;
        this.name = 'ProviderResultError';
    }
}
export class InputMutationError extends Error {
    constructor(message) {
        super(message);
        this.name = 'InputMutationError';
    }
}
/** The fixed finding vocabulary every review producer shares. */
export const FINDING_CLASSES = [
    'spec-ambiguity',
    'missing-test',
    'path-boundary',
    'state-persistence',
    'stale-input',
    'api-contract',
    'plan-shape',
    'docs-drift',
    'security',
    'other',
];
const FINDING_CLASS_SET = new Set(FINDING_CLASSES);
export function normalizeFindingClass(value) {
    return typeof value === 'string' && FINDING_CLASS_SET.has(value)
        ? value
        : 'other';
}
/** Two findings of one class is the smallest concentration that is not a single incident. */
const CONCENTRATED_CLASS_MINIMUM = 2;
/** Three named classes bound the refusal line; the rest are summarized as a count. */
const MAX_CONCENTRATED_CLASSES = 3;
/**
 * Count one record's finding classes, normalizing each stored value first so a
 * missing or unknown class renders as `other` and never as its stored text.
 * Only repeated classes are returned, ordered by count; at most three are
 * named and the rest are summarized as a remainder count.
 */
export function concentratedFindingClasses(findings) {
    const counts = new Map();
    for (const finding of findings) {
        const findingClass = normalizeFindingClass(finding.class);
        counts.set(findingClass, (counts.get(findingClass) ?? 0) + 1);
    }
    const repeated = [...counts]
        .filter(([, count]) => count >= CONCENTRATED_CLASS_MINIMUM)
        .sort(([, left], [, right]) => right - left)
        .map(([findingClass, count]) => ({ class: findingClass, count }));
    return {
        classes: repeated.slice(0, MAX_CONCENTRATED_CLASSES),
        remainder: Math.max(0, repeated.length - MAX_CONCENTRATED_CLASSES),
    };
}
/**
 * The one refusal line for a concentrated-class summary: each named class with
 * its count and the two intended next actions. Returns undefined when no class
 * repeats, so a distinct or empty round adds no line.
 */
export function concentratedClassText(summary) {
    if (summary.classes.length === 0)
        return undefined;
    const named = summary.classes.map((entry) => `${entry.class} (${String(entry.count)})`);
    const classes = `${named.join(', ')}${summary.remainder === 0 ? '' : `, and ${String(summary.remainder)} more`}`;
    return `concentrated classes: ${classes}; remove the class with a design change, or record an owner decision to accept or defer it with a filed issue`;
}
/** The `; <class line>` suffix for a settled record, or the empty string. */
export function concentratedClassSuffix(findings) {
    const line = concentratedClassText(concentratedFindingClasses(findings));
    return line === undefined ? '' : `; ${line}`;
}
const REVIEWER_ID = /^[a-z][a-z0-9-]*$/u;
/** A value that could leak the reviewing machine into a committed approval. */
const MACHINE_PATH = /[A-Za-z]:[\\/]|\\\\|file:\/\/|(?:^|[\s"'=([{<`])\/[^\s"'`)\]}>]+|(?:^|[\s"'=([{<`])~[/\\]/iu;
const REVIEWER_KEYS = new Set(['provider', 'model', 'reasoningEffort', 'agentOptions', 'fallback']);
const AGENT_OPTION_KEYS = new Set(['provider', 'model', 'reasoningEffort', 'maxTokens']);
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function nonEmpty(value, field) {
    if (typeof value !== 'string' || value.trim() === '') {
        throw new Error(`workflows ${field} must be a non-empty string`);
    }
    return value;
}
/**
 * Validate the row's `reviewers` map. A provider that is registered without
 * `agentOptions` support rejects a model or effort at load; an unregistered
 * provider is not a load error and fails the run with the target name.
 */
export function resolveReviewers(raw, providerSupportsOptions) {
    if (raw === undefined)
        return {};
    if (!isRecord(raw))
        throw new Error('workflows reviewers must be an object');
    const reviewers = {};
    for (const [id, value] of Object.entries(raw)) {
        if (!REVIEWER_ID.test(id)) {
            throw new Error(`workflows reviewers.${id} must be a lowercase kebab-case reviewer id`);
        }
        if (!isRecord(value))
            throw new Error(`workflows reviewers.${id} must be an object`);
        for (const key of Object.keys(value)) {
            if (!REVIEWER_KEYS.has(key)) {
                throw new Error(`workflows reviewers.${id} has an unknown field "${key}"`);
            }
        }
        const provider = nonEmpty(value.provider, `reviewers.${id}.provider`);
        const fallback = value.fallback === undefined
            ? undefined
            : nonEmpty(value.fallback, `reviewers.${id}.fallback`);
        if (fallback !== undefined && !REVIEWER_ID.test(fallback)) {
            throw new Error(`workflows reviewers.${id}.fallback must be a reviewer id`);
        }
        const model = value.model === undefined ? undefined : nonEmpty(value.model, `reviewers.${id}.model`);
        const reasoningEffort = value.reasoningEffort === undefined
            ? undefined
            : nonEmpty(value.reasoningEffort, `reviewers.${id}.reasoningEffort`);
        let agentOptions;
        if (value.agentOptions !== undefined) {
            if (!isRecord(value.agentOptions)) {
                throw new Error(`workflows reviewers.${id}.agentOptions must be an object`);
            }
            for (const key of Object.keys(value.agentOptions)) {
                if (!AGENT_OPTION_KEYS.has(key)) {
                    throw new Error(`workflows reviewers.${id}.agentOptions has an unknown field "${key}"`);
                }
            }
            for (const field of ['provider', 'model', 'reasoningEffort']) {
                const nested = value.agentOptions[field];
                if (nested !== undefined) {
                    nonEmpty(nested, `reviewers.${id}.agentOptions.${field}`);
                }
            }
            const maxTokens = value.agentOptions.maxTokens;
            if (maxTokens !== undefined &&
                (typeof maxTokens !== 'number' || !Number.isSafeInteger(maxTokens) || maxTokens < 1)) {
                throw new Error(`workflows reviewers.${id}.agentOptions.maxTokens must be a positive safe integer`);
            }
            agentOptions = value.agentOptions;
        }
        for (const value of [model, reasoningEffort]) {
            if (value !== undefined && MACHINE_PATH.test(value)) {
                throw new Error(`workflows reviewers.${id} must name a model or effort id, not a machine path`);
            }
        }
        for (const value of Object.values(agentOptions ?? {})) {
            if (typeof value === 'string' && MACHINE_PATH.test(value)) {
                throw new Error(`workflows reviewers.${id}.agentOptions must not carry a machine path`);
            }
        }
        if ((model !== undefined || reasoningEffort !== undefined || agentOptions !== undefined) &&
            providerSupportsOptions?.(provider) === false) {
            throw new Error(`workflows reviewers.${id} sets model/reasoningEffort/agentOptions, but provider "${provider}" does not declare agentOptions support; remove the option or choose a capable provider`);
        }
        reviewers[id] = {
            provider,
            ...(fallback === undefined ? {} : { fallback }),
            ...(model === undefined ? {} : { model }),
            ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
            ...(agentOptions === undefined ? {} : { agentOptions }),
        };
    }
    for (const [id, config] of Object.entries(reviewers)) {
        if (config.fallback === undefined)
            continue;
        if (reviewers[config.fallback] === undefined) {
            throw new Error(`workflows reviewers.${id}.fallback names unknown reviewer "${config.fallback}"`);
        }
    }
    return reviewers;
}
/** Resolve one reviewer for a run; a missing id names the config and remedy. */
export function resolveReviewer(reviewers, target) {
    const config = reviewers[target];
    if (config === undefined) {
        return {
            ok: false,
            error: `review target "${target}" is not configured; add reviewers.${target} to the workflows row with a provider`,
        };
    }
    return {
        ok: true,
        reviewer: {
            id: target,
            provider: config.provider,
            ...(config.model === undefined ? {} : { model: config.model }),
            ...(config.reasoningEffort === undefined ? {} : { reasoningEffort: config.reasoningEffort }),
            ...(config.fallback === undefined ? {} : { fallback: config.fallback }),
            ...(config.agentOptions === undefined ? {} : { agentOptions: config.agentOptions }),
        },
    };
}
export const DEFAULT_REVIEW_QUEUE = Object.freeze({
    enabled: true,
    concurrency: 10,
    maxQueued: 16,
    maxAttempts: 3,
    baseDelayMs: 5_000,
    maxDelayMs: 60_000,
    // Above the default review timeout: a review waiting behind the concurrency
    // limit must outlast a full review, or the section runs the engine starts
    // together settle as queue-timeout before a slot frees.
    waitTimeoutMs: 1_200_000,
});
/** Inclusive bounds the queue consumers enforce per live numeric field. */
export const REVIEW_QUEUE_LIMITS = {
    maxAttempts: [1, 10],
    baseDelayMs: [0, 3_600_000],
    maxDelayMs: [0, 3_600_000],
};
/** Inclusive bounds the review timeout consumer enforces. */
export const REVIEW_TIMEOUT_LIMITS = [1_000, 3_600_000];
const REVIEW_QUEUE_KEYS = new Set([
    'enabled',
    'concurrency',
    'maxQueued',
    'maxAttempts',
    'baseDelayMs',
    'maxDelayMs',
    'waitTimeoutMs',
]);
/** Current snapshot of a possibly-live Schema volatile reference. */
function current(value) {
    return typeof value === 'object' &&
        value !== null &&
        typeof value.get === 'function'
        ? value.get()
        : value;
}
function integerIn(value, field, min, max) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
        throw new Error(`workflows reviewQueue.${field} must be an integer between ${String(min)} and ${String(max)}`);
    }
    return value;
}
/**
 * Read the retry budget. `maxAttempts`, `baseDelayMs`, and `maxDelayMs` are
 * live: the scheduler and the queue read them again on every attempt and
 * retry, so a settings edit applies without a remount.
 */
export function resolveReviewQueue(raw) {
    if (raw === undefined)
        return DEFAULT_REVIEW_QUEUE;
    if (!isRecord(raw))
        throw new Error('workflows reviewQueue must be an object');
    for (const key of Object.keys(raw)) {
        if (!REVIEW_QUEUE_KEYS.has(key)) {
            throw new Error(`workflows reviewQueue has an unknown field "${key}"`);
        }
    }
    const enabled = current(raw.enabled);
    if (enabled !== undefined && typeof enabled !== 'boolean') {
        throw new Error('workflows reviewQueue.enabled must be a boolean');
    }
    const integer = (field) => {
        const value = current(raw[field]);
        if (value === undefined)
            return DEFAULT_REVIEW_QUEUE[field];
        const [min, max] = REVIEW_QUEUE_LIMITS[field];
        return integerIn(value, field, min, max);
    };
    // Validate the live fields once so a bad profile still fails the load.
    integer('maxAttempts');
    integer('baseDelayMs');
    integer('maxDelayMs');
    return {
        enabled: enabled ?? DEFAULT_REVIEW_QUEUE.enabled,
        concurrency: raw.concurrency === undefined
            ? DEFAULT_REVIEW_QUEUE.concurrency
            : integerIn(raw.concurrency, 'concurrency', 1, 10),
        maxQueued: raw.maxQueued === undefined
            ? DEFAULT_REVIEW_QUEUE.maxQueued
            : integerIn(raw.maxQueued, 'maxQueued', 1, 100),
        get maxAttempts() {
            return integer('maxAttempts');
        },
        get baseDelayMs() {
            return integer('baseDelayMs');
        },
        get maxDelayMs() {
            return integer('maxDelayMs');
        },
        waitTimeoutMs: raw.waitTimeoutMs === undefined
            ? DEFAULT_REVIEW_QUEUE.waitTimeoutMs
            : integerIn(raw.waitTimeoutMs, 'waitTimeoutMs', 1_000, 3_600_000),
    };
}
export const DEFAULT_REVIEW_TIMEOUT_MS = 600_000;
/** Resolve `timeouts.review`; a timeout outside the bounded range fails load. */
export function resolveReviewTimeout(raw) {
    if (raw === undefined)
        return DEFAULT_REVIEW_TIMEOUT_MS;
    if (!isRecord(raw))
        throw new Error('workflows timeouts must be an object');
    for (const key of Object.keys(raw)) {
        if (key !== 'review')
            throw new Error(`workflows timeouts has an unknown field "${key}"`);
    }
    const review = current(raw.review);
    if (review === undefined)
        return DEFAULT_REVIEW_TIMEOUT_MS;
    return integerIn(review, 'review', REVIEW_TIMEOUT_LIMITS[0], REVIEW_TIMEOUT_LIMITS[1]);
}
/**
 * A live `timeouts.review` reader for the engine. It validates the profile once
 * at load and re-reads the reference per review attempt, so a settings edit
 * applies to the next review without a remount.
 */
export function resolveReviewTimeoutSource(raw) {
    resolveReviewTimeout(raw);
    if (!isRecord(raw))
        return () => DEFAULT_REVIEW_TIMEOUT_MS;
    const review = raw.review;
    return () => review === undefined
        ? DEFAULT_REVIEW_TIMEOUT_MS
        : integerIn(current(review), 'review', REVIEW_TIMEOUT_LIMITS[0], REVIEW_TIMEOUT_LIMITS[1]);
}
/** The review step's record phase; a task-scoped record is always phase "task". */
export function reviewPhase(scope, phase) {
    return scope === 'task' ? 'task' : (phase ?? 'spec');
}
/** The workspace-relative local record path for one review. */
export function localReviewRecordPath(input) {
    if (!CHANGE_NAME.test(input.change))
        throw new Error(`"${input.change}" is not a change name`);
    const root = `.dsh/workflows/records/${input.definition}/${input.change}`;
    if (input.scope === 'task') {
        if (input.taskId === undefined || !TASK_ID_PATTERN.test(input.taskId)) {
            throw new Error('a task-scoped review record needs a 16-hex task id');
        }
        return `${root}/tasks/${input.taskId}.json`;
    }
    return `${root}/${reviewPhase('whole', input.phase)}.json`;
}
/** The committed portable approval path; the format is unchanged. */
export function portableApprovalPath(change, taskId) {
    if (!CHANGE_NAME.test(change))
        throw new Error(`"${change}" is not a change name`);
    if (!TASK_ID_PATTERN.test(taskId))
        throw new Error(`"${taskId}" is not a task id`);
    return `openspec/changes/${change}/reviews/${taskId}.json`;
}
/** The section digest: key, title, sorted covered ids/numbers/texts, the frozen
 * change artifacts, and the snapshot tree. Any coverage change invalidates it. */
export function sectionReviewDigest(section, artifactDigest, tree) {
    const covered = [...section.covered].sort((left, right) => {
        const leftKey = `${left.id}\u0000${left.number}`;
        const rightKey = `${right.id}\u0000${right.number}`;
        return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
    });
    return hashParts([
        'section-review-v2',
        section.key,
        section.title,
        ...covered.flatMap((task) => [task.id, task.number, task.text]),
        artifactDigest,
        tree ?? '',
    ]);
}
const MAX_FIELD_CHARS = 2_000;
/** Redact machine paths and credentials, then bound the result. */
export function sanitizeReviewText(text, maximum = MAX_FIELD_CHARS) {
    const redacted = text
        .replace(/\bauthorization(?:\\?["'])?\s*[=:][\s\S]*?(?=\r?\n|$)/gi, '[secret]')
        .replace(/\b(?:cookie|set-cookie)(?:\\?["'])?\s*[=:][\s\S]*?(?=\r?\n|$)/gi, '[secret]')
        .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1[secret]@')
        .replace(/\bfile:\/\/[^\s"'`)]*/gi, '[path]')
        .replace(/\b[A-Za-z]:[\\/][^\s"'`)]*/g, '[path]')
        .replace(/\\\\[^\s"'`)]+/g, '[path]')
        .replace(/~[/\\][^\s"'`)]*/g, '[path]')
        .replace(/(^|[\s"'=([{<`])\/[^\s"'`)\]}<>]+/g, '$1[path]')
        .replace(/\b[A-Za-z0-9_.-]*(?:token|password|passwd|secret|passphrase|api[_-]?key|apikey|private[_-]?key|cookie|session)[A-Za-z0-9_.-]*(?:\\?["'])?\s*[=:]\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\\"(?:[^"\\]|\\.)*?\\"|\\'(?:[^'\\]|\\.)*?\\'|[^\s"',;}]+)/gi, '[secret]')
        .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[secret]')
        .replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|AKIA[0-9A-Z]{12,}|ghp_[A-Za-z0-9]{20,}|xox[bap]-[A-Za-z0-9-]{10,})\b/g, '[secret]')
        .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[secret]');
    return redacted.length <= maximum ? redacted : `${redacted.slice(0, maximum - 1)}…`;
}
/**
 * Accept exactly one fenced JSON verdict that echoes the requested digest. With
 * prior ids the verdict is a focused re-review: it confirms every prior finding
 * by id, and an open prior id is repeated by exactly one finding.
 */
export function parseReviewVerdict(text, expectedDigest, priorIds) {
    const blocks = [];
    // Every fenced block counts, whatever its language: one verdict, no extras.
    const fence = /```[^\n]*\r?\n([\s\S]*?)```/g;
    for (const match of text.matchAll(fence))
        blocks.push(match[1] ?? '');
    if (blocks.length === 0) {
        return {
            ok: false,
            error: 'the reviewer returned no fenced JSON verdict; exactly one fenced block is required',
        };
    }
    if (blocks.length > 1) {
        return {
            ok: false,
            error: `the reviewer returned ${String(blocks.length)} fenced blocks; exactly one JSON verdict is required`,
        };
    }
    let value;
    try {
        value = JSON.parse(blocks[0]);
    }
    catch (error) {
        return {
            ok: false,
            error: `the fenced verdict is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
        };
    }
    if (!isRecord(value))
        return { ok: false, error: 'the fenced verdict must be a JSON object' };
    if (value.digest !== expectedDigest) {
        return {
            ok: false,
            error: 'the verdict digest does not match the prepared digest; re-run the review on the current inputs',
        };
    }
    const verdict = value.verdict;
    if (verdict !== 'PASS' && verdict !== 'FINDINGS') {
        return { ok: false, error: 'the verdict must be "PASS" or "FINDINGS"' };
    }
    const rawFindings = value.findings ?? [];
    if (!Array.isArray(rawFindings)) {
        return { ok: false, error: 'the verdict findings must be a list' };
    }
    const findings = [];
    for (const [index, raw] of rawFindings.entries()) {
        const position = `finding #${String(index + 1)}`;
        if (!isRecord(raw))
            return { ok: false, error: `${position} must be an object` };
        if (raw.severity !== 'P0' && raw.severity !== 'P1') {
            return { ok: false, error: `${position} severity must be "P0" or "P1"` };
        }
        if (typeof raw.title !== 'string' || raw.title.trim() === '') {
            return { ok: false, error: `${position}.title must be a non-empty string` };
        }
        if (typeof raw.evidence !== 'string' || raw.evidence.trim() === '') {
            return { ok: false, error: `${position}.evidence must be a non-empty string` };
        }
        if (typeof raw.fix !== 'string' || raw.fix.trim() === '') {
            return { ok: false, error: `${position}.fix must be a non-empty string` };
        }
        findings.push({
            severity: raw.severity,
            class: normalizeFindingClass(raw.class),
            title: sanitizeReviewText(raw.title),
            evidence: sanitizeReviewText(raw.evidence),
            fix: sanitizeReviewText(raw.fix),
            ...(typeof raw.previousId === 'string' ? { previousId: raw.previousId } : {}),
        });
    }
    let previous;
    if (priorIds !== undefined) {
        const rawPrevious = value.previous;
        if (!Array.isArray(rawPrevious)) {
            return {
                ok: false,
                error: 'a focused re-review verdict needs a "previous" list with exactly one confirmation per prior finding id',
            };
        }
        const known = new Set(priorIds);
        const open = new Set();
        const seen = new Set();
        previous = [];
        for (const [index, raw] of rawPrevious.entries()) {
            const position = `previous #${String(index + 1)}`;
            if (!isRecord(raw))
                return { ok: false, error: `${position} must be an object` };
            if (typeof raw.id !== 'string') {
                return { ok: false, error: `${position}.id must be a string` };
            }
            if (!known.has(raw.id)) {
                return {
                    ok: false,
                    error: `${position} names unknown prior finding id "${raw.id}"; use the ids listed in the prompt`,
                };
            }
            if (seen.has(raw.id)) {
                return {
                    ok: false,
                    error: `${position} repeats prior finding id "${raw.id}"; exactly one confirmation per prior id is required`,
                };
            }
            if (raw.status !== 'closed' && raw.status !== 'open') {
                return { ok: false, error: `${position}.status must be "closed" or "open"` };
            }
            if (raw.severity !== undefined && raw.severity !== 'P0' && raw.severity !== 'P1') {
                return { ok: false, error: `${position}.severity must be "P0" or "P1"` };
            }
            seen.add(raw.id);
            if (raw.status === 'open')
                open.add(raw.id);
            previous.push({
                id: raw.id,
                status: raw.status,
                ...(raw.severity === undefined ? {} : { severity: raw.severity }),
            });
        }
        const missing = priorIds.filter((id) => !seen.has(id));
        if (missing.length > 0) {
            return {
                ok: false,
                error: `the verdict omits prior finding id(s) ${missing.join(', ')}; exactly one confirmation per prior id is required`,
            };
        }
        // An open P1 does not block a PASS; an open P0 (or one without a declared
        // severity) still does, so the review threshold and the validator agree.
        const confirmed = previous ?? [];
        const blockingOpen = [...open].filter((id) => (confirmed.find((entry) => entry.id === id)?.severity ?? 'P0') !== 'P1');
        if (verdict === 'PASS' && blockingOpen.length > 0) {
            return {
                ok: false,
                error: 'verdict PASS requires every open prior finding to be severity "P1"',
            };
        }
        const named = new Map();
        for (const [index, raw] of rawFindings.entries()) {
            const position = `finding #${String(index + 1)}`;
            const previousId = isRecord(raw) ? raw.previousId : undefined;
            if (previousId === undefined)
                continue;
            if (typeof previousId !== 'string') {
                return { ok: false, error: `${position}.previousId must be a string` };
            }
            if (!known.has(previousId)) {
                return {
                    ok: false,
                    error: `${position}.previousId names unknown prior finding id "${previousId}"`,
                };
            }
            if (!open.has(previousId)) {
                return {
                    ok: false,
                    error: `${position} names prior finding "${previousId}", but that confirmation is "closed"; a closed finding is not reported again`,
                };
            }
            named.set(previousId, (named.get(previousId) ?? 0) + 1);
        }
        for (const id of open) {
            const count = named.get(id) ?? 0;
            if (count !== 1) {
                return {
                    ok: false,
                    error: count === 0
                        ? `the open prior finding "${id}" is not named by a finding; add previousId "${id}" to exactly one finding`
                        : `the open prior finding "${id}" is named by ${String(count)} findings; exactly one finding may carry previousId "${id}"`,
                };
            }
        }
    }
    if (verdict === 'PASS' && findings.length > 0) {
        // A PASS may list the remaining P1 observations; a P0 finding is a failure
        // and must make the verdict FINDINGS instead.
        if (!findings.every((finding) => finding.severity === 'P1')) {
            return {
                ok: false,
                error: 'verdict PASS may carry only P1 findings; report a P0 as FINDINGS',
            };
        }
    }
    if (verdict === 'FINDINGS' && findings.length === 0) {
        return { ok: false, error: 'verdict FINDINGS requires at least one P0/P1 finding' };
    }
    return {
        ok: true,
        verdict,
        findings,
        ...(previous === undefined ? {} : { previous }),
    };
}
/** The shipped bundled review instructions live beside the definitions. */
export function reviewAssetsDirectory() {
    const candidates = [
        fileURLToPath(new URL('../../assets/reviews', import.meta.url)),
        fileURLToPath(new URL('../assets/reviews', import.meta.url)),
    ];
    for (const candidate of candidates) {
        try {
            readFileSync(join(candidate, 'review-task.md'), 'utf8');
            return candidate;
        }
        catch {
            // try the next layout
        }
    }
    throw new Error(`workflow review instructions were not found at ${candidates.join(' or ')}`);
}
export function readReviewInstruction(id) {
    if (!/^[a-z0-9][a-z0-9-]*$/u.test(id)) {
        throw new Error(`review instruction "${id}" is not a bundled instruction id`);
    }
    try {
        return readFileSync(join(reviewAssetsDirectory(), `${id}.md`), 'utf8');
    }
    catch (error) {
        throw new Error(`bundled review instruction "${id}" could not be read: ${error instanceof Error ? error.message : String(error)}`);
    }
}
/** One-line prompt token: the review-key line must never be split by its unit. */
function promptKeyToken(value) {
    const token = value
        .replace(/\p{Cc}+/gu, ' ')
        .replace(/\s+/gu, ' ')
        .trim();
    if (token === '')
        return 'untitled';
    if (token.length <= 120)
        return token;
    // Two long headings can share their first 120 characters; the hash keeps the
    // shortened key (and its snapshot path) unique to the complete parser key.
    const hash = createHash('sha256').update(token).digest('hex').slice(0, 12);
    return `${token.slice(0, 106)}-${hash}`;
}
/**
 * The stable review key: `review:<change>:section:<key>` for a section unit,
 * `:task:<id>` for a per-task unit, or `:whole:<phase>` for a whole-scope
 * review. The prompt line is the Codex provider's thread key, so the same unit
 * resumes the same reviewer conversation and a different unit never does.
 */
export function reviewUnitKey(input) {
    if (input.scope !== 'task') {
        return `review:${input.change}:whole:${promptKeyToken(reviewPhase('whole', input.phase))}`;
    }
    if (input.section !== undefined) {
        return `review:${input.change}:section:${promptKeyToken(input.section.key)}`;
    }
    if (input.task !== undefined) {
        return `review:${input.change}:task:${input.task.id}`;
    }
    throw new Error('a task review prompt needs a task id or a section unit');
}
/** Bounds for the focused diff; only the diff is bounded, never the prior inventory. */
const MAX_CHANGED_PATHS = 200;
const MAX_DIFF_LINES = 400;
const MAX_DIFF_BYTES = 32 * 1024;
const MAX_PREVIOUS_FINDINGS_BYTES = 256 * 1024;
/** A snapshot tree is a 40-hex git tree id; a live-worktree digest is 64 hex. */
const GIT_TREE = /^[0-9a-f]{40}$/u;
/** The complete prior-finding inventory, keyed by its stable id. Never truncated. */
function previousFindingsBlock(previous) {
    const lines = ['## Previous findings', ''];
    for (const entry of previous) {
        const finding = entry.finding;
        lines.push(`- ${entry.id} [${finding.severity}] (${finding.class}) ${finding.title}`, `  - Evidence: ${finding.evidence}`, `  - Fix: ${finding.fix}`);
    }
    return lines.join('\n');
}
/** The changed-path list and the fenced bounded patch. */
function changesSinceBlock(changes) {
    const lines = [
        '## Changes since the last review',
        '',
        `The prior reviewed tree is \`${changes.fromTree}\`; the current reviewed tree is \`${changes.toTree}\`.`,
        '',
        changes.pathsTruncated
            ? `Changed paths (the first ${String(changes.paths.length)}; the list is bounded):`
            : `Changed paths (${String(changes.paths.length)}):`,
    ];
    if (changes.paths.length === 0)
        lines.push('(none)');
    for (const path of changes.paths)
        lines.push(`- ${path}`);
    if (changes.patchTruncated) {
        const readable = changes.reviewCwd === undefined
            ? 'the current reviewed worktree'
            : `the current snapshot checkout at ${changes.reviewCwd}`;
        lines.push('', `The patch is truncated at the ${String(MAX_DIFF_LINES)}-line / ${String(MAX_DIFF_BYTES / 1024)} KiB bound; read the full change in ${readable}.`);
    }
    lines.push('', '```diff', changes.patch, '```');
    return lines.join('\n');
}
/** The fallback line naming why no diff could be rendered. */
function unavailableDiffBlock(focused) {
    const cause = focused.diffUnavailable ?? 'the prior diff is unavailable';
    return `The diff since the prior reviewed tree is unavailable: ${cause}. Confirm the prior findings above from the current reviewed state, and report as new only a P0/P1 introduced since the prior review.`;
}
/** Render the bundled instruction with the review's digest-bound context. */
export function renderReviewPrompt(input) {
    const lines = [
        readReviewInstruction(input.instruction).trimEnd(),
        '',
        '## Native review',
        '',
        `- Rule: ${input.rule}`,
        `- Change: ${input.change}`,
        `- Scope: ${input.scope}`,
    ];
    if (input.phase !== undefined)
        lines.push(`- Phase: ${input.phase}`);
    if (input.task !== undefined) {
        lines.push(`- Task: ${input.task.number ?? ''} ${input.task.text}`.trimEnd());
        lines.push(`- Task id: ${input.task.id}`);
    }
    if (input.section !== undefined) {
        lines.push(`- Section: ${input.section.title === '' ? '(untitled)' : input.section.title} (key ${input.section.key})`);
        lines.push('- Covered checked tasks:');
        for (const task of input.section.covered) {
            lines.push(`  - ${task.number} ${task.text} (${task.id})`);
        }
        if (input.section.unchecked.length > 0) {
            lines.push('- Unchecked tasks in this section (not reviewed):');
            for (const task of input.section.unchecked) {
                lines.push(`  - ${task.number} ${task.text}`);
            }
        }
        lines.push('- One verdict covers the whole section. Name the affected task number in every finding, and report a finding when one covered task is incomplete.');
    }
    lines.push(`- Digest: ${input.digest}`);
    lines.push(`- Review key: ${reviewUnitKey(input)}`);
    lines.push(input.snapshot
        ? '- Reviewed state: a frozen worktree snapshot taken when the review started; later writes are not in it.'
        : '- Reviewed state: the live worktree; a changed input discards the verdict.');
    const contextParts = [input.extra]
        .map((value) => value?.trim() ?? '')
        .filter((value) => value !== '');
    if (contextParts.length > 0)
        lines.push('', '## Context', '', contextParts.join('\n\n'));
    if (input.focused !== undefined) {
        lines.push('', previousFindingsBlock(input.focused.previous));
        lines.push('', input.focused.changes === undefined
            ? unavailableDiffBlock(input.focused)
            : changesSinceBlock(input.focused.changes));
        // The frozen snapshot excludes the active change directory, so the tree
        // diff never carries the artifacts the digest also binds.
        lines.push('', 'The change artifacts (proposal, design, delta specs, and tasks) are outside this tree diff; read them in the current snapshot before confirming.');
    }
    lines.push('', "- Severity rubric. P0 (blocks) only with a reproducible test or a probe on the shipped code showing: lost or corrupted persisted state (run, approval, record), a gate or security bypass, a reviewer activation that contradicts a stop recorded in this process, or a crash on the main path. Anything else is at most P1 (limited blast radius, no data loss, no gate bypass). A theoretical interleaving without a reproduction is hardening, not a finding: mention it in prose. After a unit's third round only a new P0 with a reproduction blocks. If every finding is P1, return PASS and record those findings: FINDINGS is reserved for a P0.", '', 'Return exactly one fenced JSON block whose `digest` is the value above, `verdict` is `PASS` or `FINDINGS`, and `findings` lists only P0/P1 items with `class`, `title`, `evidence`, and `fix`. Prose outside that block is ignored.');
    if (input.focused !== undefined) {
        lines.push('', 'This is a focused re-review: also return `previous` with exactly one `{ "id": "f1", "status": "closed" | "open" }` entry for every prior id listed above, and repeat each `open` prior id by exactly one finding carrying `previousId` with that id. A `closed` prior id must not be named by a finding.');
    }
    return lines.join('\n');
}
/**
 * The bounded live-panel preview of one review's assignment: the change, scope,
 * task or section, digest, review key, and attempt. It is built from the same
 * fields as the real prompt but never includes the bundled instruction body,
 * the prior findings, or the diff, so two units cannot collapse to the same
 * generic prefix before the cap.
 */
/** Match a workspace path case-insensitively with either slash at each separator. */
export function workspacePattern(workspace) {
    const escapePattern = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    const parts = workspace
        .replace(/[\\/]+/gu, '\u0000')
        .split('\u0000')
        .filter((part) => part !== '');
    const body = parts.map((part) => escapePattern(part)).join('[\\\\/]+');
    return new RegExp(body === '' ? escapePattern(workspace) : body, 'giu');
}
/**
 * The preview for a review assignment: its rule, change, scope, and the unit's
 * identifying fields before the cap. It deliberately omits the instruction body,
 * the prior findings, or the diff, so two units cannot collapse to the same
 * generic prefix before the cap.
 */
export function renderReviewPreview(input, attempt = 1, workspace = '') {
    // The exact workspace is replaced before the generic redaction: a path with a
    // space would otherwise be split and leave its directory names in the preview.
    // Windows paths match case-insensitively with either slash at each separator.
    const redacted = (text) => workspace === '' ? text : text.replace(workspacePattern(workspace), '[path]');
    const lines = [`Rule: ${input.rule}`, `Change: ${input.change}`, `Scope: ${input.scope}`];
    if (input.phase !== undefined)
        lines.push(`Phase: ${input.phase}`);
    if (input.task !== undefined) {
        // The identifying id precedes the free text and the text is bounded on its
        // own, so a long task cannot push the id past the preview cap.
        lines.push(`Task id: ${input.task.id}`);
        // Redact before the display cap: a credential cut mid-value no longer
        // matches the sanitizer and would leak its prefix.
        lines.push(`Task: ${input.task.number ?? ''} ${sanitizeReviewText(redacted(input.task.text), 500)}`.trimEnd());
    }
    if (input.section !== undefined) {
        const raw = input.section.title === '' ? '(untitled)' : input.section.title;
        const title = sanitizeReviewText(redacted(raw), 300);
        lines.push(`Section: ${title} (key ${input.section.key})`);
        lines.push(`Covered tasks: ${String(input.section.covered.length)}`);
    }
    lines.push(`Digest: ${input.digest}`);
    // The section key can be a shortened heading; the stable record id never
    // carries a workspace path fragment past the redaction.
    lines.push(`Review key: ${input.section !== undefined ? input.section.recordId : reviewUnitKey(input)}`);
    lines.push(`Attempt: ${String(Math.max(1, attempt))}`);
    lines.push(input.snapshot
        ? 'Reviewed state: a frozen worktree snapshot taken when the review started'
        : 'Reviewed state: the live worktree');
    // The assembled preview is redacted as one string: the section and review keys
    // can carry an unnumbered heading's workspace path too.
    return sanitizeReviewText(redacted(lines.join('\n')));
}
function hashParts(parts) {
    const hash = createHash('sha256');
    for (const part of parts) {
        hash.update(part);
        hash.update('\0');
    }
    return hash.digest('hex');
}
/** The per-scope digest lives with the evidence verifier; kept importable here. */
export { reviewDigest } from './evidence.js';
/** Write one file atomically: temp beside the target, then rename. */
export async function writeReviewFileAtomic(file, bytes, cancelled, createParents = true) {
    // A portable approval is written only into an existing change directory; the
    // caller creates the leaf itself so a late verdict cannot recreate an
    // archived change's tree.
    if (createParents)
        await mkdir(dirname(file), { recursive: true });
    const temporary = `${file}.${String(process.pid)}.${randomBytes(4).toString('hex')}.tmp`;
    await writeFile(temporary, bytes);
    try {
        // The run may settle completed-soft while the temporary file is prepared;
        // the commit must not land in that window.
        if (cancelled?.() === true) {
            throw new Error('the run settled completed-soft before its record was committed; the late verdict is discarded');
        }
        await rename(temporary, file);
        // A fence can land while the rename is in flight; never leave the
        // committed record behind for a settled integration run.
        if (cancelled?.() === true) {
            await unlink(file).catch(() => undefined);
            throw new Error('the run settled completed-soft while its record was committed; the late verdict is discarded');
        }
    }
    catch (error) {
        await unlink(temporary).catch(() => undefined);
        throw error;
    }
}
/**
 * Resolve a workspace-relative record path and prove every existing ancestor
 * stays inside the canonical workspace. A linked store would otherwise publish
 * outside the workspace, which evidence validation cannot undo after the write.
 */
export async function containedRecordTarget(workspace, relative) {
    if (isAbsolute(relative) || relative.split('/').includes('..')) {
        throw new Error(`the record path "${relative}" escapes the workspace`);
    }
    const root = await realpath(workspace);
    const segments = relative.split('/');
    if (segments.some((segment) => segment === '' || segment === '.')) {
        throw new Error(`the record path "${relative}" is not a normalized path`);
    }
    let current = root;
    for (const segment of segments.slice(0, -1)) {
        current = join(current, segment);
        const info = await lstat(current).catch(() => undefined);
        if (info === undefined)
            break;
        if (info.isSymbolicLink()) {
            throw new Error(`the record directory "${relative}" passes through a link; remove the link`);
        }
        const real = await realpath(current).catch(() => undefined);
        if (real === undefined || !isInside(root, real)) {
            throw new Error(`the record directory "${relative}" escapes the workspace`);
        }
    }
    return join(root, ...segments);
}
const jsonText = (value) => `${JSON.stringify(value, null, 2)}\n`;
/** The committed approval subset; the field set and order are the stable format. */
export function portableApprovalOf(record) {
    return {
        rule: record.rule,
        change: record.change,
        scope: 'task',
        taskId: record.taskId,
        digest: record.digest,
        ...(record.worktreeDigest === undefined ? {} : { worktreeDigest: record.worktreeDigest }),
        verdict: 'PASS',
        findings: [],
        target: record.target,
        time: record.time,
    };
}
/** Write the local review record; the path is derived from the record. */
export async function writeLocalReviewRecord(workspace, record, cancelled) {
    try {
        const path = localReviewRecordPath(record);
        const target = await containedRecordTarget(workspace, path);
        // The run may have settled completed-soft while the target was resolved.
        if (cancelled?.() === true) {
            return {
                ok: false,
                error: 'the run settled completed-soft before its record was written; the late verdict is discarded',
            };
        }
        const text = jsonText(record);
        const bytes = Buffer.byteLength(text, 'utf8');
        if (bytes > MAX_REVIEW_RECORD_BYTES) {
            return {
                ok: false,
                error: `the review record is ${String(bytes)} bytes, over the ${String(MAX_REVIEW_RECORD_BYTES)}-byte settlement bound; reduce the finding count or lengths`,
            };
        }
        await writeReviewFileAtomic(target, text, cancelled);
        return { ok: true, path };
    }
    catch (error) {
        return {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
        };
    }
}
/** Write the committed approval before the local record; a task PASS only. */
export async function writePortableApproval(workspace, record, cancelled) {
    if (record.scope !== 'task' || record.taskId === undefined) {
        return { ok: false, error: 'a committed approval is written only for a task-scoped PASS' };
    }
    if (cancelled?.() === true) {
        return {
            ok: false,
            error: 'the run settled completed-soft before its approval was written; the late verdict is discarded',
        };
    }
    if (record.verdict !== 'PASS') {
        return { ok: false, error: 'a committed approval requires a PASS verdict' };
    }
    const target = record.target;
    if (target.provider.trim() === '' ||
        MACHINE_PATH.test(target.provider) ||
        (target.model !== undefined && MACHINE_PATH.test(target.model)) ||
        (target.reasoningEffort !== undefined && MACHINE_PATH.test(target.reasoningEffort))) {
        return {
            ok: false,
            error: 'the approval target carries a machine path or empty provider; use a provider/model id, not a filesystem path',
        };
    }
    // A publication that lands after the change left the active tree must not
    // recreate its directory: validate containment first, then create only the
    // `reviews` leaf and write without creating parents.
    const relative = portableApprovalPath(record.change, record.taskId);
    let resolved;
    try {
        resolved = await containedRecordTarget(workspace, relative);
    }
    catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    try {
        await mkdir(dirname(resolved), { recursive: false });
    }
    catch (error) {
        if (error.code !== 'EEXIST') {
            return {
                ok: false,
                error: 'the change is not active under openspec/changes; the late verdict is discarded and no directory is created',
            };
        }
    }
    try {
        await writeReviewFileAtomic(resolved, jsonText(portableApprovalOf(record)), cancelled, false);
        return { ok: true, path: relative };
    }
    catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}
/** The local record path one review attempt publishes to. */
export function reviewRecordPathOf(input) {
    const spec = input.step.review;
    if (spec === undefined)
        throw new Error(`step "${input.step.id}" declares no review`);
    const taskId = input.prepared.section?.recordId ?? input.task?.id;
    return localReviewRecordPath({
        definition: reviewStoreOf(input.definition, input.step),
        change: input.change,
        scope: spec.scope,
        ...(spec.phase === undefined ? {} : { phase: spec.phase }),
        ...(taskId === undefined ? {} : { taskId }),
    });
}
/** Read the authoritative record's comparable fingerprint; absent or unreadable is undefined. */
export async function readReviewRecordFingerprint(workspace, input) {
    try {
        const raw = await readFile(join(workspace, reviewRecordPathOf(input)), 'utf8');
        return JSON.stringify(JSON.parse(raw));
    }
    catch {
        return undefined;
    }
}
/**
 * Discard a completion whose authoritative record changed after the start
 * baseline: a superseded or late attempt never writes over its successor.
 */
async function supersededOutcome(input, now) {
    if (input.baseline === undefined)
        return undefined;
    const current = await readReviewRecordFingerprint(input.context.workspace, input);
    if (current === input.baseline.fingerprint)
        return undefined;
    const reason = 'a newer review record was published while this review ran; its late completion is discarded and the authoritative record is unchanged';
    return {
        run: settleStep(input.run, input.step.id, 'failed', { at: now, reason }),
        error: reason,
        discarded: true,
    };
}
/** Record an engine-side failure (queue full, timeout) as an ERROR review record. */
export async function recordReviewFailure(input) {
    const now = input.now ?? Date.now();
    const publishedAt = input.publishedAt ?? Date.now();
    const request = { ...input, runner: {}, timeoutMs: 0 };
    const base = baseRecord(request, now);
    const record = input.thread === undefined
        ? base
        : { ...base, threadId: input.thread.id, threadReuse: input.thread.reuse };
    return writeErrorRecord(request, record, input.error, input.failureClass, publishedAt);
}
function targetIdentity(reviewer) {
    // The record carries the effective selection, including options supplied
    // through agentOptions; the reviewer binding compares these exact values.
    const options = reviewer.agentOptions ?? {};
    const model = reviewer.model ?? (typeof options.model === 'string' ? options.model : undefined);
    const reasoningEffort = reviewer.reasoningEffort ??
        (typeof options.reasoningEffort === 'string' ? options.reasoningEffort : undefined);
    return {
        provider: reviewer.provider,
        ...(model === undefined ? {} : { model }),
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
    };
}
/** The digest one prepared attempt records; the single formula settlement uses. */
export function preparedReviewDigest(prepared, step) {
    const artifactDigest = prepared.artifactDigest ?? prepared.specDigest;
    return prepared.section === undefined
        ? reviewDigest({
            scope: step.review?.scope ?? 'whole',
            specDigest: prepared.specDigest,
            ...(prepared.tree === undefined ? {} : { tree: prepared.tree }),
            ...(prepared.artifactDigest === undefined
                ? {}
                : { artifactDigest: prepared.artifactDigest }),
        })
        : sectionReviewDigest(prepared.section, artifactDigest, prepared.tree);
}
/**
 * The digests a fresh attempt on one unit would record from the given live
 * inputs. A snapshot attempt binds the frozen input tree; a live fallback binds
 * the worktree digest, so both are candidates and a record from either path can
 * prove the unit unchanged.
 */
export function reviewUnitDigests(input) {
    const spec = input.step.review;
    if (spec === undefined)
        return [];
    if (input.section !== undefined) {
        const digests = [];
        if (input.tree !== undefined) {
            digests.push(sectionReviewDigest(input.section, input.specDigest, input.tree));
        }
        if (input.live !== undefined) {
            digests.push(sectionReviewDigest(input.section, input.specDigest, input.live));
        }
        return digests;
    }
    if (spec.scope === 'task') {
        const digests = [];
        for (const tree of [input.tree, input.live]) {
            if (tree !== undefined) {
                digests.push(reviewDigest({
                    scope: 'task',
                    specDigest: input.specDigest,
                    tree,
                    artifactDigest: input.specDigest,
                }));
            }
        }
        return digests;
    }
    const bindsWorktree = input.step.evidence?.kind === 'record' && input.step.evidence.digest === 'current-worktree';
    if (!bindsWorktree)
        return [reviewDigest({ scope: 'whole', specDigest: input.specDigest })];
    return input.tree === undefined
        ? []
        : [reviewDigest({ scope: 'whole', specDigest: input.specDigest, tree: input.tree })];
}
/**
 * The digest a fresh attempt on one live unit would record, computed from the
 * workspace now. Compared with a settled record so an unchanged unit starts no
 * new round; an unreadable input yields no candidates and the caller stays due.
 */
export async function currentReviewUnitDigests(input) {
    const specDigest = await currentSpecDigest(input.workspace, input.change);
    if (specDigest === undefined)
        return [];
    const bindsWorktree = input.step.evidence?.kind === 'record' && input.step.evidence.digest === 'current-worktree';
    const needsTree = input.step.review?.scope === 'task' || bindsWorktree;
    const signal = input.signal ?? AbortSignal.timeout(60_000);
    const tree = needsTree
        ? await reviewInputTree(input.workspace, { dir: join(input.workspace, 'openspec', 'changes', input.change) }, input.runGit, signal).catch(() => undefined)
        : undefined;
    const live = input.step.review?.scope === 'task'
        ? await worktreeDigest(input.workspace, input.runGit, signal).catch(() => undefined)
        : undefined;
    return reviewUnitDigests({
        step: input.step,
        ...(input.section === undefined ? {} : { section: input.section }),
        specDigest,
        ...(tree === undefined ? {} : { tree }),
        ...(live === undefined ? {} : { live }),
    });
}
function baseRecord(input, now) {
    const spec = input.step.review;
    if (spec === undefined)
        throw new Error(`step "${input.step.id}" declares no review`);
    const identity = reviewIdentityOf(input.definition, input.step);
    const section = input.prepared.section;
    return {
        definition: reviewStoreOf(input.definition, input.step),
        rule: identity,
        change: input.change,
        phase: reviewPhase(spec.scope, spec.phase),
        scope: spec.scope,
        ...(section === undefined
            ? input.task === undefined
                ? {}
                : { taskId: input.task.id }
            : {
                taskId: section.recordId,
                section: section.key,
                sectionTitle: section.title,
                taskIds: section.covered.map((task) => task.id),
            }),
        digest: preparedReviewDigest(input.prepared, input.step),
        ...(input.prepared.scopeDigest === undefined
            ? {}
            : { scopeDigest: input.prepared.scopeDigest }),
        ...(input.prepared.tree === undefined
            ? {}
            : {
                worktreeDigest: hashParts([
                    section === undefined ? 'task-review-snapshot-v1' : 'section-review-snapshot-v1',
                    input.prepared.tree,
                ]),
                reviewedTree: input.prepared.tree,
            }),
        ...(input.attempts === undefined ? {} : { attempts: input.attempts }),
        target: targetIdentity(input.reviewer),
        reviewer: input.reviewer.id,
        session: input.session,
        runId: input.run.id,
        time: new Date(now).toISOString(),
    };
}
/**
 * The step's record contract narrowed to the ERROR verdict, when it is one.
 * Shared with the intake, which consumes a current matching ERROR without
 * starting a second review.
 */
export function errorContractOf(evidence) {
    if (evidence.kind !== 'record')
        return undefined;
    const { verdict: _verdict, verdicts: _verdicts, ...rest } = evidence;
    return { ...rest, verdict: 'ERROR' };
}
/**
 * The step's record contract narrowed to the PASS verdict, when it is one.
 * Shared with the intake: a whole-scope step's declared PASS|ERROR contract must
 * never complete a new run's step from a predecessor's stored ERROR.
 */
export function passContractOf(evidence) {
    if (evidence.kind !== 'record')
        return undefined;
    const { verdict: _verdict, verdicts: _verdicts, ...rest } = evidence;
    return { ...rest, verdict: 'PASS' };
}
/**
 * The failed review steps whose current record is a contract-matching ERROR.
 * Only those failures are provisional turn-close evidence: a recordless failure
 * (unreadable artifacts, an unpublished ERROR) or a record that no longer
 * matches the step contract keeps the close blocked.
 */
export async function provisionalReviewSteps(run, definition, context) {
    const steps = new Set();
    for (const step of definition.steps) {
        if (step.executor !== 'review')
            continue;
        if (run.steps.find((entry) => entry.id === step.id)?.state !== 'failed')
            continue;
        const contract = errorContractOf(step.evidence ?? { kind: 'declaration' });
        if (contract !== undefined && (await verifyEvidence(contract, context)).ok)
            steps.add(step.id);
    }
    return steps;
}
const roundOf = (record, recordPath) => ({
    record,
    verdict: record.verdict,
    digest: record.digest,
    recordPath,
    covered: record.taskIds ?? (record.taskId === undefined ? [] : [record.taskId]),
});
/** Settle a review step from the record it just wrote. */
async function settleFromRecord(input, record, recordPath, now) {
    const declared = input.step.evidence ?? { kind: 'declaration' };
    const check = await verifyEvidence(declared, input.context);
    // The step settles only from the record this run just wrote, never from an
    // older PASS the declared evidence happens to satisfy. The published file
    // must still be this run's own verdict: a concurrent review with the same
    // digest can replace it between write and verification.
    let persisted;
    try {
        // The publisher's own bounded, workspace-contained read: a linked or
        // oversized record is never publication proof.
        const read = await readWorkspaceFile(input.context.workspace, recordPath, MAX_REVIEW_RECORD_BYTES);
        persisted = read === undefined ? undefined : JSON.parse(read.text);
    }
    catch {
        persisted = undefined;
    }
    const samePublication = persisted !== undefined &&
        persisted.runId === input.run.id &&
        persisted.verdict === record.verdict &&
        persisted.digest === record.digest;
    const bound = check.ok &&
        check.evidence.path === recordPath &&
        check.evidence.digest === record.digest &&
        samePublication;
    // Only a PASS completes the step. The task-review contract also accepts an
    // ERROR, so a bound ERROR must not be stored as a PASS settlement.
    if (bound && record.verdict === 'PASS') {
        return {
            run: settleStep(input.run, input.step.id, 'done', {
                at: now,
                evidence: check.evidence,
                settlement: { verdict: 'PASS', findings: 0, classes: '' },
            }),
            settled: roundOf(record, recordPath),
        };
    }
    if (!samePublication) {
        // Another run replaced the publication this attempt wrote: settle from the
        // current record through the shared formatter, never from a stale candidate
        // identity. An unreadable replacement leaves the attempt unsettled.
        const recordId = input.prepared.section?.recordId ?? input.task?.id;
        const replacement = await readSettledReviewRound({
            workspace: input.context.workspace,
            definition: input.definition,
            step: input.step,
            change: record.change,
            ...(recordId === undefined ? {} : { recordId }),
            ...(input.prepared.section === undefined
                ? {}
                : { covered: input.prepared.section.covered.map((entry) => entry.id) }),
            ...(input.step.review?.scope === 'task'
                ? {}
                : {
                    digests: [record.digest],
                    ...(input.prepared.scopeDigest === undefined
                        ? {}
                        : { scopeDigests: [input.prepared.scopeDigest] }),
                }),
        }).catch(() => undefined);
        if (replacement !== undefined && replacement.verdict !== 'PASS') {
            return {
                run: await settleStoredReviewRound({ ...input, now, settled: replacement }),
                settled: replacement,
            };
        }
        return {
            run: settleStep(input.run, input.step.id, 'blocked', {
                at: now,
                reason: `the review record at ${recordPath} was replaced by another publication; this attempt stays unsettled`,
            }),
        };
    }
    // An ERROR that otherwise matches the step's record contract is provisional
    // turn-close evidence: only a PASS completes the step, so the close stays
    // allowed with the failure visible, approval and completion stay unavailable.
    // A terminal ERROR has no automatic retry: it names the explicit fresh round.
    // FINDINGS and a stale or foreign record stay blocked.
    const errorContract = samePublication && record.verdict === 'ERROR' ? errorContractOf(declared) : undefined;
    const provisional = errorContract === undefined ? undefined : await verifyEvidence(errorContract, input.context);
    if (provisional?.ok === true) {
        const detail = record.error ?? (check.ok ? '' : check.failure.detail);
        const failureClass = typeof record.failureClass === 'string' ? ` (${record.failureClass})` : '';
        const reason = isTerminalReviewError(record.failureClass)
            ? `the review returned ERROR${failureClass}; the step stays incomplete without approval or completion, the close is allowed with the failure visible, and no automatic retry starts at this digest: ${detail.slice(0, 160)}; ${reviewFreshRoundCommand({
                definition: input.definition,
                run: input.run,
                change: record.change,
                ...(record.section === undefined ? {} : { section: record.section }),
                ...(record.taskId === undefined ? {} : { taskId: record.taskId }),
            })}`
            : `the review returned ERROR${failureClass}; the step stays incomplete without approval or completion, the close is allowed with the failure visible, and the next close retries the review: ${detail.slice(0, 160)}`;
        return {
            run: settleStep(input.run, input.step.id, 'failed', {
                at: now,
                reason,
                evidence: { kind: 'record', path: recordPath, digest: record.digest },
                settlement: {
                    verdict: 'ERROR',
                    findings: record.findings.length,
                    classes: concentratedClassText(concentratedFindingClasses(record.findings)) ?? '',
                },
                // The record's class is the attempt's fact: it keeps the retry budget and
                // the refusal diagnostic consistent across the lifecycle write.
                ...(typeof record.failureClass === 'string' ? { failureClass: record.failureClass } : {}),
            }),
            settled: roundOf(record, recordPath),
        };
    }
    const reason = record.verdict === 'FINDINGS'
        ? `the review returned FINDINGS (${String(record.findings.length)} P0/P1)${concentratedClassSuffix(record.findings)}; fix them and re-run the review`
        : !check.ok
            ? `the review record at ${recordPath} does not satisfy the step: ${check.failure.detail}`
            : `the verified evidence is not the record this review wrote at ${recordPath}; the step stays open`;
    return {
        run: settleStep(input.run, input.step.id, 'blocked', {
            at: now,
            reason,
            evidence: { kind: 'record', path: recordPath, digest: record.digest },
            settlement: {
                verdict: record.verdict === 'PASS' ? 'PASS' : record.verdict,
                findings: record.findings.length,
                classes: concentratedClassText(concentratedFindingClasses(record.findings)) ?? '',
            },
            ...(typeof record.failureClass === 'string' ? { failureClass: record.failureClass } : {}),
        }),
        // A refused PASS candidate is not a verified publication; its verdict must
        // not drive queue completion or the settlement notification.
        ...(record.verdict === 'PASS' ? {} : { settled: roundOf(record, recordPath) }),
    };
}
/**
 * Only an ERROR whose attempt produced output the reviewer contract could not
 * accept is terminal. A start or transport failure (`child-limit`,
 * `provider-not-started`, `timeout`, queue faults) and a discarded-input ERROR
 * carry no verdict, so they never settle a round and the next close retries it.
 */
const TERMINAL_ERROR_CLASS = 'invalid-output';
/** Whether an ERROR record carries the terminal failure class. */
export function isTerminalReviewError(failureClass) {
    return failureClass === TERMINAL_ERROR_CLASS;
}
/**
 * The explicit fresh-round command naming the settled unit, so following it
 * retries that section or task instead of the first unapproved unit a bare
 * change start would pick. The recovered run's section key outranks the
 * record's: a refreshed section diagnostic's record carries only the synthetic
 * section id and covered tasks.
 */
export function reviewFreshRoundCommand(input) {
    const sectionKey = typeof input.run.context.section === 'string' && input.run.context.section !== ''
        ? input.run.context.section
        : input.section !== undefined && input.section !== ''
            ? input.section
            : undefined;
    const selector = input.definition.settings.gate !== 'review'
        ? ''
        : sectionKey !== undefined
            ? `, section: ${JSON.stringify(sectionSelector(sectionKey))}`
            : input.taskId === undefined
                ? ''
                : `, task: ${JSON.stringify(input.taskId)}`;
    return `start a fresh round with workflows(action: "start", definitionId: "${retryReviewDefinitionId(input.definition)}", change: "${input.change}"${selector})`;
}
/** One round the publishing run recorded on its review step, when its run file is readable. */
async function publishingRoundEvidence(workspace, runId, stepId) {
    if (!/^[A-Za-z0-9._-]+$/u.test(runId) || runId.includes('..'))
        return undefined;
    try {
        const raw = JSON.parse(await readFile(join(workspace, '.dsh', 'workflows', 'runs', `${runId}.json`), 'utf8'));
        if (!Array.isArray(raw.steps))
            return undefined;
        const step = raw.steps.find((entry) => typeof entry === 'object' && entry !== null && entry.id === stepId);
        if (step?.evidence?.kind !== 'record')
            return undefined;
        return {
            ...(typeof step.evidence.path === 'string' ? { path: step.evidence.path } : {}),
            ...(typeof step.evidence.digest === 'string' ? { digest: step.evidence.digest } : {}),
        };
    }
    catch {
        return undefined;
    }
}
/**
 * The settled round of one review unit, read from the record at the path the
 * unit publishes to. It is well-formed and belongs to the unit. A whole-scope
 * verdict binds the digest the unit would prepare now (`digests`, or the scoped
 * worktree digest in `scopeDigests` when the record carries one), because only
 * a changed plan or worktree makes it due again. A task or section verdict is
 * historical: it stays settled after later writes, and its coverage must equal
 * the unit's checked-task set exactly. The publishing run must still carry the
 * digest it recorded on its step — the settling run from its own step, another
 * run from its readable run file (a pruned run leaves the record authoritative).
 * Only an `ERROR` whose attempt produced unusable output is terminal; a start,
 * transport, or discarded-input failure carries no verdict and does not settle.
 * `digests` may be lazy so an absent record costs no git work.
 */
export async function readSettledReviewRound(input) {
    const spec = input.step.review;
    if (spec === undefined)
        return undefined;
    let recordPath;
    try {
        recordPath = localReviewRecordPath({
            definition: reviewStoreOf(input.definition, input.step),
            change: input.change,
            scope: spec.scope,
            ...(spec.phase === undefined ? {} : { phase: spec.phase }),
            ...(input.recordId === undefined ? {} : { taskId: input.recordId }),
        });
    }
    catch {
        return undefined;
    }
    const read = await readWorkspaceFile(input.workspace, recordPath, MAX_REVIEW_RECORD_BYTES);
    if (read === undefined)
        return undefined;
    let raw;
    try {
        raw = JSON.parse(read.text);
    }
    catch {
        return undefined;
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
        return undefined;
    if (localRecordError(raw) !== undefined)
        return undefined;
    const record = raw;
    if (record.change !== input.change || record.scope !== spec.scope)
        return undefined;
    if (record.rule !== reviewIdentityOf(input.definition, input.step))
        return undefined;
    // A record at the unit's path for another phase is a different round: it must
    // never suppress this phase's trigger.
    if (record.phase !== reviewPhase(spec.scope, spec.phase))
        return undefined;
    if (spec.scope === 'task' && record.taskId !== input.recordId)
        return undefined;
    if (record.verdict === 'ERROR' && !isTerminalReviewError(record.failureClass))
        return undefined;
    if (spec.scope === 'task') {
        // A task or section verdict is historical: the record at the unit's path is
        // authoritative after later writes, and its coverage must equal the unit's
        // checked-task set exactly. The publishing run must still carry the digest
        // it recorded for the round: the settling run from its own step, another
        // run from its run file when readable.
        if (input.settlingRunId !== undefined) {
            if (record.runId === input.settlingRunId) {
                if (input.roundDigest !== undefined && record.digest !== input.roundDigest)
                    return undefined;
            }
            else if (record.runId !== undefined) {
                const published = await publishingRoundEvidence(input.workspace, record.runId, input.step.id);
                if (published !== undefined &&
                    ((published.path !== undefined && published.path !== recordPath) ||
                        (published.digest !== undefined && published.digest !== record.digest))) {
                    return undefined;
                }
            }
        }
        if (input.covered !== undefined) {
            if (record.taskIds === undefined)
                return undefined;
            const covered = [...record.taskIds].sort().join('\u0000');
            if (covered !== [...input.covered].sort().join('\u0000'))
                return undefined;
        }
    }
    else {
        if (input.digests === undefined)
            return undefined;
        const digests = typeof input.digests === 'function' ? await input.digests() : input.digests;
        const scopeDigests = input.scopeDigests === undefined
            ? []
            : typeof input.scopeDigests === 'function'
                ? await input.scopeDigests()
                : input.scopeDigests;
        const scoped = typeof record.scopeDigest === 'string' && scopeDigests.includes(record.scopeDigest);
        if (!digests.includes(record.digest) && !scoped)
            return undefined;
    }
    return {
        record,
        verdict: record.verdict,
        digest: record.digest,
        recordPath,
        covered: record.taskIds ?? (record.taskId === undefined ? [] : [record.taskId]),
    };
}
/**
 * Settle a review step from a verdict its unit already stored. A matching PASS
 * settles done when the step's contract accepts it; a FINDINGS settles blocked
 * and an ERROR settles failed, both naming the verdict, the digest, the record,
 * and the explicit fresh-round remedy. An already settled step is returned
 * unchanged so a repeated close writes nothing.
 */
export async function settleStoredReviewRound(input) {
    const { run, step, context, settled } = input;
    const existing = run.steps.find((entry) => entry.id === step.id);
    const carries = existing?.evidence?.kind === 'record' &&
        existing.evidence.path === settled.recordPath &&
        existing.evidence.digest === settled.digest;
    const evidence = { kind: 'record', path: settled.recordPath, digest: settled.digest };
    const signatureOf = (verdict, findings) => ({
        verdict,
        findings: findings.length,
        classes: concentratedClassText(concentratedFindingClasses(findings)) ?? '',
    });
    const sameSettlement = (entry, signature) => entry?.settlement?.verdict === signature.verdict &&
        entry.settlement.findings === signature.findings &&
        entry.settlement.classes === signature.classes;
    const signature = signatureOf(settled.verdict, settled.record.findings);
    if (settled.verdict === 'PASS') {
        const declared = step.evidence ?? { kind: 'declaration' };
        const check = await verifyEvidence(passContractOf(declared) ?? declared, context);
        const accepted = check.ok &&
            check.evidence.path === settled.recordPath &&
            check.evidence.digest === settled.digest;
        if (accepted) {
            if (existing?.state === 'done' && carries && sameSettlement(existing, signature))
                return run;
            return settleStep(run, step.id, 'done', {
                at: input.now,
                evidence: check.evidence,
                settlement: signature,
            });
        }
        // A concurrent publisher may have replaced the PASS while it was verified:
        // settle from the unit's current non-PASS verdict instead of persisting a
        // refused PASS identity with zero findings.
        const replacement = await readSettledReviewRound({
            workspace: context.workspace,
            definition: input.definition,
            step,
            change: settled.record.change,
            ...(settled.record.taskId === undefined ? {} : { recordId: settled.record.taskId }),
            ...(settled.record.taskIds === undefined ? {} : { covered: settled.record.taskIds }),
            ...(step.review?.scope === 'task'
                ? {}
                : {
                    digests: [settled.digest],
                    ...(settled.record.scopeDigest === undefined
                        ? {}
                        : { scopeDigests: [settled.record.scopeDigest] }),
                }),
        }).catch(() => undefined);
        if (replacement !== undefined && replacement.verdict !== 'PASS') {
            return settleStoredReviewRound({ ...input, settled: replacement });
        }
        if (existing?.state === 'blocked' && carries && sameSettlement(existing, signature))
            return run;
        const detail = check.ok ? 'the verified evidence is not this record' : check.failure.detail;
        // No verifiable replacement is readable: leave the candidate unsettled
        // rather than claiming a PASS the step contract refused.
        return settleStep(run, step.id, 'blocked', {
            at: input.now,
            reason: `the stored PASS at ${settled.recordPath} does not satisfy the step: ${detail.slice(0, 160)}`,
            evidence,
        });
    }
    // The remedy names the settled unit, so following it retries this section or
    // task instead of the first unapproved unit a bare change start would pick.
    const remedy = `fix the findings so the reviewed digest moves, or ${reviewFreshRoundCommand({
        definition: input.definition,
        run: input.run,
        change: settled.record.change,
        ...(settled.record.section === undefined ? {} : { section: settled.record.section }),
        ...(settled.record.taskId === undefined ? {} : { taskId: settled.record.taskId }),
    })}`;
    if (settled.verdict === 'FINDINGS') {
        const classSummary = concentratedClassSuffix(settled.record.findings);
        // An unchanged record keeps its state, reason, and timestamp even when a
        // different formatter produced the first text: compare the structured
        // verdict/finding-count/class identity, never the rendered sentence.
        if (existing?.state === 'blocked' && carries && sameSettlement(existing, signature)) {
            return run;
        }
        return settleStep(run, step.id, 'blocked', {
            at: input.now,
            reason: `the review settled on FINDINGS (${String(settled.record.findings.length)} P0/P1) at digest ${settled.digest} (record ${settled.recordPath})${classSummary}; ${remedy}`,
            evidence,
            settlement: signature,
        });
    }
    const failureClass = settled.record.failureClass;
    const detail = settled.record.error === undefined ? '' : `: ${settled.record.error.slice(0, 160)}`;
    const classSummary = concentratedClassSuffix(settled.record.findings);
    if ((existing?.state === 'failed' || existing?.state === 'blocked') &&
        carries &&
        sameSettlement(existing, signature)) {
        return run;
    }
    return settleStep(run, step.id, 'failed', {
        at: input.now,
        reason: `the review settled on ERROR${failureClass === undefined ? '' : ` (${failureClass})`} at digest ${settled.digest} (record ${settled.recordPath})${detail}${classSummary}; ${remedy}`,
        evidence,
        settlement: signature,
        ...(failureClass === undefined ? {} : { failureClass }),
    });
}
/**
 * The duplicate admission settlement: a review attempt the scheduler rejected
 * because a live run already covers the unit is terminal. It settles cancelled
 * naming that run and writes no review record, so it can never linger blocked
 * with an open step and no executor.
 */
export function settleDuplicateReviewAttempt(run, stepId, coveringRunId, at) {
    const reason = `the live review run "${coveringRunId}" already covers this unit; that run carries the review`;
    return setRunStatus(settleStep(run, stepId, 'cancelled', { at, reason }), 'cancelled', at, reason);
}
async function writeErrorRecord(input, record, error, failureClass, now) {
    const superseded = await supersededOutcome(input, now);
    if (superseded !== undefined)
        return superseded;
    const failed = {
        ...record,
        settledAt: new Date(now).toISOString(),
        verdict: 'ERROR',
        findings: [],
        failureClass,
        error: sanitizeReviewText(error),
    };
    const writeLocal = input.writeLocal ?? writeLocalReviewRecord;
    // The stop can land while the target path is resolved: never publish then.
    const written = await writeLocal(input.context.workspace, failed, input.cancelled);
    const reason = `${error}${written.ok ? `; an ERROR record was written at ${written.path}` : `; the ERROR record could not be written: ${written.error}`}`;
    if (!written.ok) {
        const settled = settleStep(input.run, input.step.id, 'failed', {
            at: now,
            reason,
            failureClass,
        });
        return { run: settled, record: failed, error };
    }
    // An accepted ERROR is usable evidence for an intermediate close: settle the
    // step from the record and let the gate refuse a PASS-dependent close. The
    // run names the failure and the next action; it never approves.
    const settled = await settleFromRecord(input, failed, written.path, now);
    const run = consumeReviewRequest(settled.run);
    return { run, record: failed, recordPath: written.path, error };
}
function failureOutcome(record, error, failureClass, transient, retryAfterMs) {
    return {
        ...(record === undefined ? {} : { record }),
        result: {
            kind: 'failure',
            error,
            failureClass,
            transient,
            ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
        },
    };
}
function priorFindingsOf(value) {
    if (!isRecord(value) || value.verdict !== 'FINDINGS')
        return undefined;
    if (typeof value.digest !== 'string')
        return undefined;
    if (!Array.isArray(value.findings) || value.findings.length === 0)
        return undefined;
    const findings = [];
    for (const raw of value.findings) {
        if (!isRecord(raw))
            return undefined;
        if (raw.severity !== 'P0' && raw.severity !== 'P1')
            return undefined;
        if (typeof raw.title !== 'string' ||
            typeof raw.evidence !== 'string' ||
            typeof raw.fix !== 'string') {
            return undefined;
        }
        findings.push({
            severity: raw.severity,
            class: normalizeFindingClass(raw.class),
            title: raw.title,
            evidence: raw.evidence,
            fix: raw.fix,
        });
    }
    return {
        digest: value.digest,
        findings,
        ...(typeof value.reviewedTree === 'string' ? { reviewedTree: value.reviewedTree } : {}),
        ...(Array.isArray(value.taskIds)
            ? {
                taskIds: value.taskIds.filter((entry) => typeof entry === 'string' && TASK_ID_PATTERN.test(entry)),
            }
            : {}),
    };
}
/** The unit's own latest record, when it is a FINDINGS record this change can focus. */
async function priorFindingsFor(input) {
    const spec = input.step.review;
    if (spec === undefined)
        return undefined;
    try {
        // The prior inventory enters the provider prompt: a linked or out-of-unit
        // record must never supply it, so read through the workspace-contained
        // reader and prove the full unit identity first.
        const read = await readWorkspaceFile(input.context.workspace, reviewRecordPathOf(input), MAX_REVIEW_RECORD_BYTES);
        if (read === undefined)
            return undefined;
        const value = JSON.parse(read.text);
        if (!isRecord(value) || localRecordError(value) !== undefined)
            return undefined;
        if (value.rule !== reviewIdentityOf(input.definition, input.step))
            return undefined;
        if (value.change !== input.change)
            return undefined;
        if (value.scope !== spec.scope)
            return undefined;
        if (value.phase !== reviewPhase(spec.scope, spec.phase))
            return undefined;
        const taskId = input.prepared.section?.recordId ?? input.task?.id;
        if (spec.scope === 'task' && value.taskId !== taskId)
            return undefined;
        return priorFindingsOf(value);
    }
    catch {
        return undefined;
    }
}
/** Bound the changed-path list and the patch; the prior inventory is never bounded. */
function boundedChanges(fromTree, toTree, statuses, patch, reviewCwd) {
    const entries = statuses
        .split('\n')
        .map((line) => line.trimEnd())
        .filter((line) => line !== '');
    const lines = patch.split('\n');
    let used = 0;
    let bytes = 0;
    for (const line of lines) {
        const size = Buffer.byteLength(line, 'utf8') + 1;
        if (used >= MAX_DIFF_LINES || bytes + size > MAX_DIFF_BYTES)
            break;
        used += 1;
        bytes += size;
    }
    return {
        fromTree,
        toTree,
        paths: entries.slice(0, MAX_CHANGED_PATHS),
        pathsTruncated: entries.length > MAX_CHANGED_PATHS,
        patch: lines.slice(0, used).join('\n').trimEnd(),
        patchTruncated: used < lines.length,
        ...(reviewCwd === undefined ? {} : { reviewCwd }),
    };
}
/** The diff from the prior reviewed tree; any unusable input is a named fallback. */
async function changesSince(input, priorTree) {
    const currentTree = input.prepared.tree;
    if (priorTree === undefined) {
        return { cause: 'the prior review record carries no reviewed tree' };
    }
    if (currentTree === undefined) {
        return { cause: 'the current review has no frozen tree to compare with the prior tree' };
    }
    if (!GIT_TREE.test(priorTree)) {
        return { cause: `the prior reviewed tree "${priorTree}" is not a git tree id` };
    }
    if (!GIT_TREE.test(currentTree)) {
        return {
            cause: 'the current reviewed tree is not a git tree id (the review ran on the live worktree)',
        };
    }
    const runGit = input.runGit ?? defaultGit;
    try {
        const root = await repositoryRoot(input.context.workspace, runGit);
        try {
            await runGit(['cat-file', '-e', `${priorTree}^{tree}`], root);
        }
        catch {
            return {
                cause: `the prior reviewed tree ${priorTree} is no longer in the repository object database`,
            };
        }
        const statuses = await runGit(['diff', '--name-status', priorTree, currentTree], root);
        const patch = await runGit(['diff', '--no-color', '--no-ext-diff', '--unified=3', priorTree, currentTree], root);
        return {
            changes: boundedChanges(priorTree, currentTree, statuses.toString('utf8'), patch.toString('utf8'), input.prepared.reviewCwd),
        };
    }
    catch (error) {
        return {
            cause: `the diff from the prior reviewed tree could not be read (${error instanceof Error ? error.message : String(error)})`,
        };
    }
}
/** The focused prompt inputs when the unit's own latest record is a moved FINDINGS. */
async function focusedAttempt(input, record) {
    // Whole-spec reviews have no stored tree to diff, so they stay full reviews.
    if (input.step.review?.scope !== 'task')
        return undefined;
    const prior = await priorFindingsFor(input);
    if (prior === undefined || prior.digest === record.digest)
        return undefined;
    // A section whose covered set changed is a different review scope: a newly
    // checked task may have existed before the prior tree, so its defects stay
    // outside the focused diff and would be approved unread.
    const section = input.prepared.section;
    if (section !== undefined) {
        const covered = section.covered.map((task) => task.id);
        const priorCovered = prior.taskIds;
        if (priorCovered === undefined ||
            priorCovered.length !== covered.length ||
            !covered.every((id) => priorCovered.includes(id))) {
            return undefined;
        }
    }
    const previous = prior.findings.map((finding, index) => ({
        id: `f${String(index + 1)}`,
        finding,
    }));
    const built = await changesSince(input, prior.reviewedTree);
    return {
        ids: previous.map((entry) => entry.id),
        context: {
            previous,
            ...(built.changes === undefined ? {} : { changes: built.changes }),
            ...(built.cause === undefined ? {} : { diffUnavailable: built.cause }),
        },
    };
}
/** Validate the step, prepare the focused context, and render the prompt. */
async function prepareAttempt(input, now) {
    const spec = input.step.review;
    if (spec === undefined) {
        return {
            kind: 'failed',
            outcome: failureOutcome(undefined, `step "${input.step.id}" declares no review`, 'config', false),
        };
    }
    if (spec.scope === 'task' && input.task === undefined && input.prepared.section === undefined) {
        return {
            kind: 'failed',
            outcome: failureOutcome(undefined, 'a task review needs the run context task id or a section coverage', 'config', false),
        };
    }
    const rule = reviewIdentityOf(input.definition, input.step);
    const declared = input.step.evidence;
    if (declared === undefined || declared.kind !== 'record' || declared.rule !== rule) {
        const reason = `the review step must declare a "record" evidence contract for rule "${rule}"; a review never settles from unrelated evidence`;
        return { kind: 'failed', outcome: failureOutcome(undefined, reason, 'config', false) };
    }
    const record = baseRecord(input, now);
    const focused = await focusedAttempt(input, record);
    if (focused !== undefined) {
        // The complete inventory is never truncated; if it cannot fit whole, the
        // attempt fails loud instead of dropping findings the reviewer must confirm.
        const inventory = Buffer.byteLength(previousFindingsBlock(focused.context.previous), 'utf8');
        if (inventory > MAX_PREVIOUS_FINDINGS_BYTES) {
            return {
                kind: 'failed',
                outcome: failureOutcome(record, `the complete prior-finding inventory is ${String(inventory)} bytes, over the ${String(MAX_PREVIOUS_FINDINGS_BYTES)}-byte focused review limit; the review did not start because dropping prior findings would break the confirmation contract`, 'config', false),
            };
        }
    }
    const promptInput = {
        instruction: spec.instruction,
        rule: record.rule,
        change: input.change,
        scope: spec.scope,
        ...(spec.phase === undefined ? {} : { phase: spec.phase }),
        ...(input.task === undefined ? {} : { task: input.task }),
        ...(input.prepared.section === undefined ? {} : { section: input.prepared.section }),
        digest: record.digest,
        snapshot: input.prepared.reviewCwd !== undefined,
        ...(input.step.prompt === undefined ? {} : { extra: input.step.prompt }),
        ...(focused === undefined ? {} : { focused: focused.context }),
    };
    try {
        const prompt = (input.renderPrompt ?? renderReviewPrompt)(promptInput);
        const preview = renderReviewPreview(promptInput, input.attempts ?? 1, input.context.workspace);
        return {
            kind: 'ready',
            record,
            prompt,
            preview,
            ...(focused === undefined ? {} : { priorIds: focused.ids }),
        };
    }
    catch (error) {
        return {
            kind: 'failed',
            outcome: failureOutcome(record, `the bundled review instruction "${spec.instruction}" could not be rendered: ${error instanceof Error ? error.message : String(error)}`, 'config', false),
        };
    }
}
function resultFailure(error, fallback) {
    const message = error instanceof Error ? error.message : String(error);
    const failure = classifyFailure(error, 'run');
    return {
        kind: 'failure',
        error: message,
        failureClass: failure.failureClass === 'unknown' ? fallback : failure.failureClass,
        transient: failure.transient,
        ...(failure.retryAfterMs === undefined ? {} : { retryAfterMs: failure.retryAfterMs }),
    };
}
async function executeAttempt(input, record, prompt, priorIds, controller, stopped) {
    let child;
    // A frozen snapshot runs in its checkout; a live fallback runs where the
    // session works, not implicitly in the parent's directory.
    const attemptCwd = input.prepared.reviewCwd ?? input.prepared.liveCwd;
    // The runner may re-resolve the display for this attempt (a queued start uses
    // the runtime it will start on); the identity is always supplied so a caller
    // delivery can forward it.
    const delivery = input.delivery ?? 'parent';
    // The forwarded notice names the rule, change, and reviewed unit; the runner
    // delivers it only for a caller-delivered external activation.
    const noticeUnit = reviewNoticeUnit({
        ...(input.prepared.section === undefined ? {} : { section: input.prepared.section }),
        ...(input.task === undefined ? {} : { task: input.task }),
        phase: record.phase,
    });
    // The stable unit key names the durable review role child. It is computed
    // from the same inputs the snapshot path and the prompt already bind, so a
    // later round of this unit continues the same child and no other unit does.
    const role = input.step.review === undefined
        ? undefined
        : {
            workspace: input.context.workspace,
            unit: reviewUnitKey({
                change: input.change,
                scope: input.step.review.scope,
                ...(input.step.review.phase === undefined ? {} : { phase: input.step.review.phase }),
                ...(input.task === undefined ? {} : { task: { id: input.task.id } }),
                ...(input.prepared.section === undefined ? {} : { section: input.prepared.section }),
            }),
        };
    try {
        child = await Promise.race([
            input.runner.run({
                provider: input.reviewer.provider,
                prompt,
                reviewer: input.reviewer.id,
                label: `delegation:${record.rule}`,
                delivery,
                notice: { rule: record.rule, change: record.change, unit: noticeUnit },
                ...(attemptCwd === undefined ? {} : { cwd: attemptCwd }),
                ...(input.reviewer.model === undefined ? {} : { model: input.reviewer.model }),
                ...(input.reviewer.reasoningEffort === undefined
                    ? {}
                    : { reasoningEffort: input.reviewer.reasoningEffort }),
                ...(input.reviewer.agentOptions === undefined
                    ? {}
                    : { agentOptions: input.reviewer.agentOptions }),
                ...(role === undefined ? {} : { role }),
            }, controller.signal),
            stopped,
        ]);
    }
    catch (error) {
        // A timeout, a permission denial, and a capacity rejection classify
        // differently; the scheduler retries only the transient classes.
        return { record, result: resultFailure(error, 'provider-not-started') };
    }
    const thread = child.threadId !== undefined && child.threadReuse !== undefined
        ? { id: child.threadId, reuse: child.threadReuse }
        : undefined;
    const withThread = (outcome) => thread === undefined ? outcome : { ...outcome, thread };
    if (!child.completed) {
        // The provider reported a terminal stop: classify its diagnostic rather
        // than assuming every non-completion is a transient start failure.
        const diagnostic = child.error === undefined ? '' : `: ${child.error.slice(0, 200)}`;
        const providerMessage = child.error === undefined
            ? 'the reviewer stopped without completing'
            : `the reviewer stopped without completing: ${child.error}`;
        const failure = new ProviderResultError(`review target "${input.reviewer.id}" (provider "${input.reviewer.provider}") did not complete${diagnostic}; check the provider, then re-run the review`, providerMessage);
        return withThread({ record, result: resultFailure(failure, 'unknown') });
    }
    if (child.text === undefined || child.text.trim() === '') {
        return withThread({
            record,
            result: {
                kind: 'failure',
                error: 'the reviewer returned no text verdict; re-run the review',
                failureClass: 'invalid-output',
                transient: false,
            },
        });
    }
    const parsed = parseReviewVerdict(child.text, record.digest, priorIds);
    if (!parsed.ok) {
        return withThread({
            record,
            result: {
                kind: 'failure',
                error: `${parsed.error}; re-run the review on the current digest`,
                failureClass: 'invalid-output',
                transient: false,
            },
        });
    }
    // A frozen snapshot is authoritative: a write during the run belongs to the
    // next round and makes the record stale, never discards this verdict. The
    // mutation guard applies only to the live-worktree fallback.
    if (input.prepared.liveGuard !== undefined && input.prepared.reviewCwd === undefined) {
        const changed = await input.prepared
            .liveGuard()
            .catch((error) => error instanceof Error
            ? `the reviewed inputs could not be re-checked: ${error.message}`
            : 'the reviewed inputs could not be re-checked');
        if (changed !== undefined) {
            const failure = new InputMutationError(`reviewed inputs changed during the run (${changed}); finish the writes and re-run the review`);
            return withThread({ record, result: resultFailure(failure, 'reviewed-inputs-changed') });
        }
    }
    return withThread({
        record,
        result: {
            kind: 'verdict',
            verdict: parsed.verdict,
            findings: parsed.findings,
            ...(parsed.previous === undefined ? {} : { previous: parsed.previous }),
        },
    });
}
/**
 * The reviewed-unit label one forwarded notice names. A section unit uses its
 * stable key, never its heading: a long heading must not consume the notice's
 * bounded summary and hide the settlement outcome.
 */
export function reviewNoticeUnit(input) {
    if (input.section !== undefined)
        return `section ${input.section.key}`;
    if (input.task !== undefined)
        return `task ${input.task.number ?? input.task.id}`;
    return `phase ${input.phase}`;
}
/**
 * Prepare one review attempt and return only after the target actually started.
 * The result continues in the background; the queue's start hook awaits
 * `started`, so an activation failure is classified and retried before the
 * acceptance deadline is cleared. No record is written here.
 */
export async function beginReviewAttempt(input) {
    const now = input.now ?? Date.now();
    const prepared = await prepareAttempt(input, now);
    if (prepared.kind === 'failed') {
        return { started: Promise.resolve(), result: Promise.resolve(prepared.outcome), now };
    }
    // The asynchronous preparation (prior record, focused diff) can outlive the
    // scheduler's disposal or a fence: a disposed run must not start a reviewer on
    // a checkout that was already released.
    if (input.cancelled?.() === true) {
        return {
            started: Promise.resolve(),
            result: Promise.resolve(failureOutcome(prepared.record, 'the run was fenced or the review scheduler disposed while the review prepared; no reviewer started', 'config', false)),
            now,
        };
    }
    const controller = new AbortController();
    const forwardAbort = () => controller.abort();
    input.signal?.addEventListener('abort', forwardAbort, { once: true });
    let timer;
    const stopped = new Promise((_resolve, reject) => {
        controller.signal.addEventListener('abort', () => reject(new Error('the review timed out after the configured review timeout')), { once: true });
        timer = setTimeout(() => {
            controller.abort();
            reject(new Error('the review timed out after the configured review timeout'));
        }, input.timeoutMs);
    });
    const result = executeAttempt(input, prepared.record, prepared.prompt, prepared.priorIds, controller, stopped)
        .finally(() => {
        if (timer !== undefined)
            clearTimeout(timer);
        input.signal?.removeEventListener('abort', forwardAbort);
    })
        .catch((error) => ({
        record: prepared.record,
        result: resultFailure(error, 'unknown'),
    }));
    const runner = input.runner;
    const started = typeof runner.awaitStart === 'function' ? runner.awaitStart() : Promise.resolve();
    // The scheduler awaits this to classify a start failure; direct callers only
    // await the result, so an unobserved rejection must not be unhandled.
    started.catch(() => undefined);
    return { started, result, now, promptPreview: prepared.preview };
}
/**
 * Whether a covered task's current portable PASS already satisfies the
 * publication checks; a matching record stays byte-identical.
 */
async function approvalSatisfies(workspace, record, taskId, requireDigest = false) {
    try {
        const raw = JSON.parse(await readFile(join(workspace, portableApprovalPath(record.change, taskId)), 'utf8'));
        if (!isRecord(raw))
            return false;
        const target = raw.target;
        if (!isRecord(target))
            return false;
        // The portable schema: a matching approval stays byte-identical, but a
        // malformed one is replaced rather than preserved into the archive audit.
        const portableKeys = new Set([
            'rule',
            'change',
            'scope',
            'taskId',
            'digest',
            'worktreeDigest',
            'verdict',
            'findings',
            'target',
            'time',
        ]);
        const targetKeys = new Set(['provider', 'model', 'reasoningEffort']);
        if (Object.keys(raw).some((key) => !portableKeys.has(key)) ||
            Object.keys(target).some((key) => !targetKeys.has(key)) ||
            typeof raw.rule !== 'string' ||
            typeof raw.change !== 'string' ||
            typeof raw.taskId !== 'string' ||
            typeof raw.digest !== 'string' ||
            !/^[0-9a-f]{64}$/u.test(raw.digest) ||
            raw.scope !== 'task' ||
            typeof raw.time !== 'string' ||
            raw.time.trim() === '' ||
            typeof target.provider !== 'string' ||
            target.provider === '' ||
            (raw.worktreeDigest !== undefined &&
                (typeof raw.worktreeDigest !== 'string' || !/^[0-9a-f]{64}$/u.test(raw.worktreeDigest)))) {
            return false;
        }
        return (raw.rule === record.rule &&
            raw.change === record.change &&
            raw.taskId === taskId &&
            (!requireDigest ||
                (raw.digest === record.digest &&
                    (raw.worktreeDigest ?? '') === (record.worktreeDigest ?? ''))) &&
            raw.verdict === 'PASS' &&
            Array.isArray(raw.findings) &&
            raw.findings.length === 0 &&
            target.provider === record.target.provider &&
            target.model === record.target.model &&
            target.reasoningEffort === record.target.reasoningEffort);
    }
    catch {
        return false;
    }
}
/**
 * A published verdict consumes the run's explicit-start bypass: the request
 * asked for this round, and a later replacement of the shared record must not
 * re-arm it after the intake reopens the step. The flag that keeps the covered
 * approval validation active stays set, so a missing approval keeps blocking.
 */
export function consumeReviewRequest(run) {
    if (run.context.explicitReview !== true || run.context.explicitReviewConsumed === true)
        return run;
    return { ...run, context: { ...run.context, explicitReviewConsumed: true } };
}
/**
 * Publish one settled attempt: write the ERROR record or the verdict record
 * (and the committed approval first for a task PASS), then settle the step from
 * its own evidence. Only the scheduler's settled attempt reaches this.
 */
export async function publishReviewOutcome(input, outcome, now = input.now ?? Date.now()) {
    // A successor published while this attempt ran: publish neither the portable
    // approval nor the local record.
    const superseded = await supersededOutcome(input, now);
    if (superseded !== undefined)
        return superseded;
    // The approvals this publication writes, so a later fence removes only them.
    let approvalPaths;
    let approvalTime;
    let approvalRestores;
    const stagedBackups = [];
    if (input.cancelled?.() === true) {
        return {
            run: settleStep(input.run, input.step.id, 'failed', {
                at: now,
                reason: 'the run settled completed-soft while this review published; the late verdict is discarded',
            }),
            discarded: true,
        };
    }
    const record = outcome.record;
    const result = outcome.result;
    if (record === undefined) {
        const error = result.kind === 'failure' ? result.error : 'the review produced no record';
        return {
            run: settleStep(input.run, input.step.id, 'failed', { at: now, reason: error }),
            error,
        };
    }
    // Trusted attempt evidence belongs to the local record in every publication
    // path; a failed portable approval must not drop it.
    const recordWithThread = outcome.thread === undefined
        ? record
        : { ...record, threadId: outcome.thread.id, threadReuse: outcome.thread.reuse };
    if (result.kind === 'failure') {
        return writeErrorRecord(input, recordWithThread, result.error, result.failureClass, now);
    }
    const published = {
        ...recordWithThread,
        // Retention ranks by the publication time; the attempt start stays in
        // `time` for the session timeline.
        settledAt: new Date(now).toISOString(),
        verdict: result.verdict,
        findings: result.findings,
        ...(result.previous === undefined ? {} : { previous: result.previous }),
    };
    // The verdict is checked against its own record bound before anything is
    // committed: a verdict too large to publish is unusable output, not a bare
    // write failure, so it persists a bounded terminal ERROR with its class.
    const serializedBytes = Buffer.byteLength(jsonText(published), 'utf8');
    if (serializedBytes > MAX_REVIEW_RECORD_BYTES) {
        return await writeErrorRecord(input, recordWithThread, `the review verdict is ${String(serializedBytes)} bytes, over the ${String(MAX_REVIEW_RECORD_BYTES)}-byte record bound; return fewer or shorter findings`, 'invalid-output', now);
    }
    if (published.scope === 'task' && published.verdict === 'PASS') {
        // The committed approval is written first; a failed publish publishes no PASS.
        const writePortable = input.writePortable ??
            ((workspace, record) => writePortableApproval(workspace, record, input.cancelled));
        // A section PASS approves every covered checked task: one per-task commit
        // each, then the single section verdict record below.
        const approved = published.section === undefined ? [published.taskId] : (published.taskIds ?? []);
        const writtenApprovals = [];
        const restores = [];
        if (approved.length === 0 || approved.some((taskId) => taskId === undefined)) {
            return await writeErrorRecord(input, recordWithThread, 'a PASS review has no covered task to approve', 'unknown', now);
        }
        for (const taskId of approved) {
            // A section keeps its matching approval; an individual task must prove the
            // same review and worktree digests, or a changed re-review would keep it.
            if (await approvalSatisfies(input.context.workspace, published, taskId, published.section === undefined)) {
                continue;
            }
            const relative = portableApprovalPath(published.change, taskId);
            // Remember a replaced approval's bytes so a failed publication restores
            // the previous evidence instead of deleting it. Only ENOENT means absent:
            // an unreadable existing approval must never be replaced.
            let previous;
            try {
                previous = await readFile(join(input.context.workspace, relative), 'utf8');
            }
            catch (error) {
                if (error.code !== 'ENOENT') {
                    const failure = await writeErrorRecord(input, recordWithThread, `the previous approval at ${relative} could not be read: ${String(error)}`, 'unknown', now);
                    return {
                        ...failure,
                        ...(writtenApprovals.length === 0
                            ? {}
                            : { approvalPaths: writtenApprovals, approvalTime: published.time }),
                        ...(restores.length === 0 ? {} : { approvalRestores: restores }),
                    };
                }
                previous = undefined;
            }
            // Keep a same-directory copy of a replaced approval: rollback restores it
            // by rename, which needs no free space on a full device. The name carries
            // this publication's time (sanitized for Windows) so attempts never collide.
            if (previous !== undefined) {
                const stamp = published.time.replace(/[^0-9A-Za-z]/g, '');
                const staged = `${relative}.${stamp}.orig`;
                try {
                    await link(join(input.context.workspace, relative), join(input.context.workspace, staged));
                    stagedBackups.push(staged);
                }
                catch {
                    // Degrade to the saved bytes below when the filesystem cannot link.
                }
            }
            const approval = await writePortable(input.context.workspace, { ...published, taskId });
            if (!approval.ok) {
                // A cancellation can land after the rename replaced the file: keep the
                // saved original and its path so rollback restores the prior evidence.
                if (previous !== undefined) {
                    writtenApprovals.push(relative);
                    restores.push({ path: relative, content: previous });
                }
                const failure = await writeErrorRecord(input, recordWithThread, `the committed approval at ${portableApprovalPath(published.change, taskId)} could not be written: ${approval.error}`, 'unknown', now);
                // Keep the approvals already written so a later fence can roll them back.
                return {
                    ...failure,
                    ...(writtenApprovals.length === 0
                        ? {}
                        : { approvalPaths: writtenApprovals, approvalTime: published.time }),
                    ...(restores.length === 0 ? {} : { approvalRestores: restores }),
                };
            }
            writtenApprovals.push(relative);
            if (previous !== undefined)
                restores.push({ path: relative, content: previous });
        }
        if (writtenApprovals.length > 0) {
            // The result names what this publication wrote: a later fence removes only
            // these approvals, never another run's same-digest file.
            approvalPaths = writtenApprovals;
            approvalTime = published.time;
        }
        if (restores.length > 0)
            approvalRestores = restores;
    }
    const writeLocal = input.writeLocal ??
        ((workspace, record) => writeLocalReviewRecord(workspace, record, input.cancelled));
    const local = await writeLocal(input.context.workspace, published);
    if (!local.ok) {
        return {
            run: settleStep(input.run, input.step.id, 'failed', {
                at: now,
                reason: `the review record could not be written: ${local.error}`,
            }),
            error: local.error,
            // A discarded publication still names what it wrote, so cleanup can roll
            // back the portable approval it left behind.
            ...(approvalPaths === undefined
                ? {}
                : { approvalPaths, ...(approvalTime === undefined ? {} : { approvalTime }) }),
            ...(approvalRestores === undefined ? {} : { approvalRestores }),
        };
    }
    const settled = await settleFromRecord(input, published, local.path, now);
    const run = consumeReviewRequest(settled.run);
    // The verified publication the step settled from — candidate or replacement.
    // An unsettled attempt returns none, so completion and notifications never
    // read the original candidate.
    return {
        run,
        ...(settled.settled === undefined
            ? {}
            : { record: settled.settled.record, recordPath: settled.settled.recordPath }),
        ...(approvalPaths === undefined ? {} : { approvalPaths }),
        ...(approvalTime === undefined ? {} : { approvalTime }),
        ...(approvalRestores === undefined ? {} : { approvalRestores }),
    };
}
/**
 * Run one review step synchronously: execute the attempt and publish it. The
 * queue wraps `beginReviewAttempt` and `publishReviewOutcome` instead, so a
 * retried attempt publishes nothing.
 */
export async function runReviewStep(input) {
    const attempt = await beginReviewAttempt(input);
    return publishReviewOutcome(input, await attempt.result, input.now ?? Date.now());
}
