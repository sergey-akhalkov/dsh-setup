/**
 * Journaled prompt admission: validate before journaling, resolve the thread to
 * a DSH session id, admit through the controller, require a true flush, and
 * classify terminal versus retryable refusals.
 */
import type { InboxEntry } from './state.js';
import type { SessionControllerLike, SessionsLike } from './surfaces.js';
/** The result of trying one journaled prompt. */
export type AdmissionResult = {
    readonly kind: 'delivered';
} | {
    readonly kind: 'archived';
} | {
    readonly kind: 'terminal';
    readonly notice: string;
} | {
    readonly kind: 'retryable';
    readonly notice: string;
};
/** Journal seams. */
export interface JournalOptions {
    readonly controller: SessionControllerLike | undefined;
    readonly sessions: SessionsLike | undefined;
    readonly sessionExists: (sessionId: string) => Promise<boolean>;
    /** Rechecked after the existence await, immediately before admission. */
    readonly isArchived?: (sessionId: string) => boolean;
    readonly warn?: (message: string) => void;
}
/** Prompt text validation used before journaling and again before admission. */
export declare function isValidPromptText(text: string | undefined): text is string;
/** Whether an admission rejection means the persisted session is gone. */
export declare function isAbsentSessionError(error: unknown): boolean;
/** Whether an admission rejection is a permanent request-validation failure. */
export declare function isInvalidRequestError(error: unknown): boolean;
/** Prompt admission for the durable journal. */
export declare class Journal {
    private readonly options;
    /** The DSH controller requires an abort signal for every admission. */
    private readonly abort;
    constructor(options: JournalOptions);
    /** Abort the in-flight admission on unload. */
    stop(): void;
    /** Try one staged prompt. It never mutates state; the caller settles the entry. */
    admit(entry: InboxEntry): Promise<AdmissionResult>;
}
