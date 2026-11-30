import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { CHANGE_NAME } from './command-parse.js';
import { currentSpecDigest, readWorkspaceFile } from './evidence.js';
import { isInside } from './fs-change.js';
import { checkedTaskLines, portableTaskReview, reviewerBinding, } from './parity.js';
import { localRecordError } from './projection.js';
import { concentratedFindingClasses, sanitizeReviewText } from './review.js';
import { taskOf } from './tasks.js';
/** Most missing checked tasks one summary names; the card's tooltip stays bounded. */
const MAX_MISSING = 20;
/** Longest raw checked line a task summary repeats. */
const MAX_UNPARSED = 40;
/** Longest unit label kept; the card's one review line stays one line. */
const MAX_LABEL = 80;
/** Most finding classes the retained settled entry names. */
const MAX_CLASSES = 3;
/** The documented bound on retained settlements in the review feed. */
export const MAX_RETAINED_REVIEWS = 200;
/** Bounds on the durable record scan behind the retained feed. */
const MAX_RECORD_FILES = 1_000;
const MAX_RECORD_DEPTH = 6;
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function nonEmpty(value) {
    return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}
/**
 * The local whole-spec record when it is a readable whole-scope spec record.
 * The record's digest is the artifact digest a current PASS must still match.
 */
async function readSpecState(workspace, change, currentDigest) {
    // The gate's own reader: a linked or oversized record is not evidence.
    const record = await readWorkspaceFile(workspace, `.dsh/workflows/records/spec-review/${change}/spec.json`);
    if (record === undefined) {
        // A fresh clone has no local record; absence is not a failed review.
        return null;
    }
    let raw;
    try {
        raw = JSON.parse(record.text);
    }
    catch {
        return null;
    }
    if (!isRecord(raw) || localRecordError(raw) !== undefined)
        return null;
    if (raw.rule !== 'spec-review' || raw.change !== change || raw.phase !== 'spec')
        return null;
    if (raw.scope !== 'whole')
        return null;
    const target = isRecord(raw.target) ? raw.target : {};
    const model = nonEmpty(target.model);
    return {
        verdict: raw.verdict,
        current: currentDigest !== undefined && raw.digest === currentDigest,
        at: String(raw.time),
        findings: Array.isArray(raw.findings) ? raw.findings.length : 0,
        reviewer: nonEmpty(raw.reviewer) ?? nonEmpty(target.provider) ?? 'reviewer',
        ...(model === undefined ? {} : { model }),
    };
}
/** Checked-task coverage by the archive gate's portable approval match. */
function taskCoverage(workspace, change, markdown, binding) {
    const rule = binding?.taskRule ?? 'task-review';
    const tasks = checkedTaskLines(markdown);
    const missing = [];
    let checked = 0;
    let passed = 0;
    let at;
    for (const task of tasks) {
        checked += 1;
        const match = binding?.invalid === undefined
            ? portableTaskReview(workspace, change, task, rule, binding)
            : { mismatch: [binding.invalid] };
        if (match.mismatch.length === 0) {
            passed += 1;
            if (match.time !== undefined &&
                (at === undefined || Date.parse(match.time) > Date.parse(at))) {
                at = match.time;
            }
        }
        else if (missing.length < MAX_MISSING) {
            missing.push(task.number);
        }
    }
    // A checked line the task parser cannot read is an unapproved checked task,
    // exactly as the completion coverage treats it: it counts and is named raw.
    for (const line of markdown.split('\n')) {
        if (!/^\s*[-*+]\s*\[[xX]\]/u.test(line))
            continue;
        if (/^\s*-\s*\[[xX]\]\s+\d+(?:\.\d+)*\s+\S/u.test(line))
            continue;
        checked += 1;
        if (missing.length < MAX_MISSING)
            missing.push(line.trim().slice(0, MAX_UNPARSED));
    }
    return { checked, passed, missing, ...(at === undefined ? {} : { at }) };
}
/** One change's static review state; an unknown or unreadable change is undefined. */
export async function reviewSummary(workspace, change, 
/** Test seam for the artifact digest read; production uses `currentSpecDigest`. */
digestOf = currentSpecDigest) {
    if (!CHANGE_NAME.test(change))
        return undefined;
    // A change directory that resolves outside the workspace is never a row: a
    // junction there would otherwise expose another tree's tasks to the card.
    const root = await realpath(workspace).catch(() => undefined);
    const changeDirectory = await realpath(join(workspace, 'openspec', 'changes', change)).catch(() => undefined);
    if (root === undefined || changeDirectory === undefined || !isInside(root, changeDirectory)) {
        return undefined;
    }
    const info = await stat(changeDirectory).catch(() => undefined);
    // A missing change directory is an unknown row, not an unreviewed one.
    if (info?.isDirectory() !== true)
        return undefined;
    const binding = reviewerBinding(workspace);
    // A failed digest read does not hide the change: it only makes `current` false.
    const currentDigest = await digestOf(workspace, change).catch(() => undefined);
    const spec = await readSpecState(workspace, change, currentDigest);
    let tasks = null;
    try {
        const markdown = await readFile(join(workspace, 'openspec', 'changes', change, 'tasks.md'), 'utf8');
        tasks = taskCoverage(workspace, change, markdown, binding);
    }
    catch {
        // An unreadable tasks file omits the task unit instead of claiming coverage.
        tasks = null;
    }
    return { spec, tasks };
}
/** Per-change summaries; an unknown or unreadable row is omitted, never thrown. */
export async function summaries(workspace, changes) {
    const result = {};
    for (const change of changes) {
        try {
            const summary = await reviewSummary(workspace, change);
            if (summary !== undefined)
                result[change] = summary;
        }
        catch {
            // One unreadable change never fails the list request.
        }
    }
    return result;
}
/** The unit one review step produces; a custom whole-scope phase reads as spec. */
function unitOf(step) {
    if (step.review?.scope === 'task')
        return 'tasks';
    return step.review?.phase === 'integration' ? 'integration' : 'spec';
}
/**
 * The bounded label the live route may return. User text never carries a machine
 * path off the host: the requesting workspace is the path the route knows, and a
 * drive or UNC path is hidden wherever it appears.
 */
