/** The human label for a session that has no usable host title. */
export declare const UNTITLED = "Untitled";
/** A stored fallback from an older bridge or a host-provided "Session ..." value. */
export declare function isFallbackTitle(title: string | undefined): boolean;
/** Resolve one user-visible session title; never expose a raw session-id fragment. */
export declare function displayTitle(title: string | undefined): string;
