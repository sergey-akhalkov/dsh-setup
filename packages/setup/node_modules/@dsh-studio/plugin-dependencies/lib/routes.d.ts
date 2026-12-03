/**
 * The one read-only Host route: `GET /api/plugins/dsh-studio-dependencies/list`.
 * The first plain read starts the once-per-run check and shares it; later plain
 * reads return the completed snapshot. `?refresh=1` starts exactly one new
 * check and returns its result. A failed check keeps the previous snapshot.
 */
import { type CheckOutcome, type CheckRow } from './check.js';
import type { Inventory, InventoryRow } from './inventory.js';
import { type PresenceEnvironment } from './presence.js';
import { CheckBudget, type Fetcher } from './sources.js';
/** The route the Client registration starts and the page reads. */
export declare const DEPENDENCIES_ROUTE = "/api/plugins/dsh-studio-dependencies/list";
/** One exact Fetch route of the Host Connection service. */
export interface FetchRoute {
    readonly path: string;
    readonly methods: readonly string[];
    readonly requestBody: 'buffered';
    fetch(request: Request): Promise<Response>;
}
/** One row as the page receives it: the check result plus the bundled row detail. */
export interface WireRow extends CheckRow {
    readonly name: string;
    readonly group: InventoryRow['group'];
    readonly shape: InventoryRow['shape'];
    readonly range: string | null;
    readonly owner: InventoryRow['owner'];
    readonly update: InventoryRow['update'];
    readonly risk: string;
}
/** The route's stable payload. */
export interface SnapshotPayload {
    /** Completion time of the last successful check, or null before one has completed. */
    readonly checkedAt: string | null;
    /** When the most recent check attempt started. */
    readonly lastAttemptAt: string | null;
    /** True when the most recent attempt failed and the previous snapshot was kept. */
    readonly lastAttemptFailed: boolean;
    /** True when every source-backed row failed. */
    readonly degraded: boolean;
    /** The latest evaluated rows; range and presence facts are fresh even after an outage. */
    readonly rows: readonly WireRow[];
    /** The last fully successful check, kept available with its timestamp. */
    readonly previous: {
        readonly checkedAt: string;
        readonly rows: readonly WireRow[];
    } | null;
}
/** Knobs the tests and the real Host inject. */
export interface DependenciesRouteOptions {
    readonly inventory?: Inventory;
    readonly fetcher?: Fetcher;
    readonly presence?: PresenceEnvironment;
    readonly runtimeVersion?: string;
    readonly nodeVersion?: string;
    readonly inFlight?: number;
    readonly perRequestMs?: number;
    readonly totalMs?: number;
    readonly now?: () => number;
    /** Full-check seam; defaults to the real evaluator. */
    readonly evaluate?: (parameters: {
        inventory: Inventory;
        budget: CheckBudget;
        runtimes: {
            dsh?: string;
            node: string;
        };
        presence: PresenceEnvironment;
        now: () => Date;
    }) => Promise<CheckOutcome>;
}
/** The route plus its state, for tests and for the Host registration. */
export interface DependenciesRouteHost {
    readonly route: FetchRoute;
    read(options?: {
        readonly dsh?: string;
    }): Promise<SnapshotPayload>;
    refresh(options?: {
        readonly dsh?: string;
    }): Promise<SnapshotPayload>;
}
/** Merge the bundled row detail into an evaluated outcome for the page and the acceptance test. */
export declare function buildWireRows(inventory: Inventory, outcome: CheckOutcome | undefined): WireRow[];
/**
 * Build the route and its once-per-run state.
 * @param options - injected inventory, fetcher, clock, and budget knobs.
 * @returns the route and its read/refresh operations.
 */
export declare function createDependenciesRoute(options?: DependenciesRouteOptions): DependenciesRouteHost;
export type { PresenceFact, RowState } from './check.js';
