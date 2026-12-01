/** The root a settled child held, from the durable store. */
export declare function retiredRootOf(workspace: string, child: string): Promise<string | undefined>;
/** Record that a child settled in a checkout. */
export declare function rememberRetiredRoot(workspace: string, child: string, root: string): Promise<void>;
/** A resumed child holds its root again: its settled entry is stale. */
export declare function forgetRetiredRoot(workspace: string, child: string): Promise<void>;
