/**
 * Actionable questions: the `prepend` answerer that races the GUI, ordinary and
 * multi-select button forms, the numbered batch reply, durable pending metadata,
 * late answers after a restart, and a copy identity that makes late or
 * superseded replies inert.
 */
import { OUTCOME } from './outcome.js';
import { actionableBudgetFits, actionMarker, fitActionableText, fitSettlementText, parseNumberedReply, } from './router.js';
import { MAX_QUESTIONS, } from './state.js';
import { isAskTimedOut, NO_PROVIDER } from './surfaces.js';
import { TelegramError } from './telegram-client.js';
import { TopicCreationFailedError } from './topics.js';
/** A late answer that could not be delivered yet; its journal entry must stay staged. */
export class QuestionAnswerDeferredError extends Error {
    name = 'QuestionAnswerDeferredError';
}
const MAX_FORM_CHARS = 3600;
const MAX_FORM_OPTIONS = 30;
/** Internal expiry signal: settle with NO_PROVIDER or a settled GUI result. */
const QUESTION_EXPIRED = new Error('question expired');
/** Foreground timeout marker: keep the record open and release our waiter. */
const QUESTION_TIMED_OUT = new Error('question foreground timed out');
/** The bridge unloaded while the GUI answerer is still alive. */
const QUESTION_STOPPED = new Error('question bridge stopped');
/** Serialize one model question for persistence and rendering. */
export function serializeQuestion(question) {
    const intent = question.intent;
    const detail = question.detail ?? (intent?.kind === 'approval' ? intent.display?.detail?.en : undefined);
    return {
        id: question.id,
        question: question.question,
        ...(detail === undefined ? {} : { detail }),
        ...(question.header === undefined ? {} : { header: question.header }),
        options: (question.options ?? []).map((option) => ({
            label: option.label,
            ...(option.description === undefined ? {} : { description: option.description }),
        })),
        multiSelect: question.multiSelect === true,
        ...(intent === undefined ? {} : { intentKind: intent.kind }),
    };
}
function optionCount(record) {
    return record.questions.reduce((total, question) => total + question.options.length, 0);
}
function formTextBudget(maxChars) {
    // Reserve room for a part header, a keyboard marker, and line overhead.
    return Math.max(16, Math.min(MAX_FORM_CHARS, maxChars) - 40);
}
/** Whether the form must use the numbered reply instead of inline buttons. */
export function formNeedsSplit(record, maxChars = MAX_FORM_CHARS) {
    const cap = Math.min(MAX_FORM_CHARS, maxChars);
    if (optionCount(record) > MAX_FORM_OPTIONS)
        return true;
    // Measure the serialized button form (including its marker) instead of a
    // character estimate, so a short single question keeps its option buttons.
    const buttonForm = renderButtonForm(record);
    return [...buttonForm.text].length > cap;
}
function markerLine(record) {
    return actionMarker(record.callRef, record.copyId);
}
/** Render the actionable form: buttons normally, stable numbered parts when oversized. */
export function renderQuestionParts(record, maxChars = MAX_FORM_CHARS) {
    if (formNeedsSplit(record, maxChars))
        return renderNumberedParts(record, maxChars);
    return [renderButtonForm(record)];
}
function renderButtonForm(record) {
    const single = record.questions.length === 1;
    const lines = [];
    const keyboard = [];
    record.questions.forEach((question, questionIndex) => {
        const prefix = single ? '' : `${String(questionIndex + 1)}. `;
        lines.push(`${prefix}${question.question}`);
        if (question.detail !== undefined)
            lines.push(question.detail);
        if (question.intentKind === 'approval') {
            lines.push('This is an approval request. Review the scope detail above; free text is refused.');
        }
        const row = [];
        question.options.forEach((option, optionIndex) => {
            lines.push(`${single ? String(optionIndex + 1) : `${String(questionIndex + 1)}.${String(optionIndex + 1)}`}. ${option.label}`);
            const selected = record.selections[questionIndex]?.includes(option.label) === true;
            row.push({
                text: `${selected ? '✅ ' : ''}${option.label}`.slice(0, 60),
                callback_data: `q:${record.callRef}:${record.copyId}:${String(questionIndex)}:${String(optionIndex)}`,
            });
        });
        if (row.length > 0)
            keyboard.push(row);
    });
    if (!single || record.questions[0]?.multiSelect === true) {
        keyboard.push([
            {
                text: 'Готово',
                callback_data: `d:${record.callRef}:${record.copyId}`,
            },
        ]);
    }
    const intro = record.questions.length > 1 ? '❓ Questions\n\n' : '❓ ';
    return { text: `${intro}${lines.join('\n')}\n\n${markerLine(record)}`, keyboard };
}
function renderNumberedParts(record, maxChars) {
    const parts = [];
    const budget = formTextBudget(maxChars);
    let current = [];
    const flush = () => {
        if (current.length === 0)
            return;
        parts.push({ text: current.join('\n') });
        current = [];
    };
    // Split oversized scope lines against the configured cap, never truncate them:
    // the final condition must reach Telegram before its grant buttons appear.
    const chunkSize = Math.max(8, budget - 16);
    const push = (line) => {
        const characters = [...line];
        if (characters.length <= chunkSize) {
            if ([...current.join('\n'), line].join('\n').length > budget)
                flush();
            current.push(line);
            return;
        }
        for (let offset = 0; offset < characters.length; offset += chunkSize) {
            const chunk = characters.slice(offset, offset + chunkSize).join('');
            if ([...current.join('\n'), chunk].join('\n').length > budget)
                flush();
            current.push(chunk);
        }
    };
    push('❓ Questions — reply with one numbered line per question');
    record.questions.forEach((question, questionIndex) => {
        push(`${String(questionIndex + 1)}. ${question.question}`);
        if (question.detail !== undefined)
            push(question.detail);
        question.options.forEach((option, optionIndex) => {
            push(`   ${String(questionIndex + 1)}.${String(optionIndex + 1)} ${option.label}`);
        });
        push(`Reply: ${String(questionIndex + 1)}. <option label or custom answer>`);
    });
    push(record.questions.some((question) => question.intentKind === 'approval')
        ? 'Review every scope part, then press Allow or Reject on the final part.'
        : 'Reply with the numbered form only.');
    flush();
    const marker = markerLine(record);
    const rendered = parts.map((part, index) => ({
        text: `${parts.length > 1 ? `Part ${String(index + 1)}/${String(parts.length)}\n\n` : ''}${part.text}\n${marker}`,
    }));
    // An oversized approval scope still ends with its declared buttons on the current copy.
    const buttons = approvalButtons(record);
    const last = rendered[rendered.length - 1];
    if (buttons.length === 0 || last === undefined)
        return rendered;
    return [...rendered.slice(0, -1), { text: last.text, keyboard: buttons }];
}
/** Approval-intent option buttons, in question/option order. */
function approvalButtons(record) {
    const rows = [];
    record.questions.forEach((question, questionIndex) => {
        if (question.intentKind !== 'approval')
            return;
        const row = [];
        question.options.forEach((option, optionIndex) => {
            row.push({
                text: option.label.slice(0, 60),
                callback_data: `q:${record.callRef}:${record.copyId}:${String(questionIndex)}:${String(optionIndex)}`,
            });
        });
        if (row.length > 0)
            rows.push(row);
    });
    return rows;
}
/** Question answerer and pending-message manager. */
export class QuestionBroker {
    options;
    pending = new Map();
    /** Settlement text waiting for the part that carries the keyboard to land. */
    deferredSettlements = new Map();
    claimSeq = 0;
    now;
    sleep;
    generateId;
    constructor(options) {
        this.options = options;
        this.now = options.now ?? Date.now;
        this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
        this.generateId =
            options.newId ??
                ((length) => {
                    const alphabet = '0123456789abcdef';
                    let value = '';
                    for (let index = 0; index < length; index += 1) {
                        value += alphabet[Math.floor(Math.random() * alphabet.length)];
                    }
                    return value;
                });
    }
    /**
     * Waterfall listener: start the downstream answerer independently, offer the
     * call in the session topic, and settle with whichever substantive answer
     * arrives first.
     */
    onRequest(request, next) {
        let downstream;
        try {
            downstream = next();
        }
        catch (error) {
            // A synchronous downstream throw is still an observed rejection: Telegram
            // keeps offering the call instead of failing the whole listener.
            downstream = Promise.reject(error);
        }
        // Observe immediately: an early abort must not leave next()'s rejection unhandled.
        void downstream.catch(() => undefined);
        if (!this.options.isEligible() || request.agent === undefined)
            return downstream;
        return this.offer(request, downstream);
    }
    /** Mark persisted open questions expired once their TTL has passed at startup. */
    reconcileExpiry() {
        const now = this.now();
        for (const record of Object.values(this.options.state.state.questions)) {
            if (record.state !== 'open')
                continue;
            if (now - record.createdAt <= this.options.questionTtlMs)
                continue;
            this.expire(record.callRef);
        }
    }
    /** Handle one option press; only the current copy answers. */
    async handleCallback(callbackQueryId, callRef, copyId, questionIndex, optionIndex, sourceMessageId) {
        const acknowledge = () => this.options.client
            .answerCallbackQuery(callbackQueryId)
            .then(() => undefined)
            .catch(() => undefined);
        const record = this.options.state.state.questions[callRef];
        if (record === undefined) {
            await acknowledge();
            await this.noticeById(callRef, OUTCOME.questionClosed);
            return;
        }
        if (record.copyId !== copyId) {
            await acknowledge();
            await this.notice(record.threadId, OUTCOME.questionSuperseded);
            return;
        }
        if (this.options.state.state.callbackReceipts.includes(callbackQueryId)) {
            // A replayed callback must not toggle a saved selection a second time.
            await acknowledge();
            return;
        }
        if (record.state !== 'open') {
            await acknowledge();
            await this.notice(record.threadId, OUTCOME.questionClosed);
            return;
        }
        if (this.isExpired(record)) {
            this.expire(record.callRef);
            await acknowledge();
            await this.notice(record.threadId, OUTCOME.questionExpired);
            return;
        }
        this.adoptSourceMessage(record, sourceMessageId);
        const question = record.questions[questionIndex];
        const option = question?.options[optionIndex];
        if (question === undefined || option === undefined) {
            await acknowledge();
            await this.notice(record.threadId, 'That option is not part of this question.');
            return;
        }
        const single = record.questions.length === 1;
        if (question.intentKind === 'approval') {
            if (single) {
                // Claim the decision before the acknowledgement can be held open.
                const resolving = this.resolve(record, selectedBatch(record.questions, questionIndex, option.label));
                await acknowledge();
                await resolving;
                return;
            }
            // A batch approval press must not submit empty sibling answers.
            record.selections[questionIndex] = [option.label];
            const complete = record.questions.every((_item, index) => (record.selections[index]?.length ?? 0) > 0);
            if (complete) {
                const resolving = this.resolve(record, {
                    answers: record.questions.map((item, index) => ({
                        id: item.id,
                        selected: record.selections[index] ?? [],
                    })),
                });
                await acknowledge();
                await resolving;
                return;
            }
            record.updatedAt = this.now();
            this.options.state.save((state) => {
                state.callbackReceipts.push(callbackQueryId);
            });
            await acknowledge();
            await this.editForm(record);
            return;
        }
        if (single && question.multiSelect !== true) {
            const resolving = this.resolve(record, selectedBatch(record.questions, questionIndex, option.label));
            await acknowledge();
            await resolving;
            return;
        }
        record.selections[questionIndex] =
            question.multiSelect === true
                ? toggle(record.selections[questionIndex] ?? [], option.label)
                : [option.label];
        record.updatedAt = this.now();
        this.options.state.save((state) => {
            // Persist the processed callback with its selection change atomically.
            state.callbackReceipts.push(callbackQueryId);
        });
        await acknowledge();
        await this.editForm(record);
    }
    /** Handle the Done press for a multi-select or multi-question batch. */
    async handleDone(callbackQueryId, callRef, copyId, sourceMessageId) {
        const acknowledge = () => this.options.client
            .answerCallbackQuery(callbackQueryId)
            .then(() => undefined)
            .catch(() => undefined);
        const record = this.options.state.state.questions[callRef];
        if (record === undefined) {
            await acknowledge();
            await this.noticeById(callRef, OUTCOME.questionClosed);
            return;
        }
        if (record.copyId !== copyId) {
            await acknowledge();
            await this.notice(record.threadId, OUTCOME.questionSuperseded);
            return;
        }
        if (this.options.state.state.callbackReceipts.includes(callbackQueryId)) {
            // A replayed callback must not toggle a saved selection a second time.
            await acknowledge();
            return;
        }
        if (record.state !== 'open') {
            await acknowledge();
            await this.notice(record.threadId, OUTCOME.questionClosed);
            return;
        }
        if (this.isExpired(record)) {
            this.expire(record.callRef);
            await acknowledge();
            await this.notice(record.threadId, OUTCOME.questionExpired);
            return;
        }
        this.adoptSourceMessage(record, sourceMessageId);
        const missing = record.questions
            .map((_question, index) => ((record.selections[index]?.length ?? 0) === 0 ? index + 1 : 0))
            .filter((index) => index > 0);
        if (missing.length > 0) {
            await acknowledge();
            await this.notice(record.threadId, `${OUTCOME.batchIncomplete} Missing question ${missing.join(', ')}.`);
            return;
        }
        // Claim the complete batch before the acknowledgement can be held open.
        const resolving = this.resolve(record, {
            answers: record.questions.map((question, index) => ({
                id: question.id,
                selected: record.selections[index] ?? [],
            })),
        });
        await acknowledge();
        await resolving;
    }
    /** Handle a text reply to an actionable message; never returns an ordinary prompt. */
    async handleReply(callRef, copyId, text, sourceMessageId) {
        const record = this.options.state.state.questions[callRef];
        if (record === undefined) {
            await this.noticeById(callRef, OUTCOME.questionClosed);
            return;
        }
        if (record.copyId !== copyId) {
            await this.notice(record.threadId, OUTCOME.questionSuperseded);
            return;
        }
        if (record.state !== 'open') {
            await this.notice(record.threadId, OUTCOME.questionClosed);
            return;
        }
        // A lost send response leaves messageId null; the verified quote identifies it.
        if (sourceMessageId !== undefined)
            this.adoptSourceMessage(record, sourceMessageId);
        // A timely answer already staged for retry keeps the record answerable past TTL.
        if (this.isExpired(record) && record.replyPending !== true) {
            this.expire(record.callRef);
            await this.notice(record.threadId, OUTCOME.questionExpired);
            return;
        }
        if (record.questions.some((question) => question.intentKind === 'approval')) {
            await this.notice(record.threadId, OUTCOME.refusalNeedsDetail);
            return;
        }
        if (record.questions.length === 1) {
            const question = record.questions[0];
            if (question === undefined)
                return;
            // Only a form shown with numbered instructions interprets numbering; an
            // ordinary single question keeps a literal "1. ..." custom answer.
            if (!formNeedsSplit(record, this.options.maxTextChars)) {
                await this.resolveReply(record, {
                    answers: [{ id: question.id, selected: [], custom: text.trim() }],
                });
                return;
            }
            const numbered = parseNumberedReply(text, 1);
            const entry = numbered?.[0];
            await this.resolveReply(record, {
                answers: [
                    entry === undefined
                        ? { id: question.id, selected: [], custom: text.trim() }
                        : { id: question.id, ...selectionOf(question, entry.value) },
                ],
            });
            return;
        }
        const numbered = parseNumberedReply(text, record.questions.length);
        if (numbered === undefined) {
            await this.notice(record.threadId, `${OUTCOME.numberedForm} ${OUTCOME.numberedFormMissing}`);
            return;
        }
        const answers = numbered.map((entry) => {
            const question = record.questions[entry.index - 1];
            if (question === undefined)
                return { id: String(entry.index), selected: [] };
            return { id: question.id, ...selectionOf(question, entry.value) };
        });
        await this.resolveReply(record, { answers });
    }
    /** Keep a timely text answer staged until it is delivered or confirmed closed. */
    async resolveReply(record, answer) {
        try {
            await this.resolve(record, answer);
        }
        catch (error) {
            if (error instanceof QuestionAnswerDeferredError && record.state === 'open') {
                try {
                    this.options.state.save((state) => {
                        const target = state.questions[record.callRef];
                        if (target === undefined || target.copyId !== record.copyId)
                            return;
                        target.replyPending = true;
                        target.updatedAt = this.now();
                    });
                    record.replyPending = true;
                }
                catch {
                    // The journal entry stays staged even when the marker write fails.
                }
            }
            throw error;
        }
    }
    /** Commit the terminal state before any caller can observe its answer. */
    commitSettlement(record, finalState = 'settled') {
        // A retired store cannot persist the settlement; never release an answer
        // while the durable record would stay open.
        if (this.options.state.isRevoked())
            throw new Error('question state store revoked');
        record.state = finalState;
        record.updatedAt = this.now();
        delete record.replyPending;
        this.options.state.save((state) => {
            const target = state.questions[record.callRef];
            if (target === undefined || target.copyId !== record.copyId)
                return;
            target.state = finalState;
            delete target.replyPending;
            target.updatedAt = this.now();
        });
    }
    /** Record the terminal state and edit the part that carries the keyboard. */
    async settleMessage(record, text, finalState = 'settled', deferIfUnsent = true) {
        this.commitSettlement(record, finalState);
        await this.applySettlementText(record, text, deferIfUnsent);
    }
    /** Render a settlement after its terminal state has already been committed. */
    async applySettlementText(record, text, deferIfUnsent = true) {
        const target = this.keyboardTarget(record);
        if (target === null) {
            // Defer only while a send can still return a message id.
            if (deferIfUnsent)
                this.deferredSettlements.set(record.callRef, text);
            return;
        }
        await this.editSettlement(record.callRef, target, text);
    }
    /** Edit one already-sent part with a settlement outcome, outcome space reserved. */
    async editSettlement(callRef, messageId, text) {
        const record = this.options.state.state.questions[callRef];
        if (record === undefined)
            return;
        const marker = markerLine(record);
        const part = renderQuestionParts(record, this.options.maxTextChars)[0];
        const original = part?.text ?? `❓ Question\n\n${marker}`;
        const edited = fitSettlementText(original, text, marker, this.options.maxTextChars);
        if (edited === undefined)
            return;
        await this.editTerminal(messageId, edited);
        this.deferredSettlements.delete(callRef);
    }
    /** Retry one terminal keyboard-removal edit until it lands or fails permanently. */
    async editTerminal(messageId, text) {
        for (;;) {
            try {
                return ((await this.options.outbox.editMessage(messageId, text, {
                    maxChars: this.options.maxTextChars,
                    replyMarkup: null,
                })) === true);
            }
            catch (error) {
                // The recorded answer is authoritative; successive 429s keep the edit pending.
                if (error instanceof TelegramError && error.code === 'rate-limited') {
                    await this.sleep(error.retryAfterMs ?? 1000);
                    continue;
                }
                return false;
            }
        }
    }
    /** Reconcile a settlement that arrived before the keyboard part's id was known. */
    async flushDeferredSettlement(callRef, messageId) {
        const text = this.deferredSettlements.get(callRef);
        if (text === undefined || messageId === null)
            return;
        this.options.state.save((state) => {
            const target = state.questions[callRef];
            if (target === undefined)
                return;
            target.messageId = messageId;
            target.updatedAt = this.now();
        });
        await this.editSettlement(callRef, messageId, text);
    }
    async editForm(record) {
        if (record.messageId === null)
            return;
        const current = this.options.state.state.questions[record.callRef];
        if (current === undefined || current.state !== 'open' || current.copyId !== record.copyId) {
            return;
        }
        const part = renderQuestionParts(record, this.options.maxTextChars)[0];
        if (part === undefined || part.keyboard === undefined)
            return;
        const text = fitActionableText(part.text, markerLine(record), this.options.maxTextChars);
        if (text === undefined)
            return;
        try {
            await this.options.outbox.editMessage(record.messageId, text, {
                maxChars: this.options.maxTextChars,
                replyMarkup: part.keyboard,
                // A GUI settlement that queued its edit first must win.
                shouldRun: () => {
                    const latest = this.options.state.state.questions[record.callRef];
                    return latest?.state === 'open' && latest.copyId === record.copyId;
                },
            });
        }
        catch {
            // The authoritative selections stay in state; a later press re-renders.
        }
    }
    /** Claim one still-open offer for the first substantive answer; release only on commit. */
    claimOffer(pending, answer, source) {
        if (pending.claim !== undefined)
            return false;
        if (this.pending.get(pending.record.callRef) !== pending)
            return false;
        // Reserve the winning answer before the terminal write so competing answers
        // are rejected while the write is retried; the caller stays attached.
        pending.claim = { seq: ++this.claimSeq, answer };
        if (pending.timer !== undefined)
            clearTimeout(pending.timer);
        try {
            this.commitSettlement(pending.record);
        }
        catch {
            this.scheduleClaimCommit(pending, source);
            return true;
        }
        this.publishClaim(pending, source);
        return true;
    }
    /** Retry the reserved winning answer's terminal write until it commits. */
    scheduleClaimCommit(pending, source) {
        const retry = () => {
            if (this.options.state.isRevoked()) {
                this.pending.delete(pending.record.callRef);
                pending.reject(this.noProvider());
                return;
            }
            try {
                this.commitSettlement(pending.record);
            }
            catch {
                const again = setTimeout(retry, this.options.livenessPollMs ?? 1000);
                if (typeof again === 'object' && 'unref' in again)
                    again.unref?.();
                return;
            }
            this.publishClaim(pending, source);
        };
        const timer = setTimeout(retry, this.options.livenessPollMs ?? 1000);
        if (typeof timer === 'object' && 'unref' in timer)
            timer.unref?.();
    }
    /** Release the caller and render the committed settlement. */
    publishClaim(pending, source) {
        const answer = pending.claim?.answer;
        if (answer === undefined)
            return;
        if (pending.claim !== undefined)
            pending.claim.committed = true;
        const defer = pending.delivering === true;
        this.pending.delete(pending.record.callRef);
        pending.resolve(answer);
        const text = source === 'gui'
            ? `Answered in the Web GUI: ${describeAnswer(answer)}`
            : `Answered: ${describeAnswer(answer)}`;
        this.renderSettlement(pending.record, text, defer);
    }
    /** Edit the current durable copy's keyboard part; defer only while a send runs. */
    renderSettlement(record, text, defer) {
        const target = this.keyboardTarget(record);
        if (target === null) {
            if (defer)
                this.deferredSettlements.set(record.callRef, text);
            return;
        }
        void this.editSettlement(record.callRef, target, text).catch(() => undefined);
    }
    /** The current durable copy's keyboard message, not a stale captured id. */
    keyboardTarget(record) {
        const current = this.options.state.state.questions[record.callRef];
        if (current !== undefined && current.copyId === record.copyId && current.messageId !== null) {
            return current.messageId;
        }
        return record.messageId;
    }
    /** Adopt the verified press's message id when the send response never returned one. */
    adoptSourceMessage(record, sourceMessageId) {
        if (record.messageId !== null || sourceMessageId === undefined)
            return;
        record.messageId = sourceMessageId;
        record.messageIds = [...new Set([...(record.messageIds ?? []), sourceMessageId])];
        record.updatedAt = this.now();
        try {
            this.options.state.save((state) => {
                const target = state.questions[record.callRef];
                if (target === undefined || target.copyId !== record.copyId)
                    return;
                target.messageId = sourceMessageId;
                target.messageIds = [...new Set([...(target.messageIds ?? []), sourceMessageId])];
                target.updatedAt = this.now();
            });
        }
        catch {
            // The in-memory id still clears the keyboard; a later write reconciles it.
        }
    }
    /** Attach rejection handling before any acknowledgement wait can observe it. */
    resolve(record, answer) {
        const running = this.runResolve(record, answer);
        void running.catch(() => undefined);
        return running;
    }
    async runResolve(record, answer) {
        const pending = this.pending.get(record.callRef);
        if (pending !== undefined) {
            // A GUI answer observed first may already own the claim; its render wins.
            this.claimOffer(pending, answer, 'telegram');
            return;
        }
        const outcome = await this.options.answerLate(record.sessionId, record.callId, answer);
        if (outcome === 'answered') {
            const text = `Answered: ${describeAnswer(answer)}`;
            try {
                this.commitSettlement(record);
            }
            catch {
                await this.notice(record.threadId, OUTCOME.promptDeferred);
                throw new QuestionAnswerDeferredError('the answer could not be persisted yet');
            }
            // A late answer has no in-flight send; only an already-sent copy can be edited.
            await this.applySettlementText(record, text, this.pending.get(record.callRef)?.delivering === true);
            return;
        }
        if (outcome === 'closed') {
            this.commitSettlement(record, 'expired');
            await this.settleMessage(record, OUTCOME.questionClosed, 'expired', false);
            await this.notice(record.threadId, OUTCOME.questionClosed);
            return;
        }
        // A transiently unavailable call keeps its reply staged for a retry.
        await this.notice(record.threadId, OUTCOME.promptDeferred);
        throw new QuestionAnswerDeferredError('the continued call is temporarily unavailable');
    }
    async offer(request, downstream) {
        const agent = request.agent;
        if (agent === undefined)
            return downstream;
        const signal = request.signal;
        if (signal?.aborted && !isAskTimedOut(signal.reason))
            return Promise.reject(signal.reason);
        // Observe the GUI immediately; a substantive result claims the call even while
        // topic lookup or a held Telegram send is still pending.
        let guiResult;
        let claimOffer;
        const gui = downstream.then((value) => {
            const result = { kind: 'value', value };
            if (guiResult === undefined) {
                guiResult = result;
                // Claim at observation time so a later Telegram press cannot commit a
                // losing answer and render it as the winner.
                try {
                    claimOffer?.(value, 'gui');
                }
                catch {
                    // The terminal write failed; the loop retries it while the offer stays.
                }
            }
            return result;
        }, (error) => {
            const result = { kind: 'error', error };
            if (guiResult === undefined)
                guiResult = result;
            return result;
        });
        // Observe the abort before the first await; an ASK_TIMED_OUT during topic
        // lookup must release the caller but let the same lookup persist the offer.
        let earlyAbort;
        const abortWait = new Promise((resolve) => {
            if (signal === undefined)
                return;
            if (signal.aborted) {
                earlyAbort = signal.reason;
                resolve();
                return;
            }
            signal.addEventListener('abort', () => {
                earlyAbort = signal.reason;
                resolve();
            }, { once: true });
        });
        const topicLookup = this.options.ensureTopic(agent.session.id).then((topic) => ({ kind: 'topic', topic }), (error) => ({ kind: 'error', error }));
        // The GUI result and an abort must release the caller even while topic lookup
        // is held open; Telegram I/O can finish later without blocking the answer.
        let first = await Promise.race([
            topicLookup,
            gui.then((result) => ({ kind: 'gui', result })),
            abortWait.then(() => ({ kind: 'abort' })),
        ]);
        // A GUI decline is not an answer: the lookup and cancellation still race.
        while (first.kind === 'gui' && first.result.kind === 'error') {
            first = await Promise.race([topicLookup, abortWait.then(() => ({ kind: 'abort' }))]);
        }
        const timedOutEarly = first.kind === 'abort' && isAskTimedOut(earlyAbort);
        if (first.kind === 'abort') {
            if (!timedOutEarly)
                return Promise.reject(earlyAbort);
            if (guiResult?.kind === 'value')
                return guiResult.value;
            // Detach the foreground waiter now; the same lookup continues in the
            // background and persists the durable offer with the original call id.
            void this.persistDetachedOffer(request, agent, topicLookup, guiResult);
            return Promise.reject(earlyAbort);
        }
        if (first.kind === 'gui' && first.result.kind === 'value') {
            // A GUI answer that won before any Telegram offer needs no record or edit.
            return first.result.value;
        }
        let topic;
        let topicError;
        if (first.kind === 'topic') {
            topic = first.topic;
        }
        else if (first.kind === 'error') {
            topicError = first.error;
        }
        if (signal?.aborted) {
            if (!isAskTimedOut(signal.reason))
                return Promise.reject(signal.reason);
            if (guiResult?.kind === 'value')
                return guiResult.value;
            // The same completed lookup still persists the durable offer.
            void this.persistDetachedOffer(request, agent, topicLookup, guiResult);
            return Promise.reject(signal.reason);
        }
        if (topicError !== undefined && !(topicError instanceof TopicCreationFailedError)) {
            // An excluded session has no Telegram destination by policy: pass the
            // downstream answer through unchanged instead of declaring an outage.
            return downstream;
        }
        if (topicError !== undefined) {
            return await this.settleWithoutOffer(gui, guiResult, signal);
        }
        if (topic === undefined || topic.threadId === null)
            return downstream;
        // Re-resolve the live active unarchived mapping; an archive during the lookup
        // must not leave a detached offer pointing at a retired thread.
        const activeThread = this.options.activeThread?.(agent.session.id);
        if (this.options.activeThread !== undefined && activeThread === undefined)
            return downstream;
        const threadId = activeThread ?? topic.threadId;
        // Expire overdue continued records before their slots count against the cap.
        this.pruneExpired();
        const openCount = Object.values(this.options.state.state.questions).filter((question) => question.state === 'open').length;
        if (openCount >= MAX_QUESTIONS) {
            // Capacity prevents a Telegram copy; still apply no-answer handling.
            return await this.settleWithoutOffer(gui, guiResult, signal);
        }
        const callRef = this.generateId(8);
        const copyId = this.generateId(6);
        // A cap that cannot carry the complete marker must not produce an actionable message.
        if (!actionableBudgetFits(actionMarker(callRef, copyId), this.options.maxTextChars)) {
            return await this.settleWithoutOffer(gui, guiResult, signal);
        }
        const chatId = this.options.chatId();
        if (chatId === undefined) {
            return await this.settleWithoutOffer(gui, guiResult, signal);
        }
        const record = {
            callRef,
            callId: this.callIdOf(request) ?? `telegram-question-${callRef}`,
            sessionId: agent.session.id,
            threadId,
            copyId,
            messageId: null,
            messageIds: [],
            questions: request.questions.map(serializeQuestion),
            selections: request.questions.map(() => []),
            state: 'open',
            createdAt: this.now(),
            updatedAt: this.now(),
        };
        try {
            this.options.state.save((state) => {
                state.questions[callRef] = record;
            });
        }
        catch (error) {
            // Persisting the offer failed: a live GUI may still answer this request.
            this.options.logger?.warn(`question offer not persisted: ${error instanceof Error ? error.message : 'unknown error'}`);
            return await this.settleWithoutOffer(gui, guiResult, signal);
        }
        // Install the foreground waiter before the first send; a reply during a
        // lost-response retry then reaches the live question and stops the retry.
        let settleOffer;
        let rejectOffer;
        const promise = new Promise((resolve, reject) => {
            settleOffer = resolve;
            rejectOffer = reject;
        });
        void promise.catch(() => undefined);
        const offer = {
            record,
            resolve: (answer) => settleOffer?.(answer),
            reject: (error) => rejectOffer?.(error),
            downstream: gui,
        };
        const remaining = this.options.questionTtlMs - (this.now() - record.createdAt);
        offer.timer = setTimeout(() => {
            this.expire(record.callRef);
        }, Math.max(1, remaining));
        if (typeof offer.timer === 'object' && 'unref' in offer.timer)
            offer.timer.unref?.();
        this.pending.set(callRef, offer);
        claimOffer = (answer, source) => this.claimOffer(offer, answer, source);
        // A GUI answer observed before the waiter was registered still wins; the loop
        // below releases the caller only once the reserved answer commits.
        if (guiResult?.kind === 'value')
            claimOffer(guiResult.value, 'gui');
        if (signal !== undefined) {
            signal.addEventListener('abort', () => {
                const pending = this.pending.get(callRef);
                if (pending === undefined)
                    return;
                if (isAskTimedOut(signal.reason)) {
                    // Release the foreground waiter but keep the copy and its expiry.
                    this.pending.delete(callRef);
                    pending.reject(QUESTION_TIMED_OUT);
                    return;
                }
                // A cancellation is terminal: commit before dropping the waiter.
                try {
                    this.commitSettlement(record);
                }
                catch (error) {
                    this.pending.delete(callRef);
                    if (offer.timer !== undefined)
                        clearTimeout(offer.timer);
                    pending.reject(error);
                    return;
                }
                this.pending.delete(callRef);
                if (offer.timer !== undefined)
                    clearTimeout(offer.timer);
                pending.reject(signal.reason);
                void this.applySettlementText(record, 'The question was cancelled.', offer.delivering === true).catch(() => undefined);
            }, { once: true });
        }
        offer.delivering = true;
        const delivery = this.deliver(record).finally(() => {
            offer.delivering = false;
        });
        void delivery.catch(() => undefined);
        let deliveryDone = false;
        for (;;) {
            if (offer.claim?.committed === true)
                return offer.claim.answer;
            if (guiResult?.kind === 'value' && claimOffer(guiResult.value, 'gui'))
                return guiResult.value;
            const racers = [
                promise.then((value) => ({ kind: 'answer', value }), (error) => ({ kind: 'error', error })),
            ];
            if (guiResult === undefined) {
                racers.push(gui.then((result) => ({ kind: 'gui', result })));
            }
            if (!deliveryDone) {
                racers.push(delivery.then((delivered) => ({ kind: 'delivery', delivered })));
            }
            const settled = await Promise.race(racers);
            if (settled.kind === 'answer')
                return settled.value;
            if (settled.kind === 'error') {
                if (settled.error === QUESTION_TIMED_OUT) {
                    return Promise.reject(signal?.reason ?? settled.error);
                }
                if (settled.error === QUESTION_EXPIRED) {
                    return await this.expireOutcome(offer, guiResult, signal);
                }
                if (settled.error === QUESTION_STOPPED)
                    return await this.handBack(gui, signal);
                throw settled.error;
            }
            if (settled.kind === 'gui') {
                // A provider failure never closes the Telegram offer; a value is handled
                // at the loop top, where its claim is compared.
                continue;
            }
            deliveryDone = true;
            if (settled.delivered)
                continue;
            return await this.settleAfterDeliveryFailure(offer, guiResult, signal);
        }
    }
    /** Continue the one topic lookup after a foreground timeout and persist its offer. */
    async persistDetachedOffer(request, agent, topicLookup, guiResult) {
        const lookup = await topicLookup;
        if (lookup.kind !== 'topic' || guiResult?.kind === 'value')
            return;
        const topic = lookup.topic;
        if (topic === undefined || topic.threadId === null)
            return;
        this.pruneExpired();
        const openCount = Object.values(this.options.state.state.questions).filter((question) => question.state === 'open').length;
        if (openCount >= MAX_QUESTIONS)
            return;
        const callRef = this.generateId(8);
        const copyId = this.generateId(6);
        if (!actionableBudgetFits(actionMarker(callRef, copyId), this.options.maxTextChars))
            return;
        if (this.options.chatId() === undefined)
            return;
        // The session may have been archived while the lookup was detached.
        const activeThread = this.options.activeThread?.(agent.session.id);
        if (this.options.activeThread !== undefined && activeThread === undefined)
            return;
        const record = {
            callRef,
            callId: this.callIdOf(request) ?? `telegram-question-${callRef}`,
            sessionId: agent.session.id,
            threadId: activeThread ?? topic.threadId,
            copyId,
            messageId: null,
            messageIds: [],
            questions: request.questions.map(serializeQuestion),
            selections: request.questions.map(() => []),
            state: 'open',
            createdAt: this.now(),
            updatedAt: this.now(),
        };
        try {
            this.options.state.save((state) => {
                state.questions[callRef] = record;
            });
        }
        catch (error) {
            this.options.logger?.warn(`continued question not persisted: ${error instanceof Error ? error.message : 'unknown error'}`);
            return;
        }
        const remaining = this.options.questionTtlMs - (this.now() - record.createdAt);
        const timer = setTimeout(() => this.expire(record.callRef), Math.max(1, remaining));
        if (typeof timer === 'object' && 'unref' in timer)
            timer.unref?.();
        await this.deliver(record).catch(() => undefined);
    }
    async settleGui(record, value, allowDefer = true) {
        // Commit before dropping the waiter; a failed write leaves the offer retryable.
        this.commitSettlement(record);
        const pending = this.pending.get(record.callRef);
        const delivering = pending?.delivering === true;
        if (pending !== undefined) {
            this.pending.delete(record.callRef);
            if (pending.timer !== undefined)
                clearTimeout(pending.timer);
        }
        const text = `Answered in the Web GUI: ${describeAnswer(value)}`;
        const target = this.keyboardTarget(record);
        if (target === null) {
            // Only an in-flight send can still produce the keyboard's message id.
            if (allowDefer && delivering)
                this.deferredSettlements.set(record.callRef, text);
            else
                this.deferredSettlements.delete(record.callRef);
        }
        else {
            void this.editSettlement(record.callRef, target, text).catch(() => undefined);
        }
        return value;
    }
    /** Expiry: preserve a settled GUI result or produce NO_PROVIDER; never hang. */
    async expireOutcome(offer, guiResult, signal) {
        const pending = this.pending.get(offer.record.callRef);
        if (pending !== undefined) {
            this.pending.delete(offer.record.callRef);
            if (pending.timer !== undefined)
                clearTimeout(pending.timer);
        }
        if (guiResult?.kind === 'value')
            return await this.settleGui(offer.record, guiResult.value);
        if (guiResult?.kind === 'error')
            throw guiResult.error;
        if (!this.options.hasLiveClient())
            throw this.noProvider();
        const outcome = await this.waitForOutage(offer.downstream, signal);
        if (outcome === 'cancelled')
            throw signal?.reason ?? new Error('question cancelled');
        if (outcome === 'disconnected')
            throw this.noProvider();
        if (outcome.kind === 'error')
            throw outcome.error;
        return await this.settleGui(offer.record, outcome.value);
    }
    /** No Telegram copy reached the topic: wait for a live GUI or produce NO_PROVIDER. */
    async settleAfterDeliveryFailure(offer, guiResult, signal) {
        const pending = this.pending.get(offer.record.callRef);
        if (pending !== undefined) {
            this.pending.delete(offer.record.callRef);
            if (pending.timer !== undefined)
                clearTimeout(pending.timer);
        }
        this.retireRecord(offer.record);
        this.deferredSettlements.delete(offer.record.callRef);
        if (guiResult?.kind === 'value') {
            return await this.settleGui(offer.record, guiResult.value, false);
        }
        if (guiResult?.kind === 'error')
            throw guiResult.error;
        if (!this.options.hasLiveClient())
            throw this.noProvider();
        const outcome = await this.waitForOutage(offer.downstream, signal);
        if (outcome === 'cancelled')
            throw signal?.reason ?? new Error('question cancelled');
        if (outcome === 'disconnected')
            throw this.noProvider();
        if (outcome.kind === 'error')
            throw outcome.error;
        return await this.settleGui(offer.record, outcome.value, false);
    }
    /** Terminal handling when no Telegram question can exist (failed creation). */
    async settleWithoutOffer(gui, guiResult, signal) {
        if (guiResult?.kind === 'value')
            return guiResult.value;
        if (guiResult?.kind === 'error')
            throw guiResult.error;
        // No Telegram copy exists, so the copy TTL does not apply: observe the GUI,
        // request cancellation, and the last-client disconnect.
        const outcome = await this.waitForOutage(gui, signal);
        if (outcome === 'cancelled')
            throw signal?.reason ?? new Error('question cancelled');
        if (outcome === 'disconnected')
            throw this.noProvider();
        if (outcome.kind === 'error')
            throw outcome.error;
        return outcome.value;
    }
    /** Hand a stopped bridge's request back to the live GUI, preserving cancellation. */
    async handBack(downstream, signal) {
        if (signal?.aborted)
            return Promise.reject(signal.reason);
        let onAbort;
        const cancelled = new Promise((_resolve, reject) => {
            if (signal === undefined)
                return;
            onAbort = () => reject(signal.reason);
            signal.addEventListener('abort', onAbort, { once: true });
        });
        try {
            const result = await Promise.race([downstream, cancelled]);
            if (result.kind === 'value')
                return result.value;
            throw result.error;
        }
        finally {
            if (onAbort !== undefined)
                signal?.removeEventListener('abort', onAbort);
        }
    }
    /** One outage wait: a downstream answer, request cancellation, or disconnect. */
    async waitForOutage(downstream, signal) {
        if (signal?.aborted)
            return 'cancelled';
        if (!this.options.hasLiveClient())
            return 'disconnected';
        let interval;
        let onAbort;
        const disconnected = new Promise((resolve) => {
            interval = setInterval(() => {
                if (!this.options.hasLiveClient())
                    resolve('disconnected');
            }, this.options.livenessPollMs ?? 1000);
        });
        const cancelled = new Promise((resolve) => {
            if (signal === undefined)
                return;
            onAbort = () => resolve('cancelled');
            signal.addEventListener('abort', onAbort, { once: true });
        });
        try {
            return await Promise.race([downstream, disconnected, cancelled]);
        }
        finally {
            if (interval !== undefined)
                clearInterval(interval);
            if (onAbort !== undefined)
                signal?.removeEventListener('abort', onAbort);
        }
    }
    /** Retire the current persisted record, respecting its copy identity. */
    retireRecord(record) {
        record.state = 'expired';
        record.updatedAt = this.now();
        this.options.state.save((state) => {
            const target = state.questions[record.callRef];
            if (target === undefined || target.copyId !== record.copyId)
                return;
            target.state = 'expired';
            target.updatedAt = this.now();
        });
    }
    noProvider() {
        return this.options.noProvider?.() ?? NO_PROVIDER;
    }
    /** The current persisted record when it is still open for this exact copy. */
    currentCopy(callRef, copyId) {
        const current = this.options.state.state.questions[callRef];
        if (current === undefined || current.state !== 'open' || current.copyId !== copyId) {
            return undefined;
        }
        return current;
    }
    async deliver(record) {
        const chatId = this.options.chatId();
        if (chatId === undefined)
            return false;
        for (let attempt = 0; attempt < 2; attempt += 1) {
            // A rollback may have detached the captured record; the durable copy wins.
            if (this.currentCopy(record.callRef, record.copyId) === undefined)
                return true;
            // The active unarchived mapping is authoritative at dispatch; an archive
            // that landed after the lookup must not receive the question.
            const activeThread = this.options.activeThread?.(record.sessionId);
            if (this.options.activeThread !== undefined && activeThread === undefined) {
                this.retireRecord(record);
                return false;
            }
            if (activeThread !== undefined)
                record.threadId = activeThread;
            const parts = renderQuestionParts(record, this.options.maxTextChars);
            let firstId = null;
            let keyboardId = null;
            let deliveredThread = null;
            const deliveredIds = [];
            let failed;
            for (const part of parts) {
                if (this.currentCopy(record.callRef, record.copyId) === undefined) {
                    await this.reconcileDelivery(record, firstId, keyboardId, deliveredThread, deliveredIds);
                    return true;
                }
                // Revalidate the active unarchived mapping at every part dispatch.
                const liveThread = this.options.activeThread?.(record.sessionId);
                if (this.options.activeThread !== undefined && liveThread === undefined) {
                    this.retireRecord(record);
                    return false;
                }
                if (liveThread !== undefined)
                    record.threadId = liveThread;
                // Reserve room for the full marker so a cap cannot strip the call identity.
                const text = fitActionableText(part.text, markerLine(record), this.options.maxTextChars);
                if (text === undefined) {
                    failed = new TelegramError('bad-request', 'the configured cap cannot carry a marker');
                    break;
                }
                try {
                    const message = await this.options.outbox.sendMessage(record.threadId, text, {
                        ...(part.keyboard === undefined ? {} : { replyMarkup: part.keyboard }),
                        maxChars: this.options.maxTextChars,
                        shouldRun: () => {
                            const latest = this.options.state.state.questions[record.callRef];
                            return latest?.state === 'open' && latest.copyId === record.copyId;
                        },
                        onRepairedThread: (threadId) => {
                            // Persist the repaired destination before the redirected send leaves.
                            record.threadId = threadId;
                            this.persistThread(record, threadId);
                        },
                    });
                    if (firstId === null)
                        firstId = message.message_id;
                    if (part.keyboard !== undefined && keyboardId === null) {
                        keyboardId = message.message_id;
                    }
                    deliveredIds.push(message.message_id);
                    const actualThread = message.message_thread_id ?? record.threadId;
                    if (actualThread !== record.threadId) {
                        record.threadId = actualThread;
                        this.persistThread(record, actualThread);
                    }
                    deliveredThread = actualThread;
                }
                catch (error) {
                    failed = error;
                    break;
                }
                if (this.currentCopy(record.callRef, record.copyId) === undefined) {
                    // A settlement or rollback raced the send: reconcile the accepted part and stop.
                    await this.reconcileDelivery(record, firstId, keyboardId, deliveredThread, deliveredIds);
                    return true;
                }
            }
            if (this.currentCopy(record.callRef, record.copyId) === undefined) {
                await this.reconcileDelivery(record, firstId, keyboardId, deliveredThread, deliveredIds);
                return true;
            }
            if (failed === undefined) {
                await this.reconcileDelivery(record, firstId, keyboardId, deliveredThread, deliveredIds);
                return true;
            }
            if (failed instanceof TelegramError &&
                (failed.code === 'network' || failed.code === 'server') &&
                attempt === 0) {
                // A lost send response gets its own timer; a new copy supersedes the old one.
                await this.sleep(this.options.actionableRetryMs ?? 5000);
                const previousCopy = record.copyId;
                if (this.currentCopy(record.callRef, previousCopy) === undefined)
                    return true;
                const nextCopy = this.generateId(6);
                this.options.state.save((state) => {
                    const target = state.questions[record.callRef];
                    // A newer copy or terminal state that landed during the delay wins.
                    if (target === undefined || target.state !== 'open' || target.copyId !== previousCopy) {
                        return;
                    }
                    target.copyId = nextCopy;
                    target.updatedAt = this.now();
                });
                if (this.currentCopy(record.callRef, nextCopy) === undefined)
                    return true;
                record.copyId = nextCopy;
                record.updatedAt = this.now();
                continue;
            }
            this.options.logger?.warn(`question delivery failed: ${failed instanceof Error ? failed.message : 'unknown error'}`);
            return false;
        }
        return false;
    }
    /** Persist one copy's real destination thread before a redirected send leaves. */
    persistThread(record, threadId) {
        try {
            this.options.state.save((state) => {
                const current = state.questions[record.callRef];
                if (current === undefined || current.copyId !== record.copyId)
                    return;
                current.threadId = threadId;
                current.updatedAt = this.now();
            });
        }
        catch {
            // The in-memory copy still routes this attempt; the next write reconciles it.
        }
    }
    /** Save every accepted part id, their real destination thread, and any settlement. */
    async reconcileDelivery(record, firstId, keyboardId, deliveredThread, deliveredIds) {
        const target = keyboardId ?? firstId;
        if (target === null) {
            // Delivery ended with no usable message id; no future edit can land.
            this.deferredSettlements.delete(record.callRef);
            return;
        }
        // The outbox may have repaired the topic; a reply from the actual copy's
        // thread must still match the recorded destination.
        const threadId = deliveredThread ?? record.threadId;
        const messageIds = deliveredIds.length > 0 ? [...new Set(deliveredIds)] : [target];
        record.messageId = target;
        record.threadId = threadId;
        record.messageIds = messageIds;
        record.updatedAt = this.now();
        this.options.state.save((state) => {
            const current = state.questions[record.callRef];
            if (current === undefined || current.copyId !== record.copyId)
                return;
            current.messageId = target;
            current.threadId = threadId;
            current.messageIds = messageIds;
            current.updatedAt = this.now();
        });
        await this.flushDeferredSettlement(record.callRef, target);
    }
    isExpired(record) {
        return this.now() - record.createdAt > this.options.questionTtlMs;
    }
    /** Apply the copy TTL to continued records before their slots count at the cap. */
    pruneExpired() {
        for (const record of Object.values(this.options.state.state.questions)) {
            if (record.state !== 'open' || record.replyPending === true || !this.isExpired(record)) {
                continue;
            }
            try {
                this.expire(record.callRef);
            }
            catch (error) {
                this.options.logger?.warn(`question expiry deferred: ${error instanceof Error ? error.message : 'unknown error'}`);
            }
        }
    }
    expire(callRef) {
        const record = this.options.state.state.questions[callRef];
        if (record === undefined || record.state !== 'open')
            return;
        // A timely answer awaiting delivery keeps the copy retryable past its TTL.
        if (record.replyPending === true)
            return;
        try {
            record.state = 'expired';
            record.updatedAt = this.now();
            this.options.state.save();
        }
        catch (error) {
            // The write rolled back; retain a retryable expiry and release the waiter.
            this.options.logger?.warn(`question expiry not persisted yet: ${error instanceof Error ? error.message : 'unknown error'}`);
            const retry = setTimeout(() => this.expire(callRef), this.options.livenessPollMs ?? 1000);
            if (typeof retry === 'object' && 'unref' in retry)
                retry.unref?.();
            const pending = this.pending.get(callRef);
            if (pending !== undefined) {
                this.pending.delete(callRef);
                pending.reject(QUESTION_EXPIRED);
            }
            return;
        }
        const pending = this.pending.get(callRef);
        if (pending !== undefined) {
            if (pending.timer !== undefined)
                clearTimeout(pending.timer);
            this.pending.delete(callRef);
            pending.reject(QUESTION_EXPIRED);
        }
        const target = this.keyboardTarget(record);
        if (target === null) {
            this.deferredSettlements.set(callRef, OUTCOME.questionExpired);
            return;
        }
        const marker = markerLine(record);
        const part = renderQuestionParts(record, this.options.maxTextChars)[0];
        const original = part?.text ?? `❓ Question\n\n${marker}`;
        const edited = fitSettlementText(original, OUTCOME.questionExpired, marker, this.options.maxTextChars);
        if (edited === undefined)
            return;
        void this.editTerminal(target, edited).catch(() => false);
    }
    /** Release/retire offers before the store is revoked; a live GUI keeps the caller. */
    stop() {
        for (const offer of [...this.pending.values()]) {
            if (offer.timer !== undefined)
                clearTimeout(offer.timer);
            if (offer.claim !== undefined) {
                // A reserved winning answer still owes its terminal write.
                try {
                    this.commitSettlement(offer.record);
                    this.publishClaim(offer, 'gui');
                }
                catch {
                    this.pending.delete(offer.record.callRef);
                    offer.reject(this.noProvider());
                }
                continue;
            }
            this.pending.delete(offer.record.callRef);
            try {
                this.commitSettlement(offer.record, 'expired');
            }
            catch {
                // The store is already unavailable; the waiter still must not hang.
            }
            // Retire the Telegram copy before handing the caller back to the GUI.
            const target = this.keyboardTarget(offer.record);
            if (target !== null)
                void this.editTerminal(target, OUTCOME.questionExpired).catch(() => false);
            if (this.options.hasLiveClient()) {
                offer.reject(QUESTION_STOPPED);
                continue;
            }
            offer.reject(this.noProvider());
        }
    }
    async notice(threadId, text) {
        await this.options.outbox.send(threadId, text, { maxChars: this.options.maxTextChars });
    }
    async noticeById(callRef, text) {
        const record = this.options.state.state.questions[callRef];
        if (record === undefined) {
            const chatId = this.options.chatId();
            if (chatId !== undefined)
                await this.options.outbox.send(undefined, text, { maxChars: this.options.maxTextChars });
            return;
        }
        await this.notice(record.threadId, text);
    }
    callIdOf(request) {
        const wait = request.wait;
        if (typeof wait !== 'object' || wait === null || !('callId' in wait))
            return undefined;
        const callId = wait.callId;
        return typeof callId === 'string' ? callId : undefined;
    }
}
function selectedBatch(questions, index, label) {
    return {
        answers: questions.map((question, questionIndex) => ({
            id: question.id,
            selected: questionIndex === index ? [label] : [],
        })),
    };
}
function toggle(labels, label) {
    return labels.includes(label) ? labels.filter((item) => item !== label) : [...labels, label];
}
/** Map one numbered answer to a selection; multiple labels only for a multi-select. */
function selectionOf(question, value) {
    const exact = question.options.find((item) => item.label.toLowerCase() === value.toLowerCase());
    if (exact !== undefined)
        return { selected: [exact.label] };
    if (question.multiSelect === true) {
        const parts = value
            .split(',')
            .map((part) => part.trim())
            .filter((part) => part !== '');
        const labels = parts.map((part) => question.options.find((item) => item.label.toLowerCase() === part.toLowerCase())?.label);
        if (parts.length > 1 && labels.every((label) => label !== undefined)) {
            return { selected: labels };
        }
    }
    return { selected: [], custom: value };
}
function describeAnswer(answer) {
    const parts = answer.answers.map((item) => {
        const selected = item.selected.join(', ');
        if (selected !== '')
            return selected;
        return item.custom ?? '(no selection)';
    });
    return parts.join('; ');
}
