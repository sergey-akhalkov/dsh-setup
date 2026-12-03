/** The human label for a session that has no usable host title. */
export declare const UNTITLED = "Untitled";
/**
 * A stored fallback from an older bridge or a host-provided bare legacy id.
 * The session identity pins the fragment; without it, only the old eight-hex
 * fragment shape is legacy, so ordinary titles such as "Session timeout" stay.
 */
export declare function isFallbackTitle(title: string | undefined, sessionId?: string): boolean;
/** Resolve one user-visible session title; never expose a raw session-id fragment. */
export declare function displayTitle(title: string | undefined, sessionId?: string): string;
