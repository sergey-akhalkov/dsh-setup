import { type GitRunner } from './git.js';
/**
 * The engine-owned work-progress note, written by the `note` action to
 * `.dsh/workflows/notes/<change>.json`. The note is the only evidence that
 * lets a code-changing turn close with its task still unchecked: it is bound to
 * the worktree digest it was written against, so a later write makes it stale.
 * A serial note also names its lane and the session that wrote it, so the
 * workflow lane gate treats that one lane as the serial decision only for the
 * writing session.
 */
/** Where the engine keeps its progress note. */
export declare const NOTES_DIR = ".dsh/workflows/notes";
export type ProgressStatus = 'in-progress' | 'blocked';
export declare const PROGRESS_STATUSES: readonly ProgressStatus[];
export interface ProgressNote {
    readonly taskId: string;
    readonly status: ProgressStatus;
    readonly reason: string;
    readonly worktreeDigest: string;
    readonly time: string;
    /** The lane the note decided serial; absent on a legacy note or outside a lane. */
    readonly lane?: string;
    /** The session whose serial decision the lane is; absent on a legacy note. */
    readonly session?: string;
}
export interface NoteInput {
    readonly change: string;
    readonly task: string;
    readonly status: ProgressStatus;
    readonly reason?: string;
}
/** The workspace-relative note path of one change. */
export declare function notePathFor(change: string): string;
/** Parse one note; a malformed document is undefined, never a partial note. */
export declare function parseProgressNote(value: unknown): ProgressNote | undefined;
/** The engine's note for a change, or undefined when absent or malformed. */
export declare function readProgressNote(workspace: string, change: string): Promise<ProgressNote | undefined>;
/** Where the engine keeps one serial decision per lane, beside the note. */
export declare const SERIAL_DIR = ".dsh/workflows/notes/serial";
/** One lane's serial decision; the note file holds only the newest lane. */
export interface SerialDecision {
    readonly change: string;
    readonly session: string;
    readonly lane: string;
    readonly taskId: string;
    readonly reason: string;
    readonly time: string;
}
/** Parse one serial decision; a malformed document is undefined */
export declare function parseSerialDecision(value: unknown): SerialDecision | undefined;
/** The workspace-relative path of one session's decision for one lane. */
export declare function serialDecisionPath(change: string, session: string, lane: string): string;
/** The calling session's serial decisions for one change. */
export declare function readSerialDecisions(workspace: string, change: string, session: string): Promise<SerialDecision[]>;
export interface WrittenNote {
    readonly text: string;
    readonly note: ProgressNote;
    /** The lane title the note decided serial, when it named a lane. */
    readonly lane?: string;
}
/**
 * Write the engine's progress note. The worktree digest is captured now, so the
 * note authorizes only the worktree it was written against. An unreadable
 * tasks.md or an uncomputable digest refuses the note instead of writing
 * evidence the gates could never accept.
 */
export declare function writeProgressNote(workspace: string, input: NoteInput, options?: {
    readonly runGit?: GitRunner;
    readonly now?: number;
    /** The writing session, so the lane decision is bound to it. */
    readonly session?: string;
}): Promise<WrittenNote>;
