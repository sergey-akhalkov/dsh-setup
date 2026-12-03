/**
 * Durable session involvement: the changes a session edited or created, kept
 * outside the run store so a restarted host can still evaluate an involvement
 * condition for the same session. A session may touch more than one change
 * before a turn closes, so the record is a set.
 */
export declare const SESSION_ID: RegExp;
export declare function involvementPath(workspace: string, session: string): string;
export declare function readInvolvement(workspace: string, session: string): Promise<readonly string[]>;
/**
 * The session's involved changes; undefined when the record exists but could not
 * be read, so a caller can retry instead of treating it as an empty record.
 */
export declare function readInvolvementResult(workspace: string, session: string): Promise<readonly string[] | undefined>;
export declare function writeInvolvement(workspace: string, session: string, changes: readonly string[]): Promise<void>;
