/** What the durable store knows about one settled child. */
export type RetiredRootLookup = {
    readonly status: 'root';
    readonly root: string;
} | {
    readonly status: 'missing';
} | {
    readonly status: 'unreadable';
};
/** The root a settled child held, from the durable store. */
export declare function retiredRootOf(workspace: string, child: string): Promise<RetiredRootLookup>;
/** Record that a child settled in a checkout; false means the record is missing. */
export declare function rememberRetiredRoot(workspace: string, child: string, root: string): Promise<boolean>;
/** A resumed child holds its root again: its settled entry is stale. */
export declare function forgetRetiredRoot(workspace: string, child: string): Promise<void>;
