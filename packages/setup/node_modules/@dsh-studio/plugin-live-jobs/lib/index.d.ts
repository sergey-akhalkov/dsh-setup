import type { Context } from '@deepseek-ai/cordis';
/**
 * The Session-list mark is Client-only: the row mounts so the browser half can
 * register an occupant in `sidebar.session.row.leading`, and the Host stays
 * inert.
 */
export declare const name = "@dsh-studio/plugin-live-jobs";
/** Mount the row without Host behavior. */
export declare function apply(_ctx: Context): void;
