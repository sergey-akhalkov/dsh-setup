import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveOwnership, } from './definitions.js';
import { adHocLaneFingerprint, LANE_ID, PLAN_LANE_ID, planHeadingFingerprint, startTagsOf, tagNamesLane, } from './lanes.js';
import { sectionSelectable, sectionSelector, taskLanes, taskSections, } from './tasks.js';
/**
 * The release-bound retirement parity: the tracked report, its template
 * hashes, the verify settings contract, and the legacy decisions the owned
 * workflow gates reproduce. A definition may flip to `own` only when the
 * shipped report covers its template and every gate case passed.
 */
export const PARITY_CHANGE = 'retire-legacy-gates';
export const PARITY_REPORT_NAME = 'retire-legacy-gates.json';
/** Deterministic JSON: sorted object keys, so a template hash is order-free. */
function canonical(value) {
    if (Array.isArray(value))
        return `[${value.map(canonical).join(',')}]`;
    if (typeof value === 'object' && value !== null) {
        const record = value;
        const keys = Object.keys(record).sort();
        return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`;
    }
    return JSON.stringify(value);
}
/**
 * The parity-bound template: trigger, steps, evidence shape, gate ownership,
 * and the settings schema. Profile-provided verify values are excluded.
 */
export function templateHash(definition) {
    const settings = definition.settings;
    const template = {
        trigger: definition.trigger,
        steps: definition.steps,
        settings: {
            allowModelStart: settings.allowModelStart,
            risk: settings.risk,
            gateOwnership: settings.gateOwnership,
            // The verify definition's maxBlocks is a validated profile setting, not
            // template content; two profiles with different caps share one report.
            ...(definition.id === 'verify' ? {} : { maxBlocks: settings.maxBlocks }),
            allowIntent: settings.allowIntent,
            ...(settings.allowTools === undefined ? {} : { allowTools: settings.allowTools }),
            ...(settings.legacy === undefined ? {} : { legacy: settings.legacy }),
        },
    };
    return `sha256-${createHash('sha256').update(canonical(template)).digest('hex')}`;
}
/** The five retirement ids, bound by id even if editable metadata is removed. */
const RETIREMENT_IDS = new Set([
    'retro',
    'task-review',
    'verify',
    'spec-review',
    'integration-review',
]);
/** No legacy signal steers, so a definition keeps its declared ownership. */
const NO_LEGACY = { installed: new Set(), enabled: new Set() };
/** The profile's effective ownership of a definition and its steps. */
function effectiveOwnership(definition, legacy) {
    return resolveOwnership(definition, legacy?.installed ?? NO_LEGACY.installed, legacy?.enabled ?? NO_LEGACY.enabled);
}
/**
 * The report binds the five retirement ids whenever effectively owned, plus any
 * definition that effectively owns a retirement review signal through a step of
 * its own: the contributed change-intake runs the spec-review decision itself,
 * so it needs that signal's certification. An enabled legacy signal resolves
 * the matching definition or step to defer, so a rollback is not bound and the
 * legacy owner executes instead.
 */
export function reportBoundDefinitions(definitions, legacy) {
    return definitions.filter((definition) => {
        const resolved = effectiveOwnership(definition, legacy);
        return (resolved.ownership === 'own' &&
            (RETIREMENT_IDS.has(definition.id) || ownedRetirementSignals(definition, resolved).length > 0));
    });
}
/**
 * The remedy for a refused retirement definition. A review definition has no
 * legacy switch after Release B; the surviving checkpoint and verification
 * sources keep theirs.
 */
function retirementSwitch(definitionId) {
    if (definitionId === 'retro')
        return 'checkpoint.automation: true';
    if (definitionId === 'verify')
        return 'enable the verification-gate row';
    return 'fix the parity report, the retained baseline, or the definition';
}
/** The assets/parity directory, resolving from src and from lib. */
export function parityAssetDirectory() {
    const here = dirname(fileURLToPath(import.meta.url));
    const candidates = [resolve(here, '../assets/parity'), resolve(here, '../../assets/parity')];
    return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}
export function shippedParityReportPath() {
    return join(parityAssetDirectory(), PARITY_REPORT_NAME);
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function settingsEntries(value) {
    if (!isRecord(value))
        return undefined;
    const entries = {};
    for (const [key, entry] of Object.entries(value)) {
        if (!isRecord(entry) || typeof entry.type !== 'string' || !Array.isArray(entry.cases)) {
            return undefined;
        }
        entries[key] = { type: entry.type, cases: entry.cases };
    }
    return entries;
}
function gateEntries(value) {
    if (!isRecord(value))
        return undefined;
    const entries = {};
    for (const [key, entry] of Object.entries(value)) {
        if (!isRecord(entry) ||
            typeof entry.cases !== 'number' ||
            typeof entry.mismatches !== 'number' ||
            typeof entry.status !== 'string') {
            return undefined;
        }
        entries[key] = {
            cases: entry.cases,
            mismatches: entry.mismatches,
            status: entry.status,
        };
    }
    return entries;
}
function retainedEntries(value) {
    if (!isRecord(value))
        return undefined;
    const entries = {};
    for (const [key, entry] of Object.entries(value)) {
        if (!isRecord(entry) ||
            typeof entry.cases !== 'number' ||
            typeof entry.replayed !== 'number' ||
            typeof entry.status !== 'string') {
            return undefined;
        }
        entries[key] = { cases: entry.cases, replayed: entry.replayed, status: entry.status };
    }
    return entries;
}
/** Read and shape-check the tracked report. */
export function readParityReport(file = shippedParityReportPath()) {
    let raw;
    try {
        raw = readFileSync(file, 'utf8');
    }
    catch {
        return { error: `the parity report "${file}" is missing or unreadable` };
    }
    let value;
    try {
        value = JSON.parse(raw);
    }
    catch (error) {
        return {
            error: `the parity report "${file}" is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
        };
    }
    if (!isRecord(value))
        return { error: 'the parity report must be a JSON object' };
    const templates = value.templates;
    if (!isRecord(templates) ||
        !Object.values(templates).every((entry) => typeof entry === 'string')) {
        return { error: 'the parity report must map each template id to its hash' };
    }
    const settings = settingsEntries(value.settings);
    const gates = gateEntries(value.gates);
    if (settings === undefined || gates === undefined) {
        return { error: 'the parity report settings and gates sections are malformed' };
    }
    const retained = retainedEntries(value.retained);
    if (retained === undefined)
        return { error: 'the parity report retained cases are malformed' };
    if (typeof value.baseline !== 'string' || value.baseline === '') {
        return { error: 'the parity report must carry the retained baseline hash' };
    }
    if (!Array.isArray(value.mismatches) ||
        !value.mismatches.every((entry) => typeof entry === 'string')) {
        return { error: 'the parity report mismatches must be a list of strings' };
    }
    return {
        report: {
            v: 1,
            change: String(value.change ?? ''),
            at: String(value.at ?? ''),
            baseline: value.baseline,
            templates: templates,
            settings,
            gates,
            retained,
            mismatches: value.mismatches,
        },
    };
}
/** The rollback switch a refused definition names. */
export function legacySwitchFor(plugin, signal) {
    if (plugin === 'goal-continuity')
        return 'checkpoint.automation: true';
    if (plugin === 'verification-gate')
        return 'enable the verification-gate row';
    return `enable "${plugin}/${signal}"`;
}
/** The report gate key for one legacy-gate definition id. */
function gateKeyOf(definitionId) {
    if (definitionId === 'retro')
        return 'checkpoint';
    if (definitionId === 'verify')
        return 'verification';
    return definitionId;
}
/**
 * The retirement review signals a definition effectively owns through its own
 * steps. A contributed definition such as change-intake runs the spec-review
 * decision itself, so the signal's retained replay certifies that path too. An
 * effectively deferred definition or step owns nothing.
 */
function ownedRetirementSignals(definition, resolved) {
    if (resolved.ownership !== 'own')
        return [];
    const signals = new Set();
    for (const step of definition.steps) {
        const ownership = resolved.steps.find((entry) => entry.id === step.id)?.ownership ?? step.ownership ?? 'own';
        if (ownership !== 'own')
            continue;
        const signal = step.legacy?.signal ??
            (step.executor === 'review' && (step.id === 'spec-review' || step.id === 'integration-review')
                ? step.id
                : undefined);
        if (signal === 'spec-review' || signal === 'integration-review')
            signals.add(signal);
    }
    return [...signals].sort();
}
/** Whether every case of one retained group replayed with a matching decision. */
function retainedCertified(entry) {
    return (entry !== undefined &&
        entry.status === 'replayed' &&
        entry.cases > 0 &&
        entry.replayed === entry.cases);
}
/**
 * The runtime certification of one retired gate: a recorded mismatch, an absent
 * case table, or a replay that did not complete is a failure. A missing or
 * changed evaluator surfaces as such an entry, so the gate is never certified
 * from a stale table. Returns one line naming the cause and the rollback.
 */
