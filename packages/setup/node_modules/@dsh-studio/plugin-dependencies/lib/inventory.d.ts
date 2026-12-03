/**
 * The committed dependency inventory's shape and structural validation. The
 * inventory is the single authoritative list; `pnpm gen` embeds the validated
 * value into the Host module, and `validate:repo` proves agreement with every
 * owning document. This module has no runtime imports so the scripts and the
 * Host share exactly one schema.
 */
/** One of the five comparison shapes. */
export type RowShape = 'release' | 'commit' | 'fork' | 'range' | 'presence';
/** The page's three groups. */
export type RowGroup = 'bundled' | 'runtime' | 'engine';
/** Where a refresh happens. */
export type UpdateClass = 'script' | 'edit' | 'machine';
/** Where a row's newest value comes from. */
export type Source = {
    readonly kind: 'npm';
    readonly package: string;
} | {
    readonly kind: 'pypi';
    readonly package: string;
} | {
    readonly kind: 'github';
    readonly repository: string;
} | {
    readonly kind: 'nodejs';
};
/** One declared installation location a presence lookup may consult. */
export type PresenceLocationKind = 'path' | 'home-bin' | 'uv-tool-bin' | 'uv-tool-venv';
/** A command and the locations that may hold its executable. */
export interface PresenceSpec {
    readonly command: string;
    readonly locations: readonly PresenceLocationKind[];
}
/** A fork's upstream identity and the bundled runtime dependency its NOTICE names. */
export interface ForkSpec {
    readonly upstream: string;
    readonly notice: string;
    readonly bundled: ReadonlyArray<{
        readonly package: string;
        readonly version: string;
    }>;
}
/** The document that owns a row's value, and the readable field inside it. */
export interface Owner {
    readonly document: string;
    readonly field?: string;
}
/** The exact refresh instruction. */
export interface Update {
    readonly class: UpdateClass;
    readonly command: string;
    readonly followUp: readonly string[];
}
/** One inventory row. */
export interface InventoryRow {
    readonly id: string;
    readonly name: string;
    readonly group: RowGroup;
    readonly shape: RowShape;
    /** The installed/pinned value, or null when nothing is pinned. */
    readonly pinned: string | null;
    /** The declared compatibility window for a release row, or the window itself for a range row. */
    readonly range?: string | null;
    /** True for the one row whose range admits prerelease candidates. */
    readonly includePrerelease?: boolean;
    /** The running runtime a range row measures; required for `range`. */
    readonly runtime?: 'dsh' | 'node';
    readonly source: Source;
    readonly owner: Owner;
    readonly update: Update;
    /** One line on what makes the refresh risky. */
    readonly risk: string;
    /** Present on a presence row, and optionally on a versioned row to report machine presence separately. */
    readonly presence?: PresenceSpec;
    /** Present on a fork row. */
    readonly fork?: ForkSpec;
    /** Package names a row stands for when another row's pin moves with it. */
    readonly covers?: Readonly<Record<string, string>>;
}
/** One prerequisite the inventory promises to cover. */
export interface PrerequisiteCoverage {
    readonly id: string;
    readonly document: string;
    readonly command: string;
}
/** Packages and host requirements deliberately left out, each with its reason. */
export interface Exclusions {
    readonly build: ReadonlyArray<{
        readonly package: string;
        readonly reason: string;
    }>;
    readonly host: ReadonlyArray<{
        readonly name: string;
        readonly reason: string;
    }>;
}
/** The whole document. */
export interface Inventory {
    readonly version: 1;
    readonly prerequisiteCoverage: readonly PrerequisiteCoverage[];
    readonly exclusions: Exclusions;
    readonly rows: readonly InventoryRow[];
}
/** Validate and detach an inventory document; throws with the exact field path. */
export declare function readInventory(value: unknown): Inventory;
