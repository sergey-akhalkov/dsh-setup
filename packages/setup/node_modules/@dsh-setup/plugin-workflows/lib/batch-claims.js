export function createBatchClaims() {
    const pending = new Map();
    /** Each batch owns its own claimed units, so overlapping batches never overwrite. */
    const claims = new Map();
    const slot = (workspace, batch) => `${workspace}\u0000${String(batch)}`;
    return {
        begin(workspace, batch) {
            if (batch === undefined)
                return;
            const key = slot(workspace, batch);
            pending.set(key, (pending.get(key) ?? 0) + 1);
        },
        finish(workspace, batch) {
            if (batch === undefined)
                return;
            const key = slot(workspace, batch);
            const left = (pending.get(key) ?? 1) - 1;
            if (left > 0) {
                pending.set(key, left);
                return;
            }
            pending.delete(key);
            claims.delete(key);
        },
        claim(workspace, definition, unitKey, batch) {
            if (batch === undefined)
                return true;
            const key = slot(workspace, batch);
            const claimed = claims.get(key) ?? new Set();
            const unit = `${definition}\u0000${unitKey}`;
            if (claimed.has(unit))
                return false;
            claimed.add(unit);
            claims.set(key, claimed);
            return true;
        },
    };
}
