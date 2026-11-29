/**
 * The dependency dashboard's local version evaluator: a strict `x.y.z` with an
 * optional prerelease, range normalization for the four shapes the owning
 * documents use, and node-semver's prerelease gate. No runtime dependency:
 * the conformance test compares this evaluator with the repository's `semver`
 * devDependency over the boundary fixture.
 */
/** One parsed semantic version without build metadata. */
export interface Version {
    readonly major: number;
    readonly minor: number;
    readonly patch: number;
    /** Dot-separated prerelease identifiers; empty for a release. */
    readonly prerelease: readonly string[];
}
/** One normalized comparator: `>=`/`>` floor or `<` ceiling. */
export interface Bound {
    readonly operator: '>=' | '>' | '<';
    readonly version: Version;
    /**
     * True for a partial bound (`<25`, `<25.0`) and a tilde/caret ceiling: its
     * filled tuple excludes prereleases of that tuple, like semver's `-0` form.
     */
    readonly partial?: boolean;
}
/** A normalized `>=a <b` window; the ceiling is always exclusive. */
export interface NormalizedRange {
    readonly floor: Bound;
    readonly ceiling: Bound;
}
/** Parse a semantic version's exact text, rejecting anything else. */
export declare function parseVersion(text: string): Version | undefined;
/** True when the text is one accepted version string. */
export declare function validVersionText(text: string): boolean;
/** Render a parsed version back to its canonical text. */
export declare function formatVersion(version: Version): string;
/** Standard semver precedence: negative, zero, or positive. */
export declare function compareVersions(left: Version, right: Version): number;
/** True when either version is a prerelease. */
export declare function isPrerelease(version: Version): boolean;
/** Parse one comparator bound, filling omitted numeric parts. */
export declare function normalizeBound(text: string): Bound | undefined;
/**
 * Normalize one range to `>=floor <ceiling`. Accepted forms are the two-bound
 * comparator form and the tilde/caret shorthands; any other syntax is refused.
 */
export declare function normalizeRange(text: string): NormalizedRange | undefined;
/**
 * Test a version against a normalized range with node-semver's prerelease
 * rule: a prerelease candidate satisfies only when a comparator names the same
 * `x.y.z` tuple with a prerelease, unless the row declares the include mode.
 */
export declare function satisfiesRange(version: Version, range: NormalizedRange, includePrerelease?: boolean): boolean;
/** The running version's position against a declared window. */
export type RangePosition = 'below' | 'inside' | 'outside' | 'at-or-above' | 'invalid';
/** Classify a running version against the declared range text. */
export declare function rangePosition(running: string, rangeText: string, includePrerelease?: boolean): RangePosition;
/** True for a display-safe Git tag: slash and plus allowed, bounded length. */
export declare function validTagText(text: string): boolean;
/** True only for an `https` URL without credentials or whitespace/control text. */
export declare function validHttpsUrl(text: string): boolean;
/** The highest version in a list, or undefined for an empty/invalid list. */
export declare function newestVersion(versions: readonly string[]): Version | undefined;
