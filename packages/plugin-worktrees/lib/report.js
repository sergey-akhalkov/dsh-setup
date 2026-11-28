import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, open, readdir, readFile, realpath, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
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
export const REPORT_RETENTION = 14;
/** A report filename: `YYYYMMDDTHHMMSSmmmZ.json`, valid on Windows and sortable. */
const REPORT_NAME = /^\d{8}T\d{6}\d{3}Z\.json$/u;
/** Derive the stored filename from the sweep timestamp. */
export function reportName(at) {
    const iso = at.toISOString();
    return `${iso.replace(/[-:.]/gu, '').replace('Z', '')}Z.json`;
}
/** A stable directory id from the canonical common directory and its file ID. */
export function reportStoreId(canonicalCommonDir, fileId) {
    return createHash('sha256')
        .update(`${canonicalCommonDir}\u0000${fileId}`)
        .digest('hex')
        .slice(0, 32);
}
function errorText(error) {
    return error instanceof Error ? error.message : String(error);
}
/** One repository's machine-local report directory. */
export class ReportStore {
    primary;
    /** The latest write failure; cleared by a later successful write. */
    failure;
    options;
    /** A store-level failure such as an unwritable or checkout-local directory. */
    storeFailure;
    constructor(primary, options = {}) {
        this.primary = primary;
        this.options = options;
    }
    fail(at, message) {
        this.failure = { at, message };
    }
    unavailableMessage() {
        return 'the repository identity could not be established, so no report was written';
    }
    /** The Host-owned directory for this repository; undefined when unproven. */
    async directory(create) {
        if (this.options.unavailable === true || this.options.repositoryId === undefined) {
            return undefined;
        }
        const root = this.options.root ?? join(homedir(), '.dsh-setup', 'worktree-reports');
        const target = join(root, this.options.repositoryId);
        let rootReal;
        let checkouts;
        try {
            ;
            [rootReal, checkouts] = await Promise.all([
                realpath(root).catch(() => resolve(root)),
                Promise.all([this.primary, ...(this.options.checkouts ?? [])].map(async (path) => realpath(path).catch(() => resolve(path)))),
            ]);
        }
        catch (error) {
            this.storeFailure = `the report store could not be resolved: ${errorText(error)}`;
            return undefined;
        }
        const inside = (base, candidate) => {
            const rel = relative(base, candidate);
            return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
        };
        if (checkouts.some((checkout) => inside(checkout, rootReal))) {
            this.storeFailure = 'the report store resolves inside a checkout, so nothing was written';
            return undefined;
        }
        if (create) {
            try {
                await mkdir(target, { recursive: true });
            }
            catch (error) {
                this.storeFailure = `the report store directory could not be created: ${errorText(error)}`;
                return undefined;
            }
        }
        let targetReal;
        try {
            targetReal = await realpath(target);
        }
        catch {
            // A missing directory is not a write target; create mode would have made it.
            return undefined;
        }
        if (checkouts.some((checkout) => inside(checkout, targetReal))) {
            this.storeFailure = 'the report store resolves inside a checkout, so nothing was written';
            return undefined;
        }
        // Each repository id must be a direct child of the canonical Host root; a
        // junction to a sibling id would otherwise share one physical store.
        if (relative(rootReal, targetReal) !== this.options.repositoryId) {
            this.storeFailure = 'the report store directory is redirected, so nothing was written';
            return undefined;
        }
        return targetReal;
    }
    /** Re-prove the enrolled repository identity supplied by the Host wiring. */
    async identityHolds() {
        if (this.options.verify === undefined)
            return true;
        try {
            return await this.options.verify();
        }
        catch {
            return false;
        }
    }
    /** Write one report; returns false and records the failure instead of throwing. */
    async write(report) {
        const at = report.at;
        let name;
        try {
            name = reportName(new Date(report.at));
        }
        catch (error) {
            this.fail(at, `the report timestamp is invalid: ${errorText(error)}`);
            return false;
        }
        if (!(await this.identityHolds())) {
            this.fail(at, 'the repository identity changed, so nothing was written');
            return false;
        }
        const directory = await this.directory(true);
        if (directory === undefined) {
            this.fail(at, this.storeFailure ?? this.unavailableMessage());
            return false;
        }
        const target = join(directory, name);
        const temporary = join(directory, `.${name}.${randomUUID()}.tmp`);
        let created = false;
        try {
            // The store is Host-owned and outside every checkout; a unique temporary
            // name keeps a stale or pre-planted path from redirecting the write.
            const handle = await open(temporary, 'wx');
            created = true;
            try {
                await handle.writeFile(`${JSON.stringify(report, null, 2)}\n`, 'utf8');
            }
            finally {
                await handle.close();
            }
            await this.options.beforeStep?.('publish', name);
            if (!(await this.identityHolds())) {
                await unlink(temporary).catch(() => undefined);
                created = false;
                this.fail(at, 'the repository identity changed while the report was written');
                return false;
            }
            // Atomic publication without replacing an existing report: a same-
            // timestamp second sweep keeps the first record and surfaces its failure.
            await link(temporary, target);
            created = false;
            await unlink(temporary).catch(() => undefined);
        }
        catch (error) {
            if (created)
                await unlink(temporary).catch(() => undefined);
            this.fail(at, `the report could not be written: ${errorText(error)}`);
            return false;
        }
        try {
            await this.prune(directory);
        }
        catch (error) {
            this.fail(at, `the old reports could not be pruned: ${errorText(error)}`);
            return false;
        }
        return true;
    }
    /** The stored reports, newest first. */
    async list() {
        const directory = await this.directory(false);
        let names = [];
        if (directory === undefined) {
            if (this.options.unavailable === true || this.options.repositoryId === undefined) {
                if (this.failure === undefined)
                    this.fail(new Date().toISOString(), this.unavailableMessage());
                return [];
            }
            if (this.storeFailure !== undefined) {
                if (this.failure === undefined)
                    this.fail(new Date().toISOString(), this.storeFailure);
                return [];
            }
        }
        else {
            try {
                names = (await readdir(directory, { withFileTypes: true }))
                    .filter((entry) => entry.isFile() && REPORT_NAME.test(entry.name))
                    .map((entry) => entry.name)
                    .sort()
                    .reverse();
            }
            catch {
                names = [];
            }
        }
        if (!(await this.identityHolds())) {
            if (this.failure === undefined) {
                this.fail(new Date().toISOString(), 'the repository identity changed, so no history was read');
            }
            return [];
        }
        const reports = [];
        for (const name of names) {
            try {
                const parsed = JSON.parse(await readFile(join(directory, name), 'utf8'));
                if (isSweepReport(parsed))
                    reports.push(parsed);
            }
            catch {
                // A malformed or unreadable report is skipped, never fatal.
            }
        }
        // Read-only compatibility: reports from the former checkout-local store
        // remain visible, but are never written, migrated, or pruned by this store.
        const legacy = await this.legacyDirectory();
        if (legacy !== undefined) {
            for (const name of (await readdir(legacy, { withFileTypes: true }).catch(() => []))
                .filter((entry) => entry.isFile() && REPORT_NAME.test(entry.name))
                .map((entry) => entry.name)
                .sort()
                .reverse()) {
                try {
                    const parsed = JSON.parse(await readFile(join(legacy, name), 'utf8'));
                    if (isSweepReport(parsed))
                        reports.push(parsed);
                }
                catch {
                    // The legacy entry is ignored, never repaired.
                }
            }
        }
        if (!(await this.identityHolds())) {
            this.fail(new Date().toISOString(), 'the repository identity changed, so no history was returned');
            return [];
        }
        return reports.sort((left, right) => right.at.localeCompare(left.at));
    }
    /** The former checkout-local reports directory, only when it is inside the primary. */
    async legacyDirectory() {
        const candidate = join(this.primary, '.dsh', 'worktrees', 'reports');
        try {
            const [primaryReal, legacyReal] = await Promise.all([
                realpath(this.primary),
                realpath(candidate),
            ]);
            const expected = resolve(primaryReal, '.dsh', 'worktrees', 'reports');
            const same = process.platform === 'win32'
                ? legacyReal.toLowerCase() === expected.toLowerCase()
                : legacyReal === expected;
            return same ? legacyReal : undefined;
        }
        catch {
            return undefined;
        }
    }
    /** Keep only the newest {@link REPORT_RETENTION} recognized regular files. */
    async prune(directory) {
        const names = (await readdir(directory, { withFileTypes: true }))
            .filter((entry) => entry.isFile() && REPORT_NAME.test(entry.name))
            .map((entry) => entry.name)
            .sort()
            .reverse();
        for (const name of names.slice(REPORT_RETENTION)) {
            await this.options.beforeStep?.('prune', name);
            if (!(await this.identityHolds())) {
                throw new Error('the repository identity changed while the old reports were pruned');
            }
            const candidate = join(directory, name);
            const stats = await lstat(candidate).catch(() => undefined);
            if (stats === undefined || !stats.isFile()) {
                throw new Error('a report entry changed while the old reports were pruned');
            }
            await unlink(candidate);
        }
    }
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function isRow(value) {
    if (!isRecord(value))
        return false;
    return (typeof value.path === 'string' &&
        typeof value.status === 'string' &&
        typeof value.reason === 'string' &&
        (value.branch === undefined || typeof value.branch === 'string') &&
        (value.error === undefined || typeof value.error === 'string'));
}
function isRows(value) {
    return Array.isArray(value) && value.every(isRow);
}
function isSweepReport(value) {
    if (!isRecord(value))
        return false;
    return (typeof value.at === 'string' &&
        typeof value.trigger === 'string' &&
        (value.base === undefined || value.base === null || typeof value.base === 'string') &&
        isRows(value.removed) &&
        isRows(value.kept) &&
        isRows(value.failed) &&
        (value.error === undefined || typeof value.error === 'string'));
}
