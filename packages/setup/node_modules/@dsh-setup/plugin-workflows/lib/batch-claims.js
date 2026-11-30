export function createBatchClaims() {
    const pending = new Map();
    const claims = new Map();
    const slot = (workspace, batch) => `${workspace}\u0000${String(batch)}`;
    const claimKey = (workspace, definition, unitKey) => `${workspace}\u0000${definition}\u0000${unitKey}`;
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
            for (const [claimedKey, claimedBatch] of claims) {
                if (claimedBatch === batch && claimedKey.startsWith(`${workspace}\u0000`)) {
                    claims.delete(claimedKey);
                }
            }
        },
        claim(workspace, definition, unitKey, batch) {
            if (batch === undefined)
                return true;
            const key = claimKey(workspace, definition, unitKey);
            if (claims.get(key) === batch)
                return false;
            claims.set(key, batch);
            return true;
        },
    };
}