export function retiredGateIssue(report, reportError, reportPath, group) {
    const remedy = `fix the parity report, the retained baseline, or the definition, then run pnpm workflows:parity`;
    if (report === undefined) {
        return `the parity report is missing or unreadable at "${reportPath}" (${reportError ?? 'no report'}); ${remedy}`;
    }
    const entry = report.retained[group];
    if (entry === undefined) {
        return `the parity report does not carry the retained "${group}" cases; a missing evaluator fails certification; ${remedy}`;
    }
    if (!retainedCertified(entry)) {
        return `the retained "${group}" parity cases did not replay (status ${entry.status}, ${String(entry.replayed)}/${String(entry.cases)}); a missing evaluator or a decision mismatch fails certification; ${remedy}`;
    }
    if (report.mismatches.length > 0) {
        const first = (report.mismatches[0] ?? '').slice(0, 200);
        return `the parity report records ${String(report.mismatches.length)} mismatch(es) ("${first}"); a decision mismatch fails certification; ${remedy}`;
    }
    return undefined;
}
/**
 * Every parity issue that blocks one effectively owned definition from loading,
 * with its id. The profile's legacy signal state resolves a rolled-back
 * definition or step to defer, so it is none of parity's business.
 */
export function parityLoadIssues(definitions, report, reportPath, reportError, legacy) {
    const bound = reportBoundDefinitions(definitions, legacy);
    const issues = [];
    const refused = new Set();
    const ownedSignals = (definition) => ownedRetirementSignals(definition, effectiveOwnership(definition, legacy));
    if (bound.length === 0)
        return { issues, refused };
    if (report === undefined) {
        for (const definition of bound) {
            refused.add(definition.id);
            if (!RETIREMENT_IDS.has(definition.id)) {
                if (ownedSignals(definition).length > 0) {
                    issues.push(`workflow definition "${definition.id}": fix the parity report, the retained baseline, or the definition; the parity report is missing at "${reportPath}" (${reportError ?? 'no report'})`);
                }
                continue;
            }
            const rollback = retirementSwitch(definition.id);
            issues.push(`workflow definition "${definition.id}": set ${rollback} to fall back to the legacy gate; the parity report is missing at "${reportPath}" (${reportError ?? 'no report'})`);
        }
        return { issues, refused };
    }
    const mismatch = report.mismatches.length === 0
        ? undefined
        : `the parity report records ${String(report.mismatches.length)} mismatch(es) ("${(report.mismatches[0] ?? '').slice(0, 200)}"); a decision mismatch fails certification`;
    const verifyIsBound = bound.some((definition) => definition.id === 'verify');
    for (const definition of bound) {
        if (!RETIREMENT_IDS.has(definition.id)) {
            // A contributed step owns the signal and writes the shared record, so the
            // signal's replayed retained cases certify it; no template hash covers a
            // definition the workflows plugin does not ship.
            for (const signal of ownedSignals(definition)) {
                const retained = retiredGateIssue(report, undefined, reportPath, signal);
                if (retained === undefined)
                    continue;
                refused.add(definition.id);
                issues.push(`workflow definition "${definition.id}": ${retained}`);
            }
            continue;
        }
        const rollback = retirementSwitch(definition.id);
        if (mismatch !== undefined) {
            refused.add(definition.id);
            issues.push(`workflow definition "${definition.id}": set ${rollback}; ${mismatch}`);
            continue;
        }
        const expected = report.templates[definition.id];
        const actual = templateHash(definition);
        if (expected === undefined) {
            refused.add(definition.id);
            issues.push(`workflow definition "${definition.id}": the parity report does not cover its template hash (actual ${actual}); set ${rollback} or run pnpm workflows:parity`);
            continue;
        }
        if (expected !== actual) {
            refused.add(definition.id);
            issues.push(`workflow definition "${definition.id}": template hash ${actual} does not match the report's ${expected}; set ${rollback} or run pnpm workflows:parity`);
            continue;
        }
        if (definition.id === 'spec-review' || definition.id === 'integration-review') {
            const retained = retiredGateIssue(report, undefined, reportPath, definition.id);
            if (retained !== undefined) {
                refused.add(definition.id);
                issues.push(`workflow definition "${definition.id}": ${retained}`);
            }
            continue;
        }
        const gate = report.gates[gateKeyOf(definition.id)];
        if (gate === undefined || gate.status !== 'pass' || gate.mismatches !== 0) {
            refused.add(definition.id);
            issues.push(`workflow definition "${definition.id}": the parity gate is not pass (${gate?.status ?? 'missing'}); set ${rollback} or fix the parity cases`);
        }
    }
    // A deferred verify is not report-bound: the settings matrix gates only the
    // own definition, so the documented rollback (defer + enabled row) loads.
    if (verifyIsBound && !verifySettingsMatrixValid(report.settings)) {
        refused.add('verify');
        issues.push(`workflow definition "verify": set ${legacySwitchFor('verification-gate', 'verification-gate')} or run pnpm workflows:parity; the report settings matrix must list at least two non-empty command lists and a positive safe maxBlocks above 128`);
    }
    return { issues, refused };
}
/** The tracked settings matrix must mirror the validated verify settings. */
function verifySettingsMatrixValid(settings) {
    const commands = settings['verify.commands'];
    const caps = settings['verify.maxBlocks'];
    const validCommands = commands?.type === 'non-empty string list' &&
        commands.cases.length >= 2 &&
        commands.cases.every((entry) => Array.isArray(entry) &&
            entry.length > 0 &&
            entry.every((command) => typeof command === 'string' && command.trim() !== ''));
    const validCaps = caps?.type === 'positive safe integer' &&
        caps.cases.length >= 2 &&
        caps.cases.every((entry) => typeof entry === 'number' && Number.isSafeInteger(entry) && entry > 0) &&
        caps.cases.some((entry) => typeof entry === 'number' && entry > 128);
    return validCommands && validCaps;
}
export const DEFAULT_VERIFY_SETTINGS = Object.freeze({
    commands: Object.freeze([]),
    maxBlocks: 8,
});
/** Validate `workflows.verify` fail-loud with the field and its accepted shape. */
export function resolveVerifySettings(raw) {
    if (raw === undefined)
        return DEFAULT_VERIFY_SETTINGS;
    if (!isRecord(raw)) {
        throw new Error('workflows verify settings must be an object: { commands?: string[], maxBlocks?: number }');
    }
    for (const key of Object.keys(raw)) {
        if (key !== 'commands' && key !== 'maxBlocks') {
            throw new Error(`workflows verify has an unknown field "${key}"; use commands or maxBlocks`);
        }
    }
    let commands = DEFAULT_VERIFY_SETTINGS.commands;
    if (raw.commands !== undefined) {
        if (!Array.isArray(raw.commands)) {
            throw new Error('workflows verify.commands must be a list of non-empty commands');
        }
        const values = [];
        for (const entry of raw.commands) {
            if (typeof entry !== 'string' || entry.trim() === '') {
                throw new Error('workflows verify.commands must contain only non-empty strings');
            }
            values.push(entry.trim());
        }
        commands = Object.freeze(values);
    }
    let maxBlocks = DEFAULT_VERIFY_SETTINGS.maxBlocks;
    if (raw.maxBlocks !== undefined) {
        if (typeof raw.maxBlocks !== 'number' ||
            !Number.isSafeInteger(raw.maxBlocks) ||
            raw.maxBlocks < 1) {
            throw new Error('workflows verify.maxBlocks must be a positive safe integer');
        }
        maxBlocks = raw.maxBlocks;
    }
    return { commands, maxBlocks };
}
/** Apply the validated profile values to the shipped verify definition. */
export function withVerifySettings(definition, settings) {
    if (definition.id !== 'verify')
        return definition;
    return {
        ...definition,
        settings: { ...definition.settings, maxBlocks: settings.maxBlocks },
    };
}
/** Checked numbered tasks from a tasks.md body. */
export function checkedTaskLines(markdown) {
    const tasks = [];
    for (const match of markdown.matchAll(/^\s*-\s*\[[xX]\]\s+(\d+(?:\.\d+)*)\s+(\S.*?)\s*$/gmu)) {
        const text = (match[2] ?? '').replace(/\s+/gu, ' ').trim();
        tasks.push({
            id: createHash('sha256').update(text).digest('hex').slice(0, 16),
            number: match[1] ?? '',
            text,
        });
    }
    return tasks;
}
const PORTABLE_KEYS = new Set([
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
const PORTABLE_TARGET_KEYS = new Set(['provider', 'model', 'reasoningEffort']);
function hasMachinePath(value) {
    return (/[A-Za-z]:[\\/]/.test(value) ||
        /\\\\/.test(value) ||
        /file:\/\//i.test(value) ||
        /(?:^|[\s"'=([{<`])\/[^\s"'`)\]}>]+/.test(value) ||
        /(?:^|[\s"'=([{<`])~[/\\]/.test(value));
}
/**
 * The committed portable schema; unknown fields (session, runId, phase) and an
 * invalid optional worktreeDigest can never approve a completion or archive.
 */
function strictPortableApprovalError(record) {
    for (const key of Object.keys(record)) {
        if (!PORTABLE_KEYS.has(key))
            return `unsupported field "${key}"`;
    }
    if (record.scope !== 'task')
        return 'scope must be "task"';
    if (typeof record.rule !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(record.rule)) {
        return 'rule must be a kebab-case rule id';
    }
    if (typeof record.change !== 'string' || !/^[a-z0-9][a-z0-9-]*$/u.test(record.change)) {
        return 'change must be a change directory name';
    }
    if (typeof record.taskId !== 'string' || !/^[0-9a-f]{16}$/u.test(record.taskId)) {
        return 'taskId must be 16 lowercase hex characters';
    }
    if (typeof record.digest !== 'string' || !/^[0-9a-f]{64}$/u.test(record.digest)) {
        return 'digest must be 64 hex characters';
    }
    if (record.worktreeDigest !== undefined &&
        (typeof record.worktreeDigest !== 'string' || !/^[0-9a-f]{64}$/u.test(record.worktreeDigest))) {
        return 'worktreeDigest must be 64 hex characters when present';
    }
    if (record.verdict !== 'PASS')
        return 'a portable approval must be a PASS';
    if (!Array.isArray(record.findings) || record.findings.length !== 0) {
        return 'a portable approval must have zero findings';
    }
    if (!isRecord(record.target))
        return 'target must be an object';
    for (const key of Object.keys(record.target)) {
        if (!PORTABLE_TARGET_KEYS.has(key))
            return `unsupported target field "${key}"`;
    }
    for (const field of ['provider', 'model', 'reasoningEffort']) {
        const value = record.target[field];
        if (value === undefined && field !== 'provider')
            continue;
        if (typeof value !== 'string' || value.trim() === '' || hasMachinePath(value)) {
            return `target.${field} must be a clean non-empty string`;
        }
    }
    if (typeof record.time !== 'string' || record.time.trim() === '' || hasMachinePath(record.time)) {
        return 'time must be a clean non-empty string';
    }
    return undefined;
}
export function readPortableApproval(workspace, change, taskId) {
    try {
        const raw = JSON.parse(readFileSync(join(workspace, 'openspec', 'changes', change, 'reviews', `${taskId}.json`), 'utf8'));
        if (!isRecord(raw))
            return undefined;
        return strictPortableApprovalError(raw) === undefined ? raw : undefined;
    }
    catch {
        return undefined;
    }
}
/** Whether the marker accepts a provider; an unset marker accepts every one. */
export function bindingAcceptsProvider(binding, provider) {
    return binding?.providers === undefined || binding.providers.includes(String(provider));
}
/** The marker-pinned reviewer and archive-gate settings, or an error when the marker is invalid. */
export function reviewerBinding(workspace) {
    let raw;
    try {
        raw = JSON.parse(readFileSync(join(workspace, 'openspec', 'review-approval.json'), 'utf8'));
    }
    catch (error) {
        // An absent marker means no binding; an unreadable or malformed marker is
        // a configuration error that must not silently drop the binding.
        return error.code === 'ENOENT'
            ? undefined
            : { invalid: 'openspec/review-approval.json is unreadable or not valid JSON' };
    }
    if (!isRecord(raw))
        return { invalid: 'openspec/review-approval.json is not a JSON object' };
    const markerKeys = new Set([
        'version',
        'archiveGate',
        'taskRule',
        'reviewerProvider',
        'reviewerModel',
        'cutoff',
        'grandfathered',
    ]);
    for (const key of Object.keys(raw)) {
        if (!markerKeys.has(key)) {
            return { invalid: `review-approval.json has an unknown field "${key}"` };
        }
    }
    if (raw.version !== 1)
        return { invalid: 'review-approval.json version must be 1' };
    if (typeof raw.archiveGate !== 'boolean') {
        return { invalid: 'review-approval.json archiveGate must be a boolean' };
    }
    if (raw.taskRule !== undefined &&
        (typeof raw.taskRule !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(raw.taskRule))) {
        return { invalid: 'review-approval.json taskRule must be a kebab-case rule id' };
    }
    if (raw.cutoff !== undefined &&
        (typeof raw.cutoff !== 'string' || raw.cutoff.trim() === '' || hasMachinePath(raw.cutoff))) {
        return { invalid: 'review-approval.json cutoff must be a clean string' };
    }
    if (raw.grandfathered !== undefined) {
        if (!isRecord(raw.grandfathered)) {
            return { invalid: 'review-approval.json grandfathered must be an object' };
        }
        for (const [key, value] of Object.entries(raw.grandfathered)) {
            if (!/^[a-z0-9][a-z0-9-]*$/u.test(key) || key === 'archive') {
                return { invalid: 'review-approval.json grandfathered keys must be change names' };
            }
            if (typeof value !== 'string' || value.trim() === '' || hasMachinePath(value)) {
                return { invalid: 'review-approval.json grandfathered values must be clean strings' };
            }
        }
    }
    const rawProviders = raw.reviewerProvider;
    const providerList = rawProviders === undefined
        ? []
        : typeof rawProviders === 'string'
            ? [rawProviders]
            : Array.isArray(rawProviders)
                ? rawProviders.filter((entry) => typeof entry === 'string')
                : [];
    if (rawProviders !== undefined &&
        (providerList.length === 0 ||
            (Array.isArray(rawProviders) && providerList.length !== rawProviders.length) ||
            providerList.some((entry) => entry.trim() === '' || hasMachinePath(entry)))) {
        return { invalid: 'reviewerProvider must be a clean provider name or a list of them' };
    }
    const model = raw.reviewerModel;
    if (model !== undefined &&
        (typeof model !== 'string' || model.trim() === '' || hasMachinePath(model))) {
        return { invalid: 'reviewerModel must be a clean model name' };
    }
    return {
        ...(providerList.length === 0 ? {} : { providers: providerList }),
        ...(model === undefined ? {} : { model }),
        archiveGate: raw.archiveGate,
        ...(raw.taskRule === undefined ? {} : { taskRule: raw.taskRule }),
    };
}
/** One task number list bounded so the steer's action never falls off the end. */
const MAX_UNIT_NUMBERS = 20;
/** The unit text bound: the completion prefix plus one unit must fit the steer note. */
const MAX_UNIT_TEXT = 470;
function boundedNumbers(tasks) {
    const shown = tasks
        .slice(0, MAX_UNIT_NUMBERS)
        .map((task) => task.number)
        .join(', ');
    return tasks.length <= MAX_UNIT_NUMBERS
        ? shown
        : `${shown}, and ${String(tasks.length - MAX_UNIT_NUMBERS)} more`;
}
/** Bound a free-text field (a section key or title) without losing its start. */
function clipped(text, maximum) {
    return text.length <= maximum ? text : `${text.slice(0, maximum - 1)}…`;
}
/** Keep the action whole: the head may lose its tail, the remedy never does. */
function clampUnitText(head, action) {
    const room = MAX_UNIT_TEXT - action.length;
    return head.length <= room
        ? `${head}${action}`
        : `${head.slice(0, Math.max(0, room - 1))}…${action}`;
}
/** The task ids one open run's recorded identity covers. */
function runCoveredIds(run) {
    const context = run.context;
    const covered = Array.isArray(context.taskIds)
        ? context.taskIds.filter((entry) => typeof entry === 'string')
        : [];
    if (typeof context.taskId === 'string' && !covered.includes(context.taskId)) {
        covered.push(context.taskId);
    }
    return covered;
}
/** The open runs of this change that cover at least one missing task of the unit. */
function pendingRunsOf(change, unit, openRuns) {
    return openRuns.filter((run) => run.change === change && unit.missing.some((task) => runCoveredIds(run).includes(task.id)));
}
/**
 * The one-line review unit: the section key and the missing task numbers (or the
 * single task) and the start action that covers them — or the open runs that
 * already cover them (or part of them). Shared by the turn-close steer and the
 * status summary.
 */
export function reviewUnitText(change, unit, options = {}) {
    const rule = options.rule ?? 'task-review';
    const pending = pendingRunsOf(change, unit, options.openRuns ?? []);
    const uncovered = unit.missing.filter((task) => !pending.some((run) => runCoveredIds(run).includes(task.id)));
    const names = pending.map((run) => `"${run.id}"`).join(', ');
    const action = (selector) => {
        if (pending.length === 0) {
            return `; start it with workflows(action: "start", definitionId: "${rule}", change: "${change}", ${selector})`;
        }
        const reference = pending.length === 1
            ? `the open review run ${names} covers ${uncovered.length === 0 ? 'it' : 'part of it'}`
            : `the open review runs ${names} cover ${uncovered.length === 0 ? 'it' : 'part of it'}`;
        return uncovered.length === 0
            ? `; ${reference}, so continue ${pending.length === 1 ? 'that run' : 'those runs'} instead of a new start`
            : `; ${reference}, so start only the uncovered tasks with workflows(action: "start", definitionId: "${rule}", change: "${change}", task: "<task id>")`;
    };
    const section = unit.section;
    if (section === undefined) {
        const task = unit.missing[0];
        if (task === undefined)
            return `change "${change}" has no outstanding review unit`;
        const head = `task "${task.number} ${task.text}" (${task.id}) has no ${rule} PASS/ERROR record`;
        return clampUnitText(head, action(`task: "${task.id}"`));
    }
    const head = `section "${clipped(section.key, 40)}" (${clipped(section.title, 60)}) is one review unit; missing a ${rule} PASS/ERROR record: ${boundedNumbers(unit.missing)}`;
    return clampUnitText(head, action(`section: "${sectionSelector(section.key)}"`));
}
/**
 * The working-tree portable approval match the archive gate applies: rule,
 * change, task id, PASS verdict, and the marker's reviewer binding when
 * declared. The completion coverage and the review row share this one
 * definition, so the row can never disagree with the gate.
 */
export function portableTaskReview(workspace, change, task, rule, reviewer) {
    const record = readPortableApproval(workspace, change, task.id);
    const mismatch = [];
    if (record === undefined)
        mismatch.push('no portable PASS record');
    else {
        if (record.rule !== rule)
            mismatch.push(`rule "${String(record.rule)}"`);
        if (record.change !== change)
            mismatch.push(`change "${String(record.change)}"`);
        if (record.taskId !== task.id)
            mismatch.push(`task id "${String(record.taskId)}"`);
        if (record.verdict !== 'PASS')
            mismatch.push(`verdict ${String(record.verdict)}`);
        const target = record.target ?? {};
        if (!bindingAcceptsProvider(reviewer, target.provider)) {
            mismatch.push(`target provider "${String(target.provider)}"`);
        }
        if (reviewer?.model !== undefined && target.model !== reviewer.model) {
            mismatch.push(`target model "${String(target.model)}"`);
        }
    }
    const time = record?.time;
    return mismatch.length === 0 && typeof time === 'string' ? { mismatch, time } : { mismatch };
}
/**
 * The portable completion/archive coverage: every checked task needs a portable
 * PASS for the given task-scoped rule (default the shipped `task-review`) and
 * the marker's reviewer when one is declared. A section with two or more checked
 * tasks without a portable PASS is one section gap; a single missing task keeps
 * its own line.
 */
export function taskReviewCoverage(workspace, change, rule, options = {}) {
    let markdown;
    try {
        markdown = readFileSync(join(workspace, 'openspec', 'changes', change, 'tasks.md'), 'utf8');
    }
    catch {
        return {
            ok: false,
            gaps: [`openspec/changes/${change}/tasks.md is missing or unreadable`],
        };
    }
    const reviewer = reviewerBinding(workspace);
    if (reviewer?.invalid !== undefined) {
        return {
            ok: false,
            gaps: [`${reviewer.invalid}; fix openspec/review-approval.json before completing`],
        };
    }
    const effectiveRule = rule ?? reviewer?.taskRule ?? 'task-review';
    const gaps = [];
    // A checked line the task parser cannot read is an unapproved checked task,
    // not an absent one; refuse the completion instead of silently skipping it.
    for (const line of markdown.split('\n')) {
        if (/^\s*[-*+]\s*\[[xX]\]/u.test(line) &&
            !/^\s*-\s*\[[xX]\]\s+\d+(?:\.\d+)*\s+\S/u.test(line)) {
            gaps.push(`checked task line "${line.trim()}" is not a numbered task; fix tasks.md so its review can be matched`);
        }
    }
    const taskGap = (task) => {
        const { mismatch } = portableTaskReview(workspace, change, task, effectiveRule, reviewer);
        if (mismatch.length === 0)
            return undefined;
        const unitTask = { ...task, checked: true };
        const pending = pendingRunsOf(change, { covered: [unitTask], missing: [unitTask] }, options.openRuns ?? []);
        const action = pending.length === 0
            ? `run workflows(action: "start", definitionId: "${effectiveRule}", change: "${change}", task: "${task.id}")`
            : `the open review run${pending.length === 1 ? '' : 's'} ${pending.map((run) => `"${run.id}"`).join(', ')} cover${pending.length === 1 ? 's' : ''} it, so continue ${pending.length === 1 ? 'that run' : 'those runs'} instead of a new start`;
        return `checked task "${task.number} ${task.text}" (${task.id}) has no portable ${effectiveRule} PASS (${mismatch.join(', ')}); ${action}`;
    };
    const taskGaps = checkedTaskLines(markdown).map((task) => ({ task, gap: taskGap(task) }));
    const missing = new Set(taskGaps.filter((entry) => entry.gap !== undefined).map((e) => e.task.id));
    const grouped = new Set();
    // The section parser is the one resolution and the start path use, so a
    // tab-separated heading groups here too.
    const sections = taskSections(markdown);
    for (const section of sections) {
        // Tasks before the first heading are outside every section.
        if (section.title === '')
            continue;
        // Only a key the review start can resolve names a section gap line.
        if (!sectionSelectable(markdown, section.key))
            continue;
        const absent = section.covered.filter((task) => missing.has(task.id));
        if (absent.length < 2)
            continue;
        gaps.push(reviewUnitText(change, {
            section: { key: section.key, title: section.title },
            covered: section.covered,
            missing: absent,
        }, {
            rule: effectiveRule,
            ...(options.openRuns === undefined ? {} : { openRuns: options.openRuns }),
        }));
        for (const task of absent)
            grouped.add(task.id);
    }
    for (const entry of taskGaps) {
        if (entry.gap === undefined || grouped.has(entry.task.id))
            continue;
        gaps.push(entry.gap);
    }
    return { ok: gaps.length === 0, gaps };
}
function persistedDecisions(record) {
    if (!Array.isArray(record.decisions))
        return [];
    return record.decisions.flatMap((entry) => {
        if (!isRecord(entry))
            return [];
        if (typeof entry.id !== 'string' || typeof entry.askCallId !== 'string')
            return [];
        if (entry.kind !== 'answered' && entry.kind !== 'assumed')
            return [];
        return [
            {
                id: entry.id,
                askCallId: entry.askCallId,
                kind: entry.kind,
                ...(typeof entry.reversible === 'boolean' ? { reversible: entry.reversible } : {}),
            },
        ];
    });
}
/** Recompute the write-time digest over the persisted record the close reads. */
function checkpointRecordDigest(record) {
    if (typeof record.checkpoint !== 'string' ||
        typeof record.revision !== 'number' ||
        !Array.isArray(record.decisions)) {
        return undefined;
    }
    const epoch = isRecord(record.epoch) &&
        typeof record.epoch.goalId === 'string' &&
        typeof record.epoch.objectiveDigest === 'string' &&
        typeof record.epoch.materialCounter === 'number'
        ? {
            goalId: record.epoch.goalId,
            objectiveDigest: record.epoch.objectiveDigest,
            materialCounter: record.epoch.materialCounter,
        }
        : undefined;
    return createHash('sha256')
        .update(JSON.stringify({
        checkpointId: record.checkpoint,
        revision: record.revision,
        decisions: record.decisions,
        ...(typeof record.bottleneckAge === 'number'
            ? {
                bottleneckAge: record.bottleneckAge,
                ...(typeof record.bottleneckChanged === 'boolean'
                    ? { bottleneckChanged: record.bottleneckChanged }
                    : {}),
            }
            : {}),
        ...(epoch === undefined ? {} : { epoch }),
        ...(typeof record.next === 'string' ? { next: record.next } : {}),
        ...(Array.isArray(record.decisionKeys) ? { decisionKeys: record.decisionKeys } : {}),
    }))
        .digest('hex');
}
function stringList(value) {
    return Array.isArray(value)
        ? value.filter((entry) => typeof entry === 'string')
        : [];
}
function isWorkerStart(entry) {
    return WORKER_TOOLS.has(entry.toolName);
}
function targetMatches(targets, destination, workspace) {
    // Remedy targets may deliberately live outside the workspace (a sibling
    // checkout); resolve both sides against the workspace and compare containment.
    const normalize = (value) => {
        const absolute = resolveWorkspacePath(value, workspace).replaceAll('\\', '/');
        return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
    };
    const path = normalize(destination);
    return targets.some((target) => {
        const wanted = normalize(target);
        // A filesystem-root target already ends in '/', so its prefix is treated
        // as-is instead of producing a double separator.
        const prefix = wanted.endsWith('/') ? wanted : `${wanted}/`;
        return wanted === '' || path === wanted || path.startsWith(prefix);
    });
}
const WORKER_TOOLS = new Set(['subagent', 'subagent_fork', 'spawn_teammate', 'workflow']);
function resolveWorkspacePath(value, workspace) {
    if (process.platform === 'win32' && (value === '/' || value === '\\')) {
        const drive = /^([A-Za-z]):/u.exec(workspace)?.[1];
        if (drive !== undefined)
            return resolve(`${drive}:/`);
    }
    const normalized = value.replaceAll('\\', '/');
    if (process.platform === 'win32' && /^\/[^/]/u.test(normalized)) {
        const drive = /^([A-Za-z]):/u.exec(workspace)?.[1];
        if (drive !== undefined)
            return resolve(`${drive}:${normalized}`);
    }
    return isAbsolute(normalized) ? resolve(normalized) : resolve(workspace, normalized);
}
/** A destination matches a target when it is the target or lies beneath it. */
/** A destination matches a target when it is the target or lies beneath it. */
function argumentStringValues(value) {
    if (typeof value === 'string')
        return [value];
    if (Array.isArray(value))
        return value.flatMap(argumentStringValues);
    if (typeof value === 'object' && value !== null) {
        return Object.values(value).flatMap(argumentStringValues);
    }
    return [];
}
function exactIdMention(value, id) {
    if (id === '')
        return false;
    const escaped = id.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    const pattern = new RegExp(`(?:^|[^A-Za-z0-9_#-])${escaped}(?![A-Za-z0-9_#-])`, 'u');
    return argumentStringValues(value).some((text) => pattern.test(text));
}
function taggedWorkerStart(later, checkpointId, bottleneckId) {
    return later.some((entry) => {
        if (!isWorkerStart(entry))
            return false;
        if (!exactIdMention(entry.arguments, checkpointId))
            return false;
        return bottleneckId === undefined || exactIdMention(entry.arguments, bottleneckId);
    });
}
function lanesOf(record, stored) {
    if (!Array.isArray(record.lanes))
        return [];
    const storedModes = new Map();
    if (Array.isArray(stored?.lanes)) {
        for (const lane of stored.lanes.filter(isRecord)) {
            if (typeof lane.id !== 'string' || (lane.mode !== 'read' && lane.mode !== 'write'))
                continue;
            storedModes.set(lane.id.trim(), lane.mode);
        }
    }
    return record.lanes.filter(isRecord).map((lane) => {
        const id = typeof lane.id === 'string' ? lane.id.trim() : '';
        const rawMode = lane.mode === 'read' ? 'read' : lane.mode === 'write' ? 'write' : undefined;
        return {
            id,
            owner: typeof lane.owner === 'string' ? lane.owner.trim() : '',
            scope: typeof lane.scope === 'string'
                ? [lane.scope.trim()]
                : Array.isArray(lane.scope)
                    ? stringList(lane.scope).map((entry) => entry.trim())
                    : [],
            state: typeof lane.state === 'string' ? lane.state.trim() : 'running',
            blockedBy: stringList(lane.blockedBy).map((entry) => entry.trim()),
            mode: rawMode ?? storedModes.get(id) ?? 'write',
        };
    });
}
function runnableLanes(lanes) {
    const byId = new Map(lanes.map((lane) => [lane.id, lane]));
    return lanes.filter((lane) => {
        if (lane.state === 'done' || lane.state === 'blocked')
            return false;
        return !lane.blockedBy.some((id) => byId.get(id)?.state !== 'done');
    });
}
function isResourceScope(value) {
    return (value.startsWith('resource:') &&
        value.slice('resource:'.length).trim() !== '' &&
        !isPathResource(value));
}
/** A path-valued resource is not a usable identifier: it never serializes. */
function isPathResource(value) {
    const name = value.slice('resource:'.length).trim();
    return (name !== '' &&
        (name.includes('[path]') ||
            name.includes('[workspace]') ||
            /^[A-Za-z]:[\\/]|^[/\\]/u.test(name)));
}
/** Whether one runnable lane shares a `resource:` entry with another runnable lane. */
function resourceSerial(lane, runnable) {
    return runnable.some((other) => other.id !== lane.id &&
        lane.scope.some((entry) => isResourceScope(entry) && other.scope.some((peer) => peer === entry)));
}
/** One path scope as folded path components. */
function scopeParts(value, workspace) {
    const absolute = resolveWorkspacePath(value, workspace).replaceAll('\\', '/');
    const folded = process.platform === 'win32' ? absolute.toLowerCase() : absolute;
    return folded.split('/').filter((part) => part !== '' && part !== '.');
}
/** Whether two owned path scopes overlap, with a `**` segment covering the rest. */
function pathScopesOverlap(left, right, workspace) {
    const overlap = (one, other) => {
        const limit = Math.min(one.length, other.length);
        for (let index = 0; index < limit; index += 1) {
            if (one[index] === '**' || other[index] === '**')
                return true;
            if (one[index] !== other[index])
                return false;
        }
        return true;
    };
    // Every resource: entry is metadata, even a path-valued one that cannot serialize.
    const leftPaths = left.filter((entry) => !entry.trim().startsWith('resource:'));
    const rightPaths = right.filter((entry) => !entry.trim().startsWith('resource:'));
    return leftPaths.some((one) => rightPaths.some((other) => overlap(scopeParts(one, workspace), scopeParts(other, workspace))));
}
/** The human position of one lane in its checkpoint record. */
function lanePosition(lanes, lane) {
    return lanes.indexOf(lane) + 1;
}
/**
 * The fingerprint the checkpoint saved before it redacted or bounded the lane
 * plan, keyed by lane id digest. Dispatch stored this same value with the live
 * assignment, so close must not recompute it from the displayed lane: an
 * absolute scope is stored as `[workspace]/src/a.ts`.
 */
function savedLaneFingerprint(record, lane) {
    const saved = Array.isArray(record.laneFingerprints)
        ? record.laneFingerprints
        : [];
    // shortcut: a record written before the field existed falls back to the
    // displayed lane; no dispatch could have matched such a record.
    if (saved.length === 0)
        return adHocLaneFingerprint(lane);
    const digest = createHash('sha256').update(lane.id).digest('hex').slice(0, 16);
    for (const entry of saved) {
        if (!isRecord(entry) || typeof entry.fingerprint !== 'string')
            continue;
        if (entry.idDigest === digest || entry.id === lane.id)
            return entry.fingerprint;
    }
    return adHocLaneFingerprint(lane);
}
/**
 * The current lane identity and fingerprint of one checkpoint lane. A plan
 * lane is resolved through the current `tasks.md` heading; a missing heading or
 * a changed mode means the checkpoint no longer matches the plan, so the close
 * refuses a stale plan instead of silently dropping every lane.
 */
function currentLaneIdentity(record, lane, workspace) {
    const plan = PLAN_LANE_ID.exec(lane.id);
    if (plan === null) {
        return {
            laneKey: lane.id,
            change: '',
            // A record without the saved field cannot prove a live assignment: no
            // dispatch could match it, so the lane stays missing.
            fingerprint: savedLaneFingerprint(record, lane),
            tag: lane.id,
        };
    }
    const change = plan[1] ?? '';
    let markdown;
    try {
        markdown = readFileSync(join(workspace, 'openspec', 'changes', change, 'tasks.md'), 'utf8');
    }
    catch {
        // An unreadable plan is not evidence against the checkpoint.
        return undefined;
    }
    const heading = taskLanes(markdown).find((entry) => entry.n === Number(plan[2]));
    if (heading === undefined) {
        return { stale: `the checkpoint lane "${lane.id}" no longer exists in the plan` };
    }
    if (heading.mode !== lane.mode) {
        return {
            stale: `the checkpoint lane "${lane.id}" changed mode from "${lane.mode}" to "${heading.mode}" in the plan`,
        };
    }
    return {
        laneKey: heading.title,
        change,
        fingerprint: planHeadingFingerprint(change, heading),
        tag: lane.id,
    };
}
/** Whether one live assignment covers a checkpoint lane's current identity. */
function assignmentCovers(assignment, identity) {
    if (assignment.planTag !== undefined && assignment.planTag !== identity.tag)
        return false;
    return (assignment.laneKey === identity.laneKey &&
        assignment.fingerprint === identity.fingerprint &&
        (identity.change === '' || assignment.change === identity.change));
}
/** The checkpoint's credential-shaped text redaction, for rendered lane ids. */
function redactedLaneId(id, workspace) {
    return id
        .split(workspace)
        .join('[workspace]')
        .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/gu, '[redacted]')
        .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/giu, 'Bearer [redacted]')
        .replace(/\bAuthorization\s*:\s*[A-Za-z]+\s+[^\s,;]+/giu, 'Authorization: [redacted]')
        .replace(/"([^"\\]*(?:secret|token|key|password|passwd|credential)[^"\\]*)("\s*:\s*)"(?:[^"\\]|\\.)*"/giu, (_match, key, separator) => `"${key}"${separator}"[redacted]"`);
}
/**
 * The planning rules the shipped checkpoint close enforces: at most one
 * runnable lead lane, no overlapping path scopes (a shared resource never
 * excuses overlapping writes), a stale checkpoint when a plan heading moved,
 * and one live assignment per runnable non-lead, non-resource-serial lane.
 */
export function checkpointLaneIssue(record, workspace, assignments, stored, maxMessageChars = 400) {
    const lanes = lanesOf(record, stored);
    const runnable = runnableLanes(lanes);
    // An unnamed or scoped-less lane is part of an unreadable plan: the close
    // fails open on it instead of refusing a worker it cannot match.
    const valid = runnable.filter((lane) => lane.id !== '' && lane.owner !== '' && lane.scope.length > 0);
    const positions = (entries) => entries.map((lane) => String(lanePosition(lanes, lane))).join(', ');
    const lead = valid.filter((lane) => lane.owner === 'lead');
    if (lead.length > 1) {
        return `the checkpoint has ${String(lead.length)} runnable lead-owned lanes (positions ${positions(lead)}); at most one runnable lane may be owned by lead, even when two lead lanes share a resource. Reassign one to a non-lead owner or order it with blockedBy`;
    }
    for (let left = 0; left < valid.length; left += 1) {
        for (let right = left + 1; right < valid.length; right += 1) {
            const one = valid[left];
            const other = valid[right];
            if (!pathScopesOverlap(one.scope, other.scope, workspace))
                continue;
            return `lanes at positions ${String(lanePosition(lanes, one))} and ${String(lanePosition(lanes, other))} overlap in their path scopes; merge them into one lane or order one with blockedBy (a shared resource does not resolve overlapping writes)`;
        }
    }
    const planChanges = new Set(lanes
        .map((lane) => PLAN_LANE_ID.exec(lane.id)?.[1])
        .filter((change) => change !== undefined));
    for (const assignment of assignments) {
        const plan = PLAN_LANE_ID.exec(assignment.planTag ?? '');
        if (plan?.[1] !== undefined)
            planChanges.add(plan[1]);
    }
    // A live plan worker must keep its lane in every amendment: an omitted lane
    // or a relabelled lead-owned copy would orphan the running child.
    for (const assignment of assignments) {
        const plan = PLAN_LANE_ID.exec(assignment.planTag ?? '');
        if (plan === null || !planChanges.has(plan[1] ?? ''))
            continue;
        const lane = lanes.find((entry) => entry.id === assignment.planTag);
        if (lane === undefined) {
            // Resolve the current heading first: a removed or replaced heading makes
            // the assignment obsolete, and an unrelated amendment must not be vetoed.
            if (PLAN_LANE_ID.exec(assignment.planTag ?? '') !== null) {
                const current = currentLaneIdentity(record, {
                    id: assignment.planTag ?? '',
                    owner: 'lane',
                    scope: [],
                    state: 'running',
                    blockedBy: [],
                    mode: assignment.mode ?? 'write',
                }, workspace);
                if (current === undefined || 'stale' in current || !assignmentCovers(assignment, current)) {
                    continue;
                }
            }
            const tag = assignment.planTag ?? assignment.laneKey;
            const safeTag = LANE_ID.test(tag) && redactedLaneId(tag, workspace) === tag ? `"${tag}"` : undefined;
            const position = PLAN_LANE_ID.exec(tag)?.[2];
            const label = safeTag ?? (position === undefined ? 'a live worker' : `position ${position}`);
            return `the checkpoint omits the live worker lane ${label} (checkpoint ${record.checkpoint ?? ''}); amend the checkpoint in a new work_checkpoint before the close`;
        }
        // An obsolete assignment cannot veto a replacement lead lane.
        const identity = currentLaneIdentity(record, lane, workspace);
        if (identity === undefined || 'stale' in identity || !assignmentCovers(assignment, identity)) {
            continue;
        }
        if (lane.owner === 'lead') {
            const tag = assignment.planTag ?? assignment.laneKey;
            const safeTag = LANE_ID.test(tag) && redactedLaneId(tag, workspace) === tag ? `"${tag}"` : undefined;
            const position = PLAN_LANE_ID.exec(tag)?.[2];
            const label = safeTag ?? (position === undefined ? 'a live worker' : `position ${position}`);
            return `the checkpoint relabels the live worker lane ${label} as lead-owned (checkpoint ${record.checkpoint ?? ''}); amend the checkpoint in a new work_checkpoint before the close`;
        }
    }
    const missing = [];
    for (const lane of valid) {
        if (lane.owner === 'lead' || resourceSerial(lane, valid))
            continue;
        const identity = currentLaneIdentity(record, lane, workspace);
        if (identity === undefined)
            continue;
        if ('stale' in identity)
            return `${identity.stale}; call work_checkpoint again before the close`;
        const covered = assignments.some((assignment) => assignmentCovers(assignment, identity));
        if (!covered)
            missing.push(lane);
    }
    if (missing.length > 0) {
        const base = `the checkpoint has runnable non-lead lanes without a live tagged worker at positions ${positions(missing)}`;
        const safe = missing.every((lane) => LANE_ID.test(lane.id) && redactedLaneId(lane.id, workspace) === lane.id);
        const ids = missing.map((lane) => `"${lane.id}"`).join(', ');
        const checkpointId = record.checkpoint ?? '';
        const withIds = `${base} (checkpoint ${checkpointId}; missing: ${ids}); start one tagged worker per lane whose name or description carries its lane tag, or amend the plan in a new work_checkpoint`;
        if (safe && withIds.length <= maxMessageChars)
            return withIds;
        return `${base} (checkpoint ${checkpointId}); start one tagged worker per lane whose name or description carries its lane tag, or amend the plan in a new work_checkpoint`;
    }
    return undefined;
}
/**
 * Whether the plan holds independent work a worker must take: any runnable
 * lane whose owner is not the lead and that is not part of a shared-resource
 * serial group. One lane is enough.
 */
export function parallelPlan(record, _workspace) {
    const runnable = runnableLanes(lanesOf(record));
    return runnable.some((lane) => lane.owner !== 'lead' && !resourceSerial(lane, runnable));
}
/**
 * The runnable lanes without an assignment. When live assignments are supplied
 * they decide coverage by lane key and fingerprint; otherwise this is the raw
 * list a conformance check compares (no observations can cover it).
 */
export function missingWorkerLanes(record, workspace, later, checkpointId, assignments) {
    const runnable = runnableLanes(lanesOf(record));
    return runnable.filter((lane) => {
        if (lane.id === '' || lane.owner === '' || lane.scope.length === 0)
            return false;
        if (lane.owner === 'lead' || resourceSerial(lane, runnable))
            return false;
        if (assignments !== undefined) {
            const identity = currentLaneIdentity(record, lane, workspace);
            if (identity === undefined || 'stale' in identity)
                return false;
            return !assignments.some((assignment) => assignmentCovers(assignment, identity));
        }
        return !later.some((entry) => {
            if (!isWorkerStart(entry) || !entry.ok)
                return false;
            const tags = startTagsOf(entry.arguments);
            return tags.length === 1 && tagNamesLane(tags[0], checkpointId, lane);
        });
    });
}
/**
 * The owned checkpoint rules beyond the tool's own validation: freshness, a
 * computed parallel plan needing a tagged worker, a `continue` remedy executed
 * after the checkpoint, and an aged bottleneck. Every call is judged against
 * the observations the host already recorded.
 */
export function checkpointCloseIssue(input) {
    const workspace = input.workspace ?? process.cwd();
    const record = input.record;
    const rawArguments = isRecord(input.checkpointArguments) ? input.checkpointArguments : undefined;
    if (record === undefined)
        return undefined;
    // The stored lanes are the host-resolved state (a dependent lane may already be
    // blocked); the original arguments only restore a plan the record never stored.
    const lanesSource = Array.isArray(record.lanes)
        ? record
        : rawArguments !== undefined && Array.isArray(rawArguments.lanes)
            ? { ...record, lanes: rawArguments.lanes }
            : record;
    const rawBottleneck = rawArguments !== undefined && isRecord(rawArguments.bottleneck)
        ? {
            ...record.bottleneck,
            ...rawArguments.bottleneck,
        }
        : undefined;
    const later = input.observations.filter((entry) => {
        if (!entry.ok)
            return false;
        if (input.checkpointSeq !== undefined) {
            return entry.seq !== undefined && entry.seq > input.checkpointSeq;
        }
        return (input.checkpointAt === undefined || (entry.at !== undefined && entry.at > input.checkpointAt));
    });
    const stale = input.fresh === false;
    // A newer failed overwrite must keep the close pending; the older passing
    // record is superseded and cannot authorize this turn.
    let latestAttempt;
    let latestAttemptOrder = -1;
    for (const [index, entry] of input.observations.entries()) {
        if (entry.toolName !== 'work_checkpoint')
            continue;
        const order = entry.seq ?? index;
        if (order > latestAttemptOrder) {
            latestAttempt = entry;
            latestAttemptOrder = order;
        }
    }
    if (latestAttempt !== undefined && !latestAttempt.ok) {
        return 'the latest work_checkpoint failed to record; retry it before the close';
    }
    // Every assumed decision is bound to the goal epoch it was authenticated
    // under, whatever the outcome or remedy shape of the checkpoint.
    const assumedDecisions = persistedDecisions(record).filter((decision) => decision.kind === 'assumed');
    const recordedDigest = typeof record.digest === 'string' ? record.digest : undefined;
    const recomputedDigest = checkpointRecordDigest(record);
    if (assumedDecisions.length > 0 &&
        (recordedDigest === undefined ||
            recomputedDigest === undefined ||
            recordedDigest !== recomputedDigest)) {
        return 'the checkpoint records an assumed decision whose contents do not match its write-time digest; write an amended work_checkpoint before the close';
    }
    if (recordedDigest !== undefined &&
        (recomputedDigest === undefined || recordedDigest !== recomputedDigest)) {
        return 'the checkpoint record contents do not match its write-time digest; write an amended work_checkpoint before the close';
    }
    if (assumedDecisions.length > 0) {
        const recordedEpoch = record.epoch;
        if (input.epoch === undefined ||
            recordedEpoch === undefined ||
            recordedEpoch.goalId !== input.epoch.goalId ||
            recordedEpoch.objectiveDigest !== input.epoch.objectiveDigest ||
            recordedEpoch.materialCounter !== input.epoch.materialCounter) {
            return 'the checkpoint records an assumed decision whose goal epoch no longer matches; write an amended work_checkpoint before the close';
        }
    }
    // The producer can fail to overwrite an older done record; the latest
    // validated arguments are the authoritative attempted outcome.
    const outcome = typeof rawArguments?.outcome === 'string'
        ? rawArguments.outcome
        : typeof record.outcome === 'string'
            ? record.outcome
            : '';
    // The record must be the latest host-observed write, whatever its outcome: a
    // failed overwrite must not leave an older done record authorizing the close.
    const latestObserved = input.observations
        .filter((entry) => entry.ok && entry.toolName === 'work_checkpoint')
        .reduce((last, entry) => (last === undefined || (entry.seq ?? 0) >= (last.seq ?? 0) ? entry : last), undefined);
    if (latestObserved !== undefined) {
        const observedDigest = typeof latestObserved.detail === 'string'
            ? /Decision digest ([a-f0-9]{64})/u.exec(latestObserved.detail)?.[1]
            : undefined;
        if (latestObserved.callId !== undefined &&
            (record.callId === undefined
                ? // A decision-bearing record must prove which call wrote it.
                    persistedDecisions(record).length > 0
                : record.callId !== latestObserved.callId ||
                    (observedDigest !== undefined && record.digest !== observedDigest))) {
            return 'the checkpoint records a stale checkpoint decision; the latest host-observed work_checkpoint does not match it, so call work_checkpoint again before the close';
        }
    }
    if (outcome !== 'continue') {
        // A done or satisfied plan is stale while any human answer lacks an
        // authenticated amendment written after that reply.
        const decisions = persistedDecisions(record);
        // One recorded answer covers only the questions it actually answered: an
        // `answered` entry for the ask call does not settle its siblings.
        const answersDecision = (reply) => {
            const answered = reply.questionIds ?? [];
            if (answered.length === 0) {
                return decisions.some((entry) => entry.askCallId === reply.askCallId && entry.kind === 'answered');
            }
            return answered.every((questionId) => decisions.some((entry) => entry.askCallId === reply.askCallId &&
                entry.id === questionId &&
                entry.kind === 'answered'));
        };
        const uncovered = (input.questionReplies ?? []).find((reply) => {
            if (!answersDecision(reply))
                return true;
            return input.checkpointOrder === undefined || reply.order > input.checkpointOrder;
        });
        if (!stale && uncovered !== undefined) {
            return `an answer to ask ${uncovered.askCallId} has no authenticated amendment; record one before the close`;
        }
        return stale
            ? 'the checkpoint is older than the configured step interval; call work_checkpoint again before the close'
            : undefined;
    }
    const workerVisible = input.workerVisible !== false;
    if (!stale && input.enforceParallel !== false && workerVisible) {
        const issue = checkpointLaneIssue(lanesSource, workspace, input.assignments ?? [], record, input.maxMessageChars);
        if (issue !== undefined)
            return issue;
    }
    const bottleneck = rawBottleneck ?? record.bottleneck;
    if (bottleneck === undefined) {
        return 'the checkpoint is a continue plan without a bottleneck; call work_checkpoint with lanes, a bottleneck, and its remedy before the close';
    }
    const id = typeof bottleneck.id === 'string' ? bottleneck.id.trim() : '';
    const owner = typeof bottleneck.owner === 'string' ? bottleneck.owner.trim() : '';
    const action = typeof bottleneck.action === 'string' ? bottleneck.action.trim() : '';
    if (id === '') {
        return 'the checkpoint bottleneck has no id; refresh work_checkpoint with a named bottleneck';
    }
    let decisionEscape = false;
    if (action === 'worker_start') {
        if (!taggedWorkerStart(later, input.checkpointId, id)) {
            return `execute the bottleneck remedy: start a tagged worker that names checkpoint "${input.checkpointId}" and bottleneck "${id}", or record a route change in a new work_checkpoint`;
        }
    }
    else if (action === 'lead_action') {
        // Only a live assignment holds a worker's scope; use the scope captured at
        // start, not a submitted checkpoint scope that may have changed.
        const workerScopes = (input.assignments ?? []).flatMap((assignment) => assignment.scope ?? []);
        const targetInsideWorker = (target) => {
            const targetParts = scopeParts(target, workspace);
            return workerScopes.some((scope) => {
                if (isResourceScope(scope))
                    return false;
                const parts = scopeParts(scope, workspace);
                if (parts.length === 0 ||
                    parts.length > targetParts.length + (parts.at(-1) === '**' ? 1 : 0)) {
                    return false;
                }
                return parts.every((part, index) => part === '**' || part === targetParts[index]);
            });
        };
        if (input.workerVisible !== false &&
            stringList(bottleneck.targets).some((target) => targetInsideWorker(target.trim()))) {
            return `bottleneck "${id}" is a lead_action whose target is inside a live worker lane; use worker_start or choose a target outside every worker scope`;
        }
        const workerOwned = owner !== 'lead' && workerVisible;
        if (workerOwned) {
            return `bottleneck "${id}" is owned by "${owner}"; use worker_start with a call carrying "${input.checkpointId}" and "${id}", or user_decision with ask_user_question; lead_action is refused when the bottleneck owner is not "lead"`;
        }
        const targets = stringList(bottleneck.targets).map((entry) => entry.trim());
        const matched = later.some((entry) => (entry.toolName === 'edit' || entry.toolName === 'write') &&
            [entry.arguments.path, entry.arguments.file_path].some((value) => typeof value === 'string' && targetMatches(targets, value, workspace)));
        if (!matched) {
            return `execute the bottleneck remedy: write one of the declared targets of bottleneck "${id}" before the close`;
        }
        // A final answer that arrived after the checkpoint needs its amendment even
        // when the lead action itself completed.
        const newer = (input.questionReplies ?? []).find((reply) => input.checkpointOrder !== undefined && reply.order > input.checkpointOrder);
        if (newer !== undefined) {
            return `an answer to ask ${newer.askCallId} arrived after the checkpoint; record an amended work_checkpoint naming it before the close`;
        }
    }
    else if (action === 'user_decision') {
        const decisions = persistedDecisions(record);
        const covered = (reply) => {
            const answered = reply.questionIds ?? [];
            if (answered.length === 0) {
                return decisions.some((decision) => decision.askCallId === reply.askCallId);
            }
            return answered.every((questionId) => decisions.some((decision) => decision.askCallId === reply.askCallId && decision.id === questionId));
        };
        const uncovered = (input.questionReplies ?? []).find((reply) => !covered(reply));
        if (uncovered !== undefined) {
            return `an answer to ask ${uncovered.askCallId} has no authenticated amendment; record one before the close`;
        }
        const decision = decisions.find((entry) => entry.id === id || entry.askCallId === id);
        let matched = decision;
        if (matched === undefined && Array.isArray(record.decisionKeys)) {
            const wanted = createHash('sha256').update(id).digest('hex').slice(0, 32);
            const index = record.decisionKeys.findIndex((entry) => isRecord(entry) && (entry.id === wanted || entry.askCallId === wanted));
            if (index >= 0)
                matched = decisions[index];
        }
        if (matched === undefined) {
            return `bottleneck "${id}" needs the authenticated answer or assumption recorded in an amended work_checkpoint; a dispatched or pending question alone does not satisfy it`;
        }
        if (matched.kind === 'assumed') {
            if (matched.reversible !== true) {
                return `bottleneck "${id}" records an assumed decision that is not reversible; record an authenticated answer or a reversible operational default`;
            }
            if (input.defaultOnPending !== true) {
                return `bottleneck "${id}" records an assumed decision while the effective defaultOnPending policy is not enabled; record the authenticated answer instead`;
            }
        }
        // The record must be the latest host-observed write, not an older file a failed overwrite left behind.
        const lastCheckpointCall = input.observations
            .filter((entry) => entry.ok && entry.toolName === 'work_checkpoint')
            .reduce((last, entry) => (last === undefined || (entry.seq ?? 0) >= (last.seq ?? 0) ? entry : last), undefined);
        if (lastCheckpointCall === undefined) {
            return `bottleneck "${id}" has no host-observed authenticated checkpoint; call work_checkpoint again before the close`;
        }
        const digest = typeof lastCheckpointCall.detail === 'string'
            ? /Decision digest ([a-f0-9]{64})/u.exec(lastCheckpointCall.detail)?.[1]
            : undefined;
        if (lastCheckpointCall.callId === undefined ||
            record.callId !== lastCheckpointCall.callId ||
            digest === undefined ||
            record.digest !== digest) {
            return `bottleneck "${id}" records a stale checkpoint decision; the latest host-observed work_checkpoint does not match the record, so call work_checkpoint again before the close`;
        }
        // The tool result proves the call; the persisted fields prove the decision the
        // close reads. A record edited after the write keeps the same digest only if
        // this recomputation matches both copies.
        const recomputed = checkpointRecordDigest(record);
        if (recomputed === undefined || record.digest !== recomputed || digest !== recomputed) {
            return `bottleneck "${id}" records decisions that do not match its write-time digest; call work_checkpoint again before the close`;
        }
        const order = input.checkpointOrder ?? lastCheckpointCall.seq;
        // Any answer after the checkpoint, even for a different question, needs an
        // amendment before the close can prove the decision set is current.
        const newerAnswer = (input.questionReplies ?? []).find((reply) => reply.askCallId !== matched.askCallId && order !== undefined && reply.order > order);
        if (newerAnswer !== undefined) {
            return `a newer answer to ask ${newerAnswer.askCallId} arrived after the checkpoint; record an amended work_checkpoint naming it before the close`;
        }
        if (matched.kind === 'assumed') {
            const superseded = (input.questionReplies ?? []).some((reply) => reply.askCallId === matched.askCallId && (order === undefined || reply.order > order));
            if (superseded) {
                return `a late answer to the question behind bottleneck "${id}" supersedes its assumed decision; record the answered decision in a new work_checkpoint`;
            }
        }
        else {
            const reply = (input.questionReplies ?? []).find((entry) => entry.askCallId === matched.askCallId);
            if (reply !== undefined && order !== undefined && reply.order >= order) {
                return `the answer recorded for bottleneck "${id}" arrived after the checkpoint; record the amended answered decision before the close`;
            }
        }
        decisionEscape = true;
    }
    else {
        return `bottleneck "${id}" has an unknown action "${action}"; use worker_start, lead_action, or user_decision`;
    }
    // A changed bottleneck has not been watched for the recorded time; the
    // model restates the same object on a successful call, which keeps its age.
    // Compare normalized fields so equivalent spellings are not a change.
    const amendedBottleneck = rawArguments?.bottleneck;
    const normalizeBottleneck = (value) => {
        const normalizedPath = (entry) => typeof entry === 'string' ? entry.replaceAll('\\', '/').replace(/\/+$/u, '') : entry;
        const sorted = (entry) => Array.isArray(entry) ? [...entry].map(normalizedPath).map(String).sort() : entry;
        return JSON.stringify({
            id: typeof value.id === 'string' ? value.id.trim() : value.id,
            action: value.action,
            owner: value.owner,
            blockingLanes: sorted(value.blockingLanes),
            targets: sorted(value.targets),
        });
    };
    const changedBottleneck = isRecord(amendedBottleneck) && isRecord(record.bottleneck)
        ? normalizeBottleneck(amendedBottleneck) !==
            normalizeBottleneck(record.bottleneck)
        : false;
    const age = changedBottleneck
        ? 0
        : typeof record.bottleneckAge === 'number'
            ? record.bottleneckAge
            : 0;
    if (age >= input.bottleneckAge && record.bottleneckChanged !== true && !decisionEscape) {
        return `bottleneck "${id}" survived ${String(age)} consecutive checkpoints; change the owner, the blocking lane, or record an authenticated user decision before the close`;
    }
    if (stale) {
        return 'the checkpoint is older than the configured step interval; call work_checkpoint again before the close';
    }
    return undefined;
}
/** The completion branch: applies only when the task list is fully checked. */
export function taskReviewCompletion(workspace, change, options = {}) {
    let markdown;
    try {
        markdown = readFileSync(join(workspace, 'openspec', 'changes', change, 'tasks.md'), 'utf8');
    }
    catch {
        return undefined;
    }
    if (/^\s*-\s*\[ \]\s+\d+(?:\.\d+)*\s+\S/mu.test(markdown))
        return undefined;
    const rule = reviewerBinding(workspace)?.taskRule ?? 'task-review';
    const coverage = taskReviewCoverage(workspace, change, rule, options);
    return {
        ok: coverage.ok,
        ...(coverage.gaps.length === 0
            ? {}
            : {
                text: `completion of change "${change}" requires a portable ${rule} PASS for every checked task: ${coverage.gaps.join('; ')}`,
            }),
    };
}
/** Read the retro checkpoint record's own fields; a missing record defers to the step evidence. */
export function readCheckpointRecord(workspace, checkpointPath) {
    try {
        const raw = JSON.parse(readFileSync(join(workspace, checkpointPath), 'utf8'));
        return isRecord(raw) ? raw : undefined;
    }
    catch {
        return undefined;
    }
}
/** The owned checkpoint remedy/age issue for a close, when a record exists. */
export function checkpointGateIssue(workspace, checkpointPath, observations, bottleneckAge, options = {}) {
    const record = readCheckpointRecord(workspace, checkpointPath);
    if (record === undefined)
        return undefined;
    const checkpoint = typeof record.checkpoint === 'string'
        ? record.checkpoint
        : '';
    const lastCheckpointCall = observations
        .filter((entry) => entry.ok && entry.toolName === 'work_checkpoint')
        .reduce((last, entry) => (last === undefined || (entry.seq ?? 0) >= (last.seq ?? 0) ? entry : last), undefined);
    const toolArguments = lastCheckpointCall?.arguments;
    const issue = checkpointCloseIssue({
        record,
        checkpointId: checkpoint,
        observations,
        bottleneckAge,
        ...options,
        workspace,
        ...(toolArguments === undefined ? {} : { checkpointArguments: toolArguments }),
        ...(lastCheckpointCall?.seq === undefined ? {} : { checkpointSeq: lastCheckpointCall.seq }),
    });
    return issue === undefined ? undefined : { text: issue };
}
