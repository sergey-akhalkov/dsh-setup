import { CHANGE_NAME } from './command-parse.js';
import { resolveOwnership } from './definitions.js';
import { collectEvidencePaths, describeEvidence, verifyEvidence, } from './evidence.js';
import { runHumanStep, runSubagentStep, runToolStep, } from './executors.js';
import { runDeferredStep } from './gates.js';
import { issueCompletionReceipt } from './receipts.js';
import { concentratedClassSuffix, concentratedClassText, concentratedFindingClasses, errorContractOf, isTerminalReviewError, passContractOf, reviewFreshRoundCommand, } from './review.js';
import { readUnitReviewRecord } from './review-restart.js';
import { MAX_TOOL_STEP_ATTEMPTS, setRunStatus, settleStep, writeRun, } from './runs.js';
import { checkedTaskIdsOf } from './tasks.js';
/**
 * Whether a failed review step already carries the unchanged terminal ERROR it
 * settled on. Reopening that step would discard its settlement and rewrite the
 * reason and timestamp for the same publication.
 */
async function unchangedTerminalError(run, step, input) {
    const contract = errorContractOf(step.evidence ?? { kind: 'declaration' });
    if (contract === undefined)
        return false;
    // The verification above and the record read must describe one publication.
    const existing = await verifyEvidence(contract, input.evidenceContext);
    if (!existing.ok)
        return false;
    const stored = run.steps.find((entry) => entry.id === step.id);
    if (stored?.evidence?.kind !== 'record' ||
        stored.evidence.path !== existing.evidence.path ||
        stored.evidence.digest !== existing.evidence.digest) {
        return false;
    }
    const name = input.evidenceContext.values.name;
    const taskId = input.evidenceContext.values.taskId;
    const record = typeof name === 'string'
        ? await readUnitReviewRecord(input.evidenceContext.workspace, input.definition, step, name, step.review?.scope === 'task' && typeof taskId === 'string' ? taskId : undefined)
        : undefined;
    if (record === undefined ||
        record.verdict !== 'ERROR' ||
        !isTerminalReviewError(record.failureClass) ||
        record.digest !== stored.evidence.digest) {
        return false;
    }
    if (stored.failureClass !== undefined &&
        record.failureClass !== undefined &&
        record.failureClass !== stored.failureClass) {
        return false;
    }
    const findings = Array.isArray(record.findings)
        ? record.findings
        : [];
    const classes = concentratedClassText(concentratedFindingClasses(findings)) ?? '';
    return (stored.settlement?.verdict === 'ERROR' &&
        stored.settlement.findings === findings.length &&
        stored.settlement.classes === classes);
}
/** The first step that is not done, with its state; failed steps stop the walk. */
function firstPending(run, definition) {
    for (const step of definition.steps) {
        const state = run.steps.find((entry) => entry.id === step.id)?.state;
        if (state !== 'done')
            return { step, state: state ?? 'missing' };
    }
    return undefined;
}
/** The persisted branch successor when it is still pending, else definition order. */
function selectedPending(run, definition) {
    const pendingState = (stepId) => {
        const state = run.steps.find((entry) => entry.id === stepId)?.state;
        return state === 'open' || state === 'blocked' ? state : undefined;
    };
    const branch = Array.isArray(run.branchPath)
        ? run.branchPath.find((stepId) => pendingState(stepId) !== undefined)
        : undefined;
    const successor = branch ??
        (run.nextStep !== undefined && pendingState(run.nextStep) !== undefined
            ? run.nextStep
            : undefined);
    if (successor !== undefined) {
        const step = definition.steps.find((entry) => entry.id === successor);
        const state = pendingState(successor);
        if (step !== undefined && state !== undefined)
            return { step, state };
    }
    return firstPending(run, definition);
}
function waitingFor(step, context) {
    return {
        stepId: step.id,
        title: step.title,
        contract: step.evidence === undefined ? 'none' : describeEvidence(step.evidence, context),
        paths: step.evidence === undefined ? [] : collectEvidencePaths(step.evidence, context),
    };
}
/** The bounded reason for a task-review dispatch that exhausted its attempts. */
function dispatchExhaustedReason(run, stepId) {
    const failed = run.steps.find((entry) => entry.id === stepId);
    const attempts = failed?.attempts ?? 0;
    return `the review dispatch failed ${String(attempts)} time(s); resume or cancel the run${failed?.reason === undefined ? '' : ` (${failed.reason.slice(0, 160)})`}`;
}
/**
 * Advance the intake as far as the currently verified evidence allows. It never
 * marks a step done from text; a missing artifact or a non-zero check stops the
 * walk with the step open and names the contract and paths.
 */