export function redactReviewLabel(text, workspace) {
    const root = workspace.replaceAll('\\', '/').replace(/\/+$/u, '');
    let safe = workspace === '' ? text : text.replaceAll(workspace, '[path]');
    if (root.length > 1)
        safe = safe.replaceAll(root, '[path]');
    safe = safe
        .replace(/\b[A-Za-z]:[\\/][^\s"'<>|]*/gu, '[path]')
        .replace(/\\\\[^\s"'<>|]+/gu, '[path]');
    const bounded = safe.trim().slice(0, MAX_LABEL);
    return bounded === '' ? undefined : bounded;
}
/**
 * Workspace-aware, credential-aware redaction with a separate length cap: the
 * exact workspace is replaced first (so a path adjacent to punctuation still
 * matches), then the shared sanitizer redacts credentials and drive/UNC paths
 * before the length bound is applied.
 */
export function sanitizeReviewTextForWorkspace(text, workspace, maximum = 2_000) {
    const root = workspace.replaceAll('\\', '/').replace(/\/+$/u, '');
    let safe = workspace === '' ? text : text.replaceAll(workspace, '[path]');
    if (root.length > 1)
        safe = safe.replaceAll(root, '[path]');
    return sanitizeReviewText(safe, maximum);
}
/** The bounded unit label: a section title, or a task number and text for one task. */
function labelOf(workspace, change, context) {
    const title = context.sectionTitle;
    if (typeof title === 'string' && title.trim() !== '')
        return redactReviewLabel(title, workspace);
    // An individual task run records only its id; resolve the task so the card
    // can name it instead of showing a bare task unit.
    const taskId = context.taskId;
    if (typeof taskId !== 'string')
        return undefined;
    const task = taskOf(workspace, change, taskId);
    return task === undefined
        ? undefined
        : redactReviewLabel(`${task.number} ${task.text}`, workspace);
}
/**
 * One entry per live or waiting review in the workspace. The #7 projection
 * decides the state and the host's admission set decides `starting`; an
 * orphaned run with no executor is never reported.
 */
export function live(workspace, source) {
    const definitions = source.definitionsFor(workspace);
    const running = [];
    const waiting = [];
    for (const { run, liveness, starting } of source.candidatesFor(workspace)) {
        if (liveness.state === 'orphaned')
            continue;
        const change = typeof run.context.name === 'string' ? run.context.name : '';
        if (!CHANGE_NAME.test(change))
            continue;
        const definition = definitions.find((entry) => entry.id === run.definition.id);
        const step = definition?.steps.find((entry) => entry.executor === 'review');
        const stored = step === undefined ? undefined : run.steps.find((entry) => entry.id === step.id);
        if (definition === undefined || step === undefined || stored === undefined)
            continue;
        const label = labelOf(workspace, change, run.context);
        const preview = source.previewFor?.(run.id);
        const entry = {
            session: run.session,
            runId: run.id,
            change,
            definition: run.definition.id,
            unit: unitOf(step),
            ...(label === undefined ? {} : { label }),
            title: definition.name,
            ...(preview === undefined ? {} : { prompt: sanitizeReviewText(preview) }),
            state: starting ? 'starting' : liveness.state,
            attempt: stored.attempts ?? liveness.attempt ?? 1,
            since: new Date(stored.requestedAt ?? run.updatedAt).toISOString(),
        };
        // A unit can be both running and waited on; the first entry a client picks
        // for that unit must be the running one, never its waiter.
        if (liveness.state === 'waiting')
            waiting.push(entry);
        else
            running.push(entry);
    }
    return [...running, ...waiting];
}
/**
 * One settled review for the retained header panel. A run without its definition
 * or review step builds no entry, and a settlement never retains the live prompt
 * preview: that window closes with the review.
 */
export function settled(workspace, facts, definitions) {
    const run = facts.run;
    const change = typeof run.context.name === 'string' ? run.context.name : '';
    if (!CHANGE_NAME.test(change))
        return undefined;
    const definition = definitions.find((entry) => entry.id === run.definition.id);
    const step = definition?.steps.find((entry) => entry.executor === 'review');
    if (definition === undefined || step === undefined)
        return undefined;
    const label = labelOf(workspace, change, run.context);
    return {
        session: run.session,
        runId: run.id,
        change,
        definition: run.definition.id,
        unit: unitOf(step),
        ...(label === undefined ? {} : { label }),
        title: definition.name,
        state: 'settled',
        attempt: Math.max(1, facts.attempt),
        since: new Date(run.createdAt).toISOString(),
        verdict: facts.verdict,
        findings: Math.max(0, facts.findings),
        classes: facts.classes.slice(0, MAX_CLASSES),
        settledAt: new Date(facts.settledAt).toISOString(),
    };
}
async function recordFiles(root) {
    const files = [];
    const walk = async (directory, depth) => {
        if (depth > MAX_RECORD_DEPTH || files.length >= MAX_RECORD_FILES)
            return;
        const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
        for (const entry of entries) {
            if (files.length >= MAX_RECORD_FILES)
                return;
            const path = join(directory, entry.name);
            if (entry.isDirectory())
                await walk(path, depth + 1);
            else if (entry.isFile() && entry.name.endsWith('.json'))
                files.push(path);
        }
    };
    await walk(root, 0);
    return files;
}
function recordDefinition(definitions, record) {
    const names = [nonEmpty(record.definition), nonEmpty(record.rule)].filter((value) => value !== undefined);
    return definitions.find((entry) => names.includes(entry.id) ||
        (entry.settings.gateIdentity !== undefined && names.includes(entry.settings.gateIdentity)));
}
/** Merge the in-memory tail with the durable records: first by run id wins, newest settlement first. */
export function mergeSettledReviews(memory, durable, cap = MAX_RETAINED_REVIEWS) {
    const byRun = new Map();
    for (const entry of [...memory, ...durable]) {
        if (!byRun.has(entry.runId))
            byRun.set(entry.runId, entry);
    }
    return [...byRun.values()]
        .sort((left, right) => Date.parse(right.settledAt) - Date.parse(left.settledAt))
        .slice(0, cap);
}
/**
 * The durable settled tail: terminal review records under
 * `.dsh/workflows/records/**`, newest settlement first, deduplicated by run id
 * and bounded to MAX_RETAINED_REVIEWS. The read is tolerant and stays inside the
 * workspace; a malformed, linked, or oversized record is skipped.
 */
export async function settledFromRecords(workspace, definitions) {
    const files = await recordFiles(join(workspace, '.dsh', 'workflows', 'records'));
    const entries = [];
    for (const file of files) {
        const read = await readWorkspaceFile(workspace, relative(workspace, file).replaceAll('\\', '/'));
        if (read === undefined)
            continue;
        let raw;
        try {
            raw = JSON.parse(read.text);
        }
        catch {
            continue;
        }
        if (!isRecord(raw))
            continue;
        const verdict = raw.verdict;
        if (verdict !== 'PASS' && verdict !== 'FINDINGS' && verdict !== 'ERROR')
            continue;
        const change = nonEmpty(raw.change);
        const settledAt = nonEmpty(raw.time);
        if (change === undefined ||
            !CHANGE_NAME.test(change) ||
            settledAt === undefined ||
            !Number.isFinite(Date.parse(settledAt))) {
            continue;
        }
        const key = nonEmpty(raw.definition) ?? nonEmpty(raw.rule) ?? 'review';
        const definition = recordDefinition(definitions, raw);
        const scope = raw.scope === 'task' ? 'task' : 'whole';
        const taskId = nonEmpty(raw.taskId);
        const section = nonEmpty(raw.section);
        const phase = nonEmpty(raw.phase);
        const unit = scope === 'task' ? 'tasks' : phase === 'integration' ? 'integration' : 'spec';
        const label = nonEmpty(raw.sectionTitle) ?? taskId;
        const findings = Array.isArray(raw.findings) ? raw.findings : [];
        const attempt = typeof raw.attempts === 'number' && raw.attempts >= 1 ? raw.attempts : 1;
        entries.push({
            session: nonEmpty(raw.session) ?? '',
            runId: nonEmpty(raw.runId) ?? `record:${key}:${change}:${phase ?? ''}:${taskId ?? section ?? ''}`,
            change,
            definition: key,
            unit,
            ...(label === undefined ? {} : { label }),
            title: definition?.name ?? key,
            state: 'settled',
            attempt,
            since: settledAt,
            verdict,
            findings: findings.length,
            classes: concentratedFindingClasses(findings).classes,
            settledAt,
        });
    }
    const seen = new Set();
    return entries
        .sort((left, right) => Date.parse(right.settledAt) - Date.parse(left.settledAt))
        .filter((entry) => {
        if (seen.has(entry.runId))
            return false;
        seen.add(entry.runId);
        return true;
    })
        .slice(0, MAX_RETAINED_REVIEWS);
}
