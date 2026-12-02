/**
 * The persistent sweep report: one JSON file per sweep under the machine-local
 * Host state directory
 * `~/.dsh-setup/worktree-reports/<stable repository id>/`, named by the sweep
 * time in a Windows-safe form, pruned to the last {@link REPORT_RETENTION}
 * recognized reports.
 *
 * The directory is keyed by the enrolled repository's canonical common
 * directory and filesystem identity. It is never inside a workspace checkout,
 * so a checkout path, junction, or replacement cannot redirect publication,
 * pruning, or History reads. A repository whose identity cannot be established
 * writes nothing and surfaces the failure.
 */
/** The number of reports the store keeps across restarts. */
export declare const REPORT_RETENTION = 14;
/** One worktree row of a report. */
export interface ReportRow {
    readonly path: string;
    readonly branch?: string;
    readonly status: string;
    readonly reason: string;
    readonly error?: string;
}
/** One sweep as it is stored and shown. */
export interface SweepReport {
    /** Full ISO timestamp; the filename derives from it. */
    readonly at: string;
    readonly trigger: string;
    /** The base branch, or null when no base resolved for that sweep. */
    readonly base?: string | null;
    readonly removed: readonly ReportRow[];
    readonly kept: readonly ReportRow[];
    readonly failed: readonly ReportRow[];
    /** Present when the sweep could not read the repository at all. */
    readonly error?: string;
}
/** The latest report write failure, kept for the Host lifetime. */
export interface ReportFailure {
    readonly at: string;
    readonly message: string;
}
/** Derive the stored filename from the sweep timestamp. */
export declare function reportName(at: Date): string;
/** A stable directory id from the canonical common directory and its file ID. */
export declare function reportStoreId(canonicalCommonDir: string, fileId: string): string;
/** Construction options for one retained store. */
export interface ReportStoreOptions {
    /** Override the machine-local state root; tests use a throwaway directory. */
    readonly root?: string;
    /** The stable enrolled-repository id; absent means the identity is unproven. */
    readonly repositoryId?: string;
    /** Refuse every write and read because the repository identity is unknown. */
    readonly unavailable?: boolean;
    /** Every checkout of the repository; the store must be outside all of them. */
    readonly checkouts?: readonly string[];
    /**
     * Re-read the repository's current checkouts before every store access. The
     * enrolment-time list can go stale when a checkout is added near the store;
     * a failed refresh refuses the access instead of trusting old boundaries.
     */
    readonly refreshCheckouts?: () => Promise<readonly string[]>;
    /** Re-prove the enrolled repository identity before writing or pruning. */
    readonly verify?: () => Promise<boolean>;
    /** Test seam: runs after the directory check and before a publish or prune step. */
    readonly beforeStep?: (step: 'publish' | 'prune', name: string) => Promise<void>;
}
/** One repository's machine-local report directory. */
export declare class ReportStore {
    readonly primary: string;
    /** The latest write failure; cleared by a later successful write. */
    failure: ReportFailure | undefined;
    /** The latest read diagnostic; kept apart from the write-failure record. */
    readFailure: ReportFailure | undefined;
    private readonly options;
    /** A store-level failure such as an unwritable or checkout-local directory. */
    private storeFailure;
    constructor(primary: string, options?: ReportStoreOptions);
    private fail;
    private readFail;
    private unavailableMessage;
    /** The Host-owned directory for this repository; undefined when unproven. */
    private directory;
    /** Re-prove the enrolled repository identity supplied by the Host wiring. */
    /**
     * Whether any ancestor of the path is a Git checkout, enrolled or not. The
     * enrolled-repository list cannot see a store placed inside another
     * repository's checkout, so the filesystem itself is the boundary.
     */
    private insideAnyCheckout;
    private identityHolds;
    /** Write one report; returns false and records the failure instead of throwing. */
    write(report: SweepReport): Promise<boolean>;
    /** The stored reports, newest first. */
    list(): Promise<SweepReport[]>;
    /** The former checkout-local reports directory, only when it is inside the primary. */
    private legacyDirectory;
    /** Keep only the newest {@link REPORT_RETENTION} recognized regular files. */
    private prune;
}
