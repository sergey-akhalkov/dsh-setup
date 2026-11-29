/**
 * Actionable questions: the `prepend` answerer that races the GUI, ordinary and
 * multi-select button forms, the numbered batch reply, durable pending metadata,
 * late answers after a restart, and a copy identity that makes late or
 * superseded replies inert.
 */
import { OUTCOME } from './outcome.js';
import { actionMarker, fitActionableText, parseNumberedReply } from './router.js';
import { TelegramError } from './telegram-client.js';
const MAX_FORM_CHARS = 3600;
const MAX_FORM_OPTIONS = 30;
/** Internal expiry signal: pass the question through to the downstream answerer. */
const QUESTION_EXPIRED = new Error('question expired');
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
function formCharCount(record) {
    return record.questions.reduce((total, question) => total +
        question.question.length +
        (question.detail?.length ?? 0) +
        question.options.reduce((sum, option) => sum + option.label.length, 0), 0);
}
function optionCount(record) {
    return record.questions.reduce((total, question) => total + question.options.length, 0);
}
function formTextBudget(maxChars) {
    // Reserve room for a numbered part's header, the marker, and a safety margin.
    return Math.max(200, Math.min(MAX_FORM_CHARS, maxChars) - 64);
}
/** Whether the form must use the numbered reply instead of inline buttons. */
export function formNeedsSplit(record, maxChars = MAX_FORM_CHARS) {
    return formCharCount(record) > formTextBudget(maxChars) || optionCount(record) > MAX_FORM_OPTIONS;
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
    const push = (line) => {
        if ([...current.join('\n'), line].join('\n').length > budget - 120)
            flush();
        current.push(line);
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
        const downstream = next();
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
    async handleCallback(callbackQueryId, callRef, copyId, questionIndex, optionIndex) {
        await this.options.client.answerCallbackQuery(callbackQueryId).catch(() => false);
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
        if (this.isExpired(record)) {
            this.expire(record.callRef);
            await this.notice(record.threadId, OUTCOME.questionExpired);
            return;
        }
        const question = record.questions[questionIndex];
        const option = question?.options[optionIndex];
        if (question === undefined || option === undefined) {
            await this.notice(record.threadId, 'That option is not part of this question.');
            return;
        }
        const single = record.questions.length === 1;
        if (question.intentKind === 'approval') {
            await this.resolve(record, selectedBatch(record.questions, questionIndex, option.label));
            return;
        }
        if (single && question.multiSelect !== true) {
            await this.resolve(record, selectedBatch(record.questions, questionIndex, option.label));
            return;
        }
        record.selections[questionIndex] =
            question.multiSelect === true
                ? toggle(record.selections[questionIndex] ?? [], option.label)
                : [option.label];
        record.updatedAt = this.now();
        this.options.state.save();
        await this.editForm(record);
    }
    /** Handle the Done press for a multi-select or multi-question batch. */
    async handleDone(callbackQueryId, callRef, copyId) {
        await this.options.client.answerCallbackQuery(callbackQueryId).catch(() => false);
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
        if (this.isExpired(record)) {
            this.expire(record.callRef);
            await this.notice(record.threadId, OUTCOME.questionExpired);
            return;
        }
        const missing = record.questions
            .map((_question, index) => ((record.selections[index]?.length ?? 0) === 0 ? index + 1 : 0))
            .filter((index) => index > 0);
        if (missing.length > 0) {
            await this.notice(record.threadId, `${OUTCOME.batchIncomplete} Missing question ${missing.join(', ')}.`);
            return;
        }
        await this.resolve(record, {
            answers: record.questions.map((question, index) => ({
                id: question.id,
                selected: record.selections[index] ?? [],
            })),
        });
    }
    /** Handle a text reply to an actionable message; never returns an ordinary prompt. */
    async handleReply(callRef, copyId, text) {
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
        if (this.isExpired(record)) {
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
            const numbered = parseNumberedReply(text, 1);
            const entry = numbered?.[0];
            await this.resolve(record, {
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
        await this.resolve(record, { answers });
    }
    /** Edit the actionable message with a settlement notice and strip its keyboard. */
    async settleMessage(record, text) {
        record.state = 'settled';
        record.updatedAt = this.now();
        this.options.state.save((state) => {
            const target = state.questions[record.callRef];
            if (target === undefined)
                return;
            target.state = 'settled';
            target.updatedAt = this.now();
        });
        if (record.messageId === null)
            return;
        const marker = markerLine(record);
        const part = renderQuestionParts(record, this.options.maxTextChars)[0];
        const original = part?.text ?? `❓ Question\n\n${marker}`;
        const body = original.endsWith(marker) ? original.slice(0, -marker.length) : original;
        const edited = fitActionableText(`${body.trimEnd()}\n\n${text}\n${marker}`, marker, this.options.maxTextChars);
        try {
            await this.options.outbox.editMessage(record.messageId, edited, {
                maxChars: this.options.maxTextChars,
                replyMarkup: null,
            });
        }
        catch {
            // The recorded answer is authoritative even when the edit is suppressed.
        }
    }
    async editForm(record) {
        if (record.messageId === null)
            return;
        const part = renderQuestionParts(record, this.options.maxTextChars)[0];
        if (part === undefined || part.keyboard === undefined)
            return;
        try {
            await this.options.outbox.editMessage(record.messageId, fitActionableText(part.text, markerLine(record), this.options.maxTextChars), { maxChars: this.options.maxTextChars, replyMarkup: part.keyboard });
        }
        catch {
            // The authoritative selections stay in state; a later press re-renders.
        }
    }
    async resolve(record, answer) {
        const pending = this.pending.get(record.callRef);
        if (pending !== undefined) {
            // Claim the first answer and release the caller before the settlement edit.
            this.pending.delete(record.callRef);
            if (pending.timer !== undefined)
                clearTimeout(pending.timer);
            pending.resolve(answer);
            await this.settleMessage(record, `Answered: ${describeAnswer(answer)}`);
            return;
        }
        const outcome = await this.options.answerLate(record.sessionId, record.callId, answer);
        if (outcome === 'answered') {
            await this.settleMessage(record, `Answered: ${describeAnswer(answer)}`);
            return;
        }
        if (outcome === 'closed') {
            record.state = 'expired';
            record.updatedAt = this.now();
            this.options.state.save((state) => {
                const target = state.questions[record.callRef];
                if (target === undefined)
                    return;
                target.state = 'expired';
                target.updatedAt = this.now();
            });
            await this.settleMessage(record, OUTCOME.questionClosed);
            await this.notice(record.threadId, OUTCOME.questionClosed);
            return;
        }
        await this.notice(record.threadId, OUTCOME.promptDeferred);
    }
    async offer(request, downstream) {
        const agent = request.agent;
        if (agent === undefined)
            return downstream;
        // Attach downstream fulfillment and failure handlers before any await.
        const gui = downstream.then((value) => ({ kind: 'value', value }), (error) => ({ kind: 'error', error }));
        const topic = await this.options.ensureTopic(agent.session.id);
        if (topic === undefined || topic.threadId === null)
            return downstream;
        const callRef = this.generateId(8);
        const copyId = this.generateId(6);
        const record = {
            callRef,
            callId: this.callIdOf(request) ?? `telegram-question-${callRef}`,
            sessionId: agent.session.id,
            threadId: topic.threadId,
            copyId,
            messageId: null,
            questions: request.questions.map(serializeQuestion),
            selections: request.questions.map(() => []),
            state: 'open',
            createdAt: this.now(),
            updatedAt: this.now(),
        };
        const chatId = this.options.chatId();
        if (chatId === undefined)
            return downstream;
        this.options.state.save((state) => {
            state.questions[callRef] = record;
        });
        // Install the foreground waiter before the first send; a reply during a
        // lost-response retry then reaches the live question and stops the retry.
        let settleOffer;
        let rejectOffer;
        const promise = new Promise((resolve, reject) => {
            settleOffer = resolve;
            rejectOffer = reject;
        });
        // An expiry can reject before the race below attaches its handler.
        void promise.catch(() => undefined);
        const offer = {
            record,
            resolve: (answer) => settleOffer?.(answer),
            reject: (error) => rejectOffer?.(error),
        };
        const remaining = this.options.questionTtlMs - (this.now() - record.createdAt);
        offer.timer = setTimeout(() => {
            this.expire(record.callRef);
        }, Math.max(1, remaining));
        if (typeof offer.timer === 'object' && 'unref' in offer.timer)
            offer.timer.unref?.();
        this.pending.set(callRef, offer);
        if (request.signal !== undefined) {
            request.signal.addEventListener('abort', () => {
                const pending = this.pending.get(callRef);
                if (pending === undefined)
                    return;
                this.pending.delete(callRef);
                if (pending.timer !== undefined)
                    clearTimeout(pending.timer);
                void this.settleMessage(record, 'The question was cancelled.');
                pending.reject(request.signal?.reason);
            }, { once: true });
        }
        const delivered = await this.deliver(record);
        if (!this.pending.has(callRef)) {
            // Answered, cancelled, or expired while the send was still retrying.
            return await promise.catch((error) => {
                if (error === QUESTION_EXPIRED)
                    return downstream;
                throw error;
            });
        }
        if (!delivered) {
            this.pending.delete(callRef);
            if (offer.timer !== undefined)
                clearTimeout(offer.timer);
            record.state = 'expired';
            record.updatedAt = this.now();
            this.options.state.save();
            return downstream;
        }
        const first = await Promise.race([
            promise.then((value) => ({ kind: 'answer', value }), (error) => ({ kind: 'error', error })),
            gui,
        ]);
        if (first.kind === 'answer')
            return first.value;
        if (first.kind === 'error') {
            if (first.error === QUESTION_EXPIRED)
                return downstream;
            if (request.signal?.aborted)
                return Promise.reject(first.error);
            // Other downstream failures leave Telegram as the only remaining answerer.
            return await promise;
        }
        // The Web GUI answered first: record it, strip the keyboard, and stay inert on press.
        const pendingOffer = this.pending.get(callRef);
        this.pending.delete(callRef);
        if (pendingOffer?.timer !== undefined)
            clearTimeout(pendingOffer.timer);
        await this.settleMessage(record, `Answered in the Web GUI: ${describeAnswer(first.value)}`);
        return first.value;
    }
    async deliver(record) {
        const chatId = this.options.chatId();
        if (chatId === undefined)
            return false;
        for (let attempt = 0; attempt < 2; attempt += 1) {
            if (record.state !== 'open')
                return true;
            const parts = renderQuestionParts(record, this.options.maxTextChars);
            let messageId = null;
            let failed;
            for (const part of parts) {
                if (record.state !== 'open')
                    return true;
                // Reserve room for the full marker so a cap cannot strip the call identity.
                const text = fitActionableText(part.text, markerLine(record), this.options.maxTextChars);
                try {
                    const message = await this.options.outbox.sendMessage(record.threadId, text, {
                        ...(part.keyboard === undefined ? {} : { replyMarkup: part.keyboard }),
                        maxChars: this.options.maxTextChars,
                    });
                    if (messageId === null)
                        messageId = message.message_id;
                }
                catch (error) {
                    failed = error;
                    break;
                }
            }
            if (record.state !== 'open')
                return true;
            if (failed === undefined) {
                if (messageId !== null) {
                    record.messageId = messageId;
                    record.updatedAt = this.now();
                    // A failed unrelated write may have reloaded the state: address the
                    // persisted record by callRef instead of the detached object.
                    this.options.state.save((state) => {
                        const target = state.questions[record.callRef];
                        if (target === undefined)
                            return;
                        target.messageId = messageId;
                        target.updatedAt = this.now();
                    });
                }
                return true;
            }
            if (failed instanceof TelegramError &&
                (failed.code === 'network' || failed.code === 'server') &&
                attempt === 0) {
                // A lost send response gets its own timer; a new copy supersedes the old one.
                await this.sleep(this.options.actionableRetryMs ?? 5000);
                if (record.state !== 'open')
                    return true;
                const nextCopy = this.generateId(6);
                record.copyId = nextCopy;
                record.updatedAt = this.now();
                this.options.state.save((state) => {
                    const target = state.questions[record.callRef];
                    if (target === undefined)
                        return;
                    target.copyId = nextCopy;
                    target.updatedAt = this.now();
                });
                continue;
            }
            this.options.logger?.warn(`question delivery failed: ${failed instanceof Error ? failed.message : 'unknown error'}`);
            return false;
        }
        return false;
    }
    isExpired(record) {
        return this.now() - record.createdAt > this.options.questionTtlMs;
    }
    expire(callRef) {
        const record = this.options.state.state.questions[callRef];
        if (record === undefined || record.state !== 'open')
            return;
        record.state = 'expired';
        record.updatedAt = this.now();
        this.options.state.save();
        const pending = this.pending.get(callRef);
        if (pending !== undefined) {
            if (pending.timer !== undefined)
                clearTimeout(pending.timer);
            this.pending.delete(callRef);
            pending.reject(QUESTION_EXPIRED);
        }
        if (record.messageId === null)
            return;
        const marker = markerLine(record);
        const part = renderQuestionParts(record, this.options.maxTextChars)[0];
        const body = part?.text.endsWith(marker) === true ? part.text.slice(0, -marker.length) : part?.text;
        const edited = fitActionableText(`${(body ?? '❓ Question').trimEnd()}\n\n${OUTCOME.questionExpired}\n${marker}`, marker, this.options.maxTextChars);
        void this.options.outbox
            .editMessage(record.messageId, edited, {
            maxChars: this.options.maxTextChars,
            replyMarkup: null,
        })
            .catch(() => false);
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
