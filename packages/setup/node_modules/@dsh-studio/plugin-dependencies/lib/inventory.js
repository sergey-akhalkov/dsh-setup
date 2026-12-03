/**
 * The committed dependency inventory's shape and structural validation. The
 * inventory is the single authoritative list; `pnpm gen` embeds the validated
 * value into the Host module, and `validate:repo` proves agreement with every
 * owning document. This module has no runtime imports so the scripts and the
 * Host share exactly one schema.
 */
const ROW_SHAPES = new Set(['release', 'commit', 'fork', 'range', 'presence']);
const ROW_GROUPS = new Set(['bundled', 'runtime', 'engine']);
const UPDATE_CLASSES = new Set(['script', 'edit', 'machine']);
const LOCATION_KINDS = new Set([
    'path',
    'home-bin',
    'uv-tool-bin',
    'uv-tool-venv',
]);
const ROW_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const COMMIT = /^[0-9a-f]{40}$/u;
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function text(value, at) {
    if (typeof value !== 'string' || value.trim() === '')
        throw new Error(`${at} must be a non-empty string`);
    return value;
}
function optionalText(value, at) {
    if (value === undefined || value === null)
        return undefined;
    return text(value, at);
}
function documentPath(value, at) {
    const path = text(value, at).replaceAll('\\', '/');
    if (path.startsWith('/') || /^[A-Za-z]:\//u.test(path) || path.split('/').includes('..')) {
        throw new Error(`${at} must be a repository-relative path: ${path}`);
    }
    return path;
}
function stringList(value, at) {
    if (!Array.isArray(value))
        throw new Error(`${at} must be a list`);
    return value.map((entry, index) => text(entry, `${at}[${String(index)}]`));
}
function onlyKeys(value, allowed, at) {
    for (const key of Object.keys(value)) {
        if (!allowed.includes(key))
            throw new Error(`${at}: unknown field "${key}"`);
    }
}
function readSource(value, at, shape) {
    if (!isRecord(value))
        throw new Error(`${at} must be an object`);
    const kind = text(value.kind, `${at}.kind`);
    if (kind === 'npm' || kind === 'pypi') {
        onlyKeys(value, ['kind', 'package'], at);
        return { kind, package: text(value.package, `${at}.package`) };
    }
    if (kind === 'github') {
        onlyKeys(value, ['kind', 'repository'], at);
        const repository = text(value.repository, `${at}.repository`);
        if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(repository)) {
            throw new Error(`${at}.repository must be owner/repo: ${repository}`);
        }
        return { kind, repository };
    }
    if (kind === 'nodejs') {
        onlyKeys(value, ['kind'], at);
        if (shape !== 'range' && shape !== 'release') {
            throw new Error(`${at}: a nodejs source belongs to a range row`);
        }
        return { kind };
    }
    throw new Error(`${at}.kind must be npm, pypi, github, or nodejs`);
}
function readPresence(value, at) {
    if (!isRecord(value))
        throw new Error(`${at} must be an object`);
    onlyKeys(value, ['command', 'locations'], at);
    const command = text(value.command, `${at}.command`);
    if (!/^[A-Za-z0-9._-]+$/u.test(command))
        throw new Error(`${at}.command is not a plain command name`);
    const locations = stringList(value.locations, `${at}.locations`);
    for (const location of locations) {
        if (!LOCATION_KINDS.has(location))
            throw new Error(`${at}.locations: unknown location "${location}"`);
    }
    if (locations.length === 0)
        throw new Error(`${at}.locations must not be empty`);
    return { command, locations: locations };
}
function readFork(value, at) {
    if (!isRecord(value))
        throw new Error(`${at} must be an object`);
    onlyKeys(value, ['upstream', 'notice', 'bundled'], at);
    const bundled = value.bundled;
    if (!Array.isArray(bundled))
        throw new Error(`${at}.bundled must be a list`);
    return {
        upstream: text(value.upstream, `${at}.upstream`),
        notice: documentPath(value.notice, `${at}.notice`),
        bundled: bundled.map((entry, index) => {
            const entryAt = `${at}.bundled[${String(index)}]`;
            if (!isRecord(entry))
                throw new Error(`${entryAt} must be an object`);
            onlyKeys(entry, ['package', 'version'], entryAt);
            return {
                package: text(entry.package, `${entryAt}.package`),
                version: text(entry.version, `${entryAt}.version`),
            };
        }),
    };
}
function readRow(value, index) {
    const at = `rows[${String(index)}]`;
    if (!isRecord(value))
        throw new Error(`${at} must be an object`);
    onlyKeys(value, [
        'id',
        'name',
        'group',
        'shape',
        'pinned',
        'range',
        'includePrerelease',
        'runtime',
        'source',
        'owner',
        'update',
        'risk',
        'presence',
        'fork',
        'covers',
    ], at);
    const id = text(value.id, `${at}.id`);
    if (!ROW_ID.test(id))
        throw new Error(`${at}.id must be kebab-case: ${id}`);
    const group = text(value.group, `${at}.group`);
    if (!ROW_GROUPS.has(group))
        throw new Error(`${at}.group must be bundled, runtime, or engine`);
    const shape = text(value.shape, `${at}.shape`);
    if (!ROW_SHAPES.has(shape))
        throw new Error(`${at}.shape must be one of the five shapes`);
    const source = readSource(value.source, `${at}.source`, shape);
    if (!isRecord(value.owner))
        throw new Error(`${at}.owner must be an object`);
    onlyKeys(value.owner, ['document', 'field'], `${at}.owner`);
    const owner = {
        document: documentPath(value.owner.document, `${at}.owner.document`),
        ...(value.owner.field === undefined
            ? {}
            : { field: text(value.owner.field, `${at}.owner.field`) }),
    };
    if (!isRecord(value.update))
        throw new Error(`${at}.update must be an object`);
    onlyKeys(value.update, ['class', 'command', 'followUp'], `${at}.update`);
    const updateClass = text(value.update.class, `${at}.update.class`);
    if (!UPDATE_CLASSES.has(updateClass)) {
        throw new Error(`${at}.update.class must be script, edit, or machine`);
    }
    const update = {
        class: updateClass,
        command: text(value.update.command, `${at}.update.command`),
        followUp: stringList(value.update.followUp, `${at}.update.followUp`),
    };
    const pinned = value.pinned === null || value.pinned === undefined ? null : text(value.pinned, `${at}.pinned`);
    const range = optionalText(value.range, `${at}.range`) ?? null;
    if (value.includePrerelease !== undefined && typeof value.includePrerelease !== 'boolean') {
        throw new Error(`${at}.includePrerelease must be a boolean`);
    }
    const runtime = value.runtime;
    if (runtime !== undefined && runtime !== 'dsh' && runtime !== 'node') {
        throw new Error(`${at}.runtime must be dsh or node`);
    }
    if (shape === 'commit' && (pinned === null || !COMMIT.test(pinned))) {
        throw new Error(`${at}.pinned must be a 40-hex commit`);
    }
    if (shape === 'presence' && pinned !== null)
        throw new Error(`${at}: a presence row is unpinned`);
    if (shape === 'range') {
        if (range === null)
            throw new Error(`${at}.range is required for a range row`);
        if (runtime === undefined)
            throw new Error(`${at}.runtime is required for a range row`);
        if (pinned !== null)
            throw new Error(`${at}: a range row compares the running runtime, not a pin`);
    }
    if (shape === 'fork' && value.fork === undefined)
        throw new Error(`${at}.fork is required`);
    if (value.fork !== undefined && shape !== 'fork')
        throw new Error(`${at}.fork belongs to a fork row`);
    const presence = value.presence === undefined ? undefined : readPresence(value.presence, `${at}.presence`);
    if (shape === 'presence' && presence === undefined) {
        throw new Error(`${at}.presence is required for a presence row`);
    }
    if (value.covers !== undefined) {
        if (!isRecord(value.covers))
            throw new Error(`${at}.covers must be an object`);
        for (const [name, version] of Object.entries(value.covers)) {
            text(name, `${at}.covers key`);
            text(version, `${at}.covers.${name}`);
        }
    }
    return {
        id,
        name: text(value.name, `${at}.name`),
        group: group,
        shape,
        pinned,
        ...(range === null ? {} : { range }),
        ...(value.includePrerelease === undefined
            ? {}
            : { includePrerelease: value.includePrerelease }),
        ...(runtime === undefined ? {} : { runtime: runtime }),
        source,
        owner,
        update,
        risk: text(value.risk, `${at}.risk`),
        ...(presence === undefined ? {} : { presence }),
        ...(value.fork === undefined ? {} : { fork: readFork(value.fork, `${at}.fork`) }),
        ...(value.covers === undefined
            ? {}
            : {
                covers: Object.fromEntries(Object.entries(value.covers).map(([name, version]) => [
                    name,
                    text(version, `${at}.covers.${name}`),
                ])),
            }),
    };
}
/** Validate and detach an inventory document; throws with the exact field path. */
export function readInventory(value) {
    if (!isRecord(value))
        throw new Error('dependencies.yml must be an object');
    onlyKeys(value, ['version', 'prerequisiteCoverage', 'exclusions', 'rows'], 'inventory');
    if (value.version !== 1)
        throw new Error('inventory.version must be 1');
    if (!Array.isArray(value.rows))
        throw new Error('inventory.rows must be a list');
    const ids = new Set();
    const rows = value.rows.map((entry, index) => {
        const row = readRow(entry, index);
        if (ids.has(row.id))
            throw new Error(`duplicate row id "${row.id}"`);
        ids.add(row.id);
        return row;
    });
    if (!Array.isArray(value.prerequisiteCoverage)) {
        throw new Error('inventory.prerequisiteCoverage must be a list');
    }
    const coverage = value.prerequisiteCoverage.map((entry, index) => {
        const at = `prerequisiteCoverage[${String(index)}]`;
        if (!isRecord(entry))
            throw new Error(`${at} must be an object`);
        onlyKeys(entry, ['id', 'document', 'command'], at);
        return {
            id: text(entry.id, `${at}.id`),
            document: documentPath(entry.document, `${at}.document`),
            command: text(entry.command, `${at}.command`),
        };
    });
    if (!isRecord(value.exclusions))
        throw new Error('inventory.exclusions must be an object');
    onlyKeys(value.exclusions, ['build', 'host'], 'inventory.exclusions');
    if (!Array.isArray(value.exclusions.build))
        throw new Error('inventory.exclusions.build must be a list');
    if (!Array.isArray(value.exclusions.host))
        throw new Error('inventory.exclusions.host must be a list');
    const build = value.exclusions.build.map((entry, index) => {
        const at = `inventory.exclusions.build[${String(index)}]`;
        if (!isRecord(entry))
            throw new Error(`${at} must be an object`);
        onlyKeys(entry, ['package', 'reason'], at);
        return {
            package: text(entry.package, `${at}.package`),
            reason: text(entry.reason, `${at}.reason`),
        };
    });
    const host = value.exclusions.host.map((entry, index) => {
        const at = `inventory.exclusions.host[${String(index)}]`;
        if (!isRecord(entry))
            throw new Error(`${at} must be an object`);
        onlyKeys(entry, ['name', 'reason'], at);
        return { name: text(entry.name, `${at}.name`), reason: text(entry.reason, `${at}.reason`) };
    });
    return {
        version: 1,
        prerequisiteCoverage: coverage,
        exclusions: { build, host },
        rows,
    };
}
