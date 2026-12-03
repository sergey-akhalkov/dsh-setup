/**
 * Session notifications Host half: inert. All behavior is Client-side, where
 * the session status, the layout panel, and the browser channels live.
 */

import type { Context } from '@deepseek-ai/cordis'

/** Cordis plugin name, equal to the package name. */
export const name = '@dsh-studio/plugin-notifications'

/** The row mounts and does nothing on the Host. */
export function apply(_ctx: Context): void {}
