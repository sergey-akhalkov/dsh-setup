/**
 * The watcher-to-dispatch batch boundary: one automatic start per unit per
 * debounced scan. A scan's claims live until every queued path of that scan has
 * been evaluated, so a later path cannot claim the same unit again while an
 * earlier path of the same scan may still be dispatching.
 */
export interface BatchClaims {
    /** Count one watcher path queued for a batch before its evaluation starts. */
    begin(workspace: string, batch: number | undefined): void;
    /** Release a batch's claims once every queued path of it has run. */
    finish(workspace: string, batch: number | undefined): void;
    /** Take the unit's claim for this batch; false when it already started in it. */
    claim(workspace: string, definition: string, unitKey: string, batch: number | undefined): boolean;
}
export declare function createBatchClaims(): BatchClaims;
