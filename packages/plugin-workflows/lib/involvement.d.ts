export declare function involvementPath(workspace: string, session: string): string;
export declare function readInvolvement(workspace: string, session: string): Promise<readonly string[]>;
/**
 * The session's involved changes; undefined when the record exists but could not
 * be read, so a caller can retry instead of treating it as an empty record.
 */
export declare function readInvolvementResult(workspace: string, session: string): Promise<readonly string[] | undefined>;
export declare function writeInvolvement(workspace: string, session: string, changes: readonly string[]): Promise<void>;