export async function advanceIntake(input) {
    const at = input.now ?? Date.now();
    let run = input.run;
    const resolved = resolveOwnership(input.definition, input.installedLegacy, input.enabledLegacy);
    // A review ERROR settles its step as failed so the close is allowed; the next
    // advance retries the review once, never twice in the same close.
    let reviewRetried = false;
    for (let guard = 0; guard < input.definition.steps.length + 1; guard += 1) {
        const pending = selectedPending(run, input.definition);
        // Only a fully done definition completes; a failed or cancelled step stops
        // the walk instead of being skipped.
        if (pending === undefined) {
            // A review step marked done must still hold its declared current
            // evidence: a stale PASS reopens it, so the next close re-runs the review
            // instead of completing the run on it. (A matching ERROR never completes
            // the step at all; it stays failed and is retried above.) A completed run
            // is terminal and is never reopened.
            let staleReview = false;
            if (run.status !== 'completed') {
                for (const reviewStep of input.definition.steps) {
                    if (reviewStep.executor !== 'review')
                        continue;
                    if (run.steps.find((entry) => entry.id === reviewStep.id)?.state !== 'done')
                        continue;
                    const check = await verifyEvidence(reviewStep.evidence ?? { kind: 'declaration' }, {
                        ...input.evidenceContext,
                    });
                    if (check.ok)
                        continue;
                    const reason = `the review evidence is no longer current: ${check.failure.detail.slice(0, 160)}`;
                    run = {
                        ...run,
                        updatedAt: at,
                        steps: run.steps.map((entry) => entry.id === reviewStep.id
                            ? { ...entry, state: 'open', evidence: undefined, reason }
                            : entry),
                    };
                    staleReview = true;
                    break;
                }
            }
            if (staleReview)
                continue;
            const completedRun = run.status === 'completed' ? run : setRunStatus(run, 'completed', at);
            if (input.auth !== undefined && input.definition.id === 'change-intake') {
                const name = run.context.name;
                const digest = run.steps.find((entry) => entry.id === 'spec-review')?.evidence?.digest;
                if (typeof name === 'string' && CHANGE_NAME.test(name) && typeof digest === 'string') {
                    if (input.completeRun !== undefined) {
                        const settled = await input.completeRun(completedRun, digest);
                        return { ...settled, completed: settled.run.status === 'completed' };
                    }
                    try {
                        if (completedRun !== run) {
                            await writeRun(input.evidenceContext.workspace, completedRun, input.auth);
                        }
                        await issueCompletionReceipt(input.evidenceContext.workspace, completedRun.id, digest, input.auth, at);
                        return { run: completedRun, completed: true };
                    }
                    catch (error) {
                        return {
                            run: completedRun,
                            completed: true,
                            receiptError: error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200),
                        };
                    }
                }
            }
            return { run: completedRun, completed: true };
        }
        // A task-review obligation whose checked task disappeared is superseded
        // before any step runs, including a run already waiting at await-review. A
        // section run is superseded only when one of its covered ids moved away.
        if (input.definition.id === 'task-review') {
            const name = run.context.name;
            const taskId = run.context.taskId;
            const section = typeof run.context.section === 'string' ? run.context.section : undefined;
            const sectionTaskIds = Array.isArray(run.context.taskIds)
                ? run.context.taskIds.filter((entry) => typeof entry === 'string')
                : [];
            if (typeof name === 'string' && section !== undefined) {
                const checked = checkedTaskIdsOf(input.evidenceContext.workspace, name);
                const missing = sectionTaskIds.filter((id) => checked?.includes(id) !== true);
                if (checked === undefined || missing.length > 0) {
                    const reason = checked === undefined
                        ? `openspec/changes/${name}/tasks.md is unreadable; the run is superseded`
                        : `section "${section}" no longer covers checked task ${missing.join(', ')} in openspec/changes/${name}/tasks.md; the run is superseded`;
                    return {
                        run: setRunStatus(settleStep(run, pending.step.id, 'cancelled', { at, reason }), 'cancelled', at, reason),
                        completed: false,
                    };
                }
            }
            else if (typeof name === 'string' && typeof taskId === 'string') {
                const checked = checkedTaskIdsOf(input.evidenceContext.workspace, name);
                if (checked === undefined || !checked.includes(taskId)) {
                    const reason = checked === undefined
                        ? `openspec/changes/${name}/tasks.md is unreadable; the run is superseded`
                        : `the checked task ${taskId} is no longer present in openspec/changes/${name}/tasks.md; the run is superseded`;
                    return {
                        run: setRunStatus(settleStep(run, pending.step.id, 'cancelled', { at, reason }), 'cancelled', at, reason),
                        completed: false,
                    };
                }
            }
        }
        if (pending.state === 'failed' &&
            pending.step.executor === 'tool' &&
            input.definition.id === 'task-review') {
            const failed = run.steps.find((entry) => entry.id === pending.step.id);
            const attempts = failed?.attempts ?? 0;
            // After the bounded attempts the dispatch is terminal: the run stops
            // driving the close and resume/cancel is the documented recovery.
            if (attempts >= MAX_TOOL_STEP_ATTEMPTS) {
                return {
                    run: setRunStatus(run, 'failed', at, dispatchExhaustedReason(run, pending.step.id)),
                    completed: false,
                };
            }
            // A rejected dispatch stays retryable: reset the tool step so the next
            // close dispatches it again instead of closing without the obligation.
            run = {
                ...run,
                steps: run.steps.map((entry) => entry.id === pending.step.id
                    ? { ...entry, state: 'open', evidence: undefined, reason: undefined }
                    : entry),
            };
        }
        else if (pending.state === 'failed' && pending.step.executor === 'review' && !reviewRetried) {
            // A failed review step is provisional: the close was allowed, nothing
            // approved or completed, and this advance retries the review exactly once.
            // An unchanged terminal ERROR is already settled: keep its failed state,
            // reason, and timestamp instead of reopening it only to re-settle.
            reviewRetried = true;
            if (await unchangedTerminalError(run, pending.step, input)) {
                return {
                    run,
                    completed: false,
                    waiting: waitingFor(pending.step, input.evidenceContext),
                };
            }
            run = settleStep(run, pending.step.id, 'open', { at });
        }
        else if (pending.state === 'failed' ||
            pending.state === 'cancelled' ||
            pending.state === 'missing') {
            return { run, completed: false };
        }
        const step = pending.step;
        const ownership = resolved.steps.find((entry) => entry.id === step.id)?.ownership ?? 'own';
        if (ownership === 'defer') {
            if (input.readRecord === undefined) {
                return {
                    run: setRunStatus(run, 'blocked', at),
                    completed: false,
                    waiting: waitingFor(step, input.evidenceContext),
                };
            }
            const deferred = await runDeferredStep({
                run,
                definition: input.definition,
                stepId: step.id,
                installedLegacy: input.installedLegacy,
                ...(input.enabledLegacy === undefined ? {} : { enabledLegacy: input.enabledLegacy }),
                readRecord: (deferredStep) => input.readRecord?.(deferredStep) ??
                    Promise.resolve({
                        ok: false,
                        failure: { reason: 'unsupported', detail: 'no deferred record reader' },
                    }),
                now: at,
            });
            run = deferred.run;
            if (run.steps.find((entry) => entry.id === step.id)?.state !== 'done') {
                return { run, completed: false, waiting: waitingFor(step, input.evidenceContext) };
            }
            continue;
        }
        if (step.executor === 'main') {
            const check = await verifyEvidence(step.evidence ?? { kind: 'declaration' }, input.evidenceContext);
            if (!check.ok)
                return { run, completed: false, waiting: waitingFor(step, input.evidenceContext) };
            run = settleStep(run, step.id, 'done', { at, evidence: check.evidence });
            continue;
        }
        if (step.executor === 'tool') {
            const current = run.steps.find((entry) => entry.id === step.id);
            // Task-review: a matching PASS/ERROR record settles the start step
            // without starting another review.
            if (input.definition.id === 'task-review' && step.id === 'start-review') {
                const name = run.context.name;
                const taskId = run.context.taskId;
                if (typeof name === 'string' && typeof taskId === 'string') {
                    const reviewStep = input.definition.steps.find((entry) => entry.id === 'await-review');
                    if (reviewStep?.evidence !== undefined) {
                        const reused = await verifyEvidence(reviewStep.evidence, input.evidenceContext);
                        if (reused.ok) {
                            run = settleStep(run, step.id, 'done', { at, evidence: reused.evidence });
                            continue;
                        }
                    }
                }
            }
            // A dispatch already happened when the step still carries its tool
            // evidence; the missing file is rechecked without dispatching again.
            const alreadyDispatched = current?.state === 'done' || current?.evidence?.kind === 'tool';
            if (!alreadyDispatched) {
                if (input.toolRunner === undefined) {
                    return {
                        run: setRunStatus(run, 'blocked', at),
                        completed: false,
                        waiting: waitingFor(step, input.evidenceContext),
                    };
                }
                run = await runToolStep({
                    run,
                    definition: input.definition,
                    step,
                    runner: input.toolRunner,
                    owned: input.owned,
                    evidenceContext: input.evidenceContext,
                    now: at,
                    ...(input.signal === undefined ? {} : { signal: input.signal }),
                });
                if (run.steps.find((entry) => entry.id === step.id)?.state !== 'done') {
                    // A failed dispatch is a blocking obligation only for the owned
                    // review retry; other workflows keep their terminal failure.
                    if (input.definition.id !== 'task-review') {
                        return { run, completed: false, waiting: waitingFor(step, input.evidenceContext) };
                    }
                    const failed = run.steps.find((entry) => entry.id === step.id);
                    const attempts = failed?.attempts ?? 0;
                    return {
                        // The third failure is terminal immediately; no extra advance is
                        // needed to stop the dispatch-specific refusal.
                        run: attempts >= MAX_TOOL_STEP_ATTEMPTS
                            ? setRunStatus(run, 'failed', at, dispatchExhaustedReason(run, step.id))
                            : setRunStatus(run, 'blocked', at),
                        completed: false,
                        waiting: waitingFor(step, input.evidenceContext),
                    };
                }
            }
            const check = await verifyEvidence(step.evidence ?? { kind: 'declaration' }, input.evidenceContext);
            if (!check.ok) {
                // The owned call alone is not the contract: keep the step open with
                // its dispatch evidence so the next advance rechecks the missing file.
                const dispatched = run.steps.find((entry) => entry.id === step.id)?.evidence;
                return {
                    run: setRunStatus(dispatched === undefined
                        ? run
                        : settleStep(run, step.id, 'open', { at, evidence: dispatched }), 'blocked', at),
                    completed: false,
                    waiting: waitingFor(step, input.evidenceContext),
                };
            }
            run = settleStep(run, step.id, 'done', { at, evidence: check.evidence });
            continue;
        }
        if (step.executor === 'subagent') {
            if (input.subagentRunner === undefined) {
                return {
                    run: setRunStatus(run, 'blocked', at),
                    completed: false,
                    waiting: waitingFor(step, input.evidenceContext),
                };
            }
            run = await runSubagentStep({
                run,
                definition: input.definition,
                step,
                runner: input.subagentRunner,
                evidenceContext: input.evidenceContext,
                now: at,
                ...(input.signal === undefined ? {} : { signal: input.signal }),
            });
            if (run.steps.find((entry) => entry.id === step.id)?.state !== 'done') {
                return { run, completed: false, waiting: waitingFor(step, input.evidenceContext) };
            }
            continue;
        }
        if (step.executor === 'human') {
            if (input.questions === undefined) {
                return {
                    run: setRunStatus(run, 'blocked', at),
                    completed: false,
                    waiting: waitingFor(step, input.evidenceContext),
                };
            }
            run = await runHumanStep({
                run,
                step,
                questions: input.questions,
                evidenceContext: input.evidenceContext,
                now: at,
            });
            if (run.steps.find((entry) => entry.id === step.id)?.state !== 'done') {
                return { run, completed: false, waiting: waitingFor(step, input.evidenceContext) };
            }
            continue;
        }
        if (step.executor === 'review') {
            const stepContext = { ...input.evidenceContext };
            const declared = step.evidence ?? { kind: 'declaration' };
            // Only a PASS record settles a review step from stored evidence: the
            // declared PASS|ERROR contract must not settle a fresh round from a
            // predecessor's ERROR, or every run would consume it without a reviewer.
            // The live round replaces the stored ERROR instead.
            const existing = await verifyEvidence(passContractOf(declared) ?? declared, stepContext);
            if (existing.ok) {
                run = settleStep(run, step.id, 'done', { at, evidence: existing.evidence });
                continue;
            }
            // A task-scope step that already settled on this ERROR keeps the
            // retry/settle path: the failure stays visible, the close is allowed, and
            // the next advance retries the review. A fresh step never consumes a
            // predecessor's ERROR; it falls through and starts a reviewer.
            const errorContract = step.review?.scope === 'task' ? errorContractOf(declared) : undefined;
            const existingError = errorContract === undefined ? undefined : await verifyEvidence(errorContract, stepContext);
            const previous = run.steps.find((entry) => entry.id === step.id)?.evidence;
            if (existingError?.ok === true &&
                previous?.kind === 'record' &&
                previous.path === existingError.evidence.path &&
                previous.digest === existingError.evidence.digest) {
                const change = typeof stepContext.values.name === 'string' ? stepContext.values.name : undefined;
                const recordId = typeof stepContext.values.taskId === 'string' ? stepContext.values.taskId : undefined;
                const section = typeof stepContext.values.section === 'string' ? stepContext.values.section : undefined;
                const record = change === undefined
                    ? undefined
                    : await readUnitReviewRecord(stepContext.workspace, input.definition, step, change, recordId);
                // The verification above and this read must describe one publication;
                // a successor with a different failure class is left to the review
                // step, which verifies the current record itself.
                const existingStep = run.steps.find((entry) => entry.id === step.id);
                if (record !== undefined &&
                    record.verdict === 'ERROR' &&
                    record.digest === existingError.evidence.digest &&
                    (existingStep?.failureClass === undefined ||
                        record.failureClass === undefined ||
                        record.failureClass === existingStep.failureClass)) {
                    // Retry eligibility is a fact of the failure class and the step
                    // state: a start, transport, or discarded-input ERROR carries no
                    // verdict, so the review is retried before any finding is rendered.
                    // The finding classes only shape the terminal ERROR's text.
                    if (isTerminalReviewError(record.failureClass)) {
                        const recordFindings = Array.isArray(record.findings)
                            ? record.findings
                            : [];
                        const classText = concentratedClassText(concentratedFindingClasses(recordFindings)) ?? '';
                        const signature = {
                            verdict: 'ERROR',
                            findings: recordFindings.length,
                            classes: classText,
                        };
                        const currentSettlement = existingStep?.settlement;
                        const sameSettlement = currentSettlement?.verdict === signature.verdict &&
                            currentSettlement.findings === signature.findings &&
                            currentSettlement.classes === signature.classes;
                        // An unchanged settlement keeps its reason and timestamp, even when
                        // another formatter produced the first text. Both provisional
                        // `failed` and surfaced `blocked` steps are settled states.
                        if ((existingStep?.state === 'blocked' || existingStep?.state === 'failed') &&
                            sameSettlement) {
                            return { run, completed: false, waiting: waitingFor(step, stepContext) };
                        }
                        const failureClass = typeof record.failureClass === 'string' ? ` (${record.failureClass})` : '';
                        const detail = typeof record.error === 'string' ? `: ${record.error.slice(0, 160)}` : '';
                        const remedy = change === undefined
                            ? 'start a fresh round'
                            : reviewFreshRoundCommand({
                                definition: input.definition,
                                run,
                                change,
                                ...(section === undefined ? {} : { section }),
                                ...(recordId === undefined ? {} : { taskId: recordId }),
                            });
                        const reason = `the current review record is an ERROR${failureClass} at digest ${record.digest} (record ${existingError.evidence.path})${detail}${concentratedClassSuffix(recordFindings)}; ${remedy}; the step stays incomplete without approval or completion, the close is allowed with the failure visible, and no automatic retry starts at this digest`;
                        const evidence = {
                            kind: 'record',
                            path: existingError.evidence.path,
                            digest: existingError.evidence.digest,
                        };
                        run = settleStep(run, step.id, 'blocked', {
                            at,
                            reason,
                            evidence,
                            settlement: signature,
                            ...(typeof record.failureClass === 'string'
                                ? { failureClass: record.failureClass }
                                : {}),
                        });
                        return { run, completed: false, waiting: waitingFor(step, stepContext) };
                    }
                    // A retryable ERROR falls through to the review executor: the next
                    // advance starts one round, exactly as a fresh step would.
                }
            }
            if (input.reviewStep === undefined) {
                return {
                    run: setRunStatus(run, 'blocked', at),
                    completed: false,
                    waiting: waitingFor(step, stepContext),
                };
            }
            const reviewed = await input.reviewStep({
                run,
                definition: input.definition,
                step,
                context: stepContext,
            });
            if (reviewed === undefined) {
                return {
                    run: setRunStatus(run, 'blocked', at),
                    completed: false,
                    waiting: waitingFor(step, stepContext),
                };
            }
            run = reviewed;
            if (run.steps.find((entry) => entry.id === step.id)?.state !== 'done') {
                return { run, completed: false, waiting: waitingFor(step, stepContext) };
            }
            continue;
        }
        return { run: setRunStatus(run, 'failed', at), completed: false };
    }
    return {
        run: setRunStatus(run, 'failed', at),
        completed: false,
    };
}
