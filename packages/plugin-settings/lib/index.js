/**
 * The setup settings page is Client-only: the row mounts so the browser half
 * can register the `DSH setup` Settings section, and the Host stays inert.
 */
export const name = '@dsh-studio/plugin-settings';
/** Mount the row without Host behavior. */
export function apply(_ctx) {
    // The Client half owns the whole surface; no Host service is registered.
}
