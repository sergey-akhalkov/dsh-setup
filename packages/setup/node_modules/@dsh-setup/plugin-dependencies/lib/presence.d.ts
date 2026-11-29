/**
 * Presence lookup over declared installation locations. Absence needs
 * evidence: only `ENOENT`/`ENOTDIR` confirms a location absent, any other stat
 * error makes the lookup indeterminate, and a confirmed executable at any later
 * location wins over an earlier denial. No process is spawned.
 */
import type { PresenceLocationKind } from './inventory.js';
/** One presence outcome. */
export interface PresenceResult {
    readonly state: 'installed' | 'not-installed' | 'could-not-check';
    /** The resolved executable path when installed. */
    readonly path?: string;
}
/** The environment and guarded stat the lookup consults. */
export interface PresenceEnvironment {
    readonly platform: NodeJS.Platform;
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly home: string;
    /** Resolves a file stat, or rejects with the filesystem error. */
    readonly stat: (path: string) => Promise<{
        isFile(): boolean;
    }>;
}
/** The real machine environment. */
export declare function systemPresenceEnvironment(): PresenceEnvironment;
/** Candidate executable paths for one declared location, in precedence order. */
export declare function candidatesFor(command: string, location: PresenceLocationKind, environment: PresenceEnvironment): string[];
/**
 * Resolve one command against every declared location.
 * @param command - plain executable name.
 * @param locations - declared locations, each expanded to candidates.
 * @param environment - injected platform, environment, home, and guarded stat.
 * @returns the installed path, a confirmed absence, or could not check.
 */
export declare function resolvePresence(command: string, locations: readonly PresenceLocationKind[], environment: PresenceEnvironment, deadline?: () => number): Promise<PresenceResult>;
