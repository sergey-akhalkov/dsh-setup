/**
 * The persistent sweep report: one JSON file per sweep under
 * `<primary checkout>/.dsh/worktrees/reports/`, named by the sweep time in a
 * Windows-safe form, pruned to the last {@link REPORT_RETENTION} recognized
 * reports.
 *
 * The store never follows a report directory outside the primary checkout: a
 * junction or symlink that escapes it writes and prunes nothing. A failed write
 * is remembered in memory and never changes a removal decision.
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
/** One repository's report directory; constructed once per Git common directory. */
export declare class ReportStore {
    readonly primary: string;
    /** The latest write failure; cleared by a later successful write. */
    failure: ReportFailure | undefined;
    constructor(primary: string);
    /** The reports directory when it is provably inside the primary checkout. */
    private directory;
    private fail;
    /** Write one report; returns false and records the failure instead of throwing. */
    write(report: SweepReport): Promise<boolean>;
    /** The stored reports, newest first. */
    list(): Promise<SweepReport[]>;
    /** Keep only the newest {@link REPORT_RETENTION} recognized regular files. */
    private prune;
}
/** A stored report the store is willing to show. */
export declare function isSweepReport(value: unknown): value is SweepReport;
