/**
 * Dependency dashboard Host half: one read-only Fetch route serving the bundled
 * inventory and the once-per-run update check. The page needs no session and no
 * workspace, and this module never writes a pin, installs a package, or runs a
 * process at render time.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createDependenciesRoute, DEPENDENCIES_ROUTE, } from './routes.js';
import { validVersionText } from './version.js';
/** Cordis plugin name, equal to the package name. */
export const name = '@dsh-studio/plugin-dependencies';
/** The one read-only route the Client reads and refreshes. */
export { DEPENDENCIES_ROUTE };
/**
 * Resolve the running DSH version best-effort. The client also sends the boot
 * graph's release version; this fallback keeps the range row local when the
 * Host can read the app-boot manifest (the dev checkout), and reports
 * could-not-check when it cannot.
 */
export function resolveRuntimeVersion() {
    const fromEnvironment = process.env.DSH_VERSION;
    if (fromEnvironment !== undefined && validVersionText(fromEnvironment))
        return fromEnvironment;
    try {
        const require = createRequire(import.meta.url);
        const manifestPath = require.resolve('@deepseek-ai/dsh-app-boot/package.json');
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
        if (typeof manifest.version === 'string' && validVersionText(manifest.version)) {
            return manifest.version;
        }
    }
    catch {
        // The app's internal packages are not resolvable from a profile install.
    }
    return undefined;
}
function registerRoute(ctx, options) {
    const connection = ctx.get('connection');
    const registry = connection?.fetch;
    if (registry === undefined || typeof registry.register !== 'function')
        return false;
    const host = createDependenciesRoute({ runtimeVersion: resolveRuntimeVersion(), ...options });
    if (typeof ctx.effect === 'function')
        ctx.effect(() => registry.register(host.route));
    else
        registry.register(host.route);
    return true;
}
/**
 * Register the list route once the Host Connection service exists. A CLI, TUI,
 * or ACP host keeps the row inert; a Web host waits through cordis `inject`.
 * @param ctx - the Host plugin context.
 * @param options - test seams forwarded to the route factory.
 */
export function apply(ctx, options = {}) {
    if (registerRoute(ctx, options))
        return;
    if (typeof ctx.inject !== 'function')
        return;
    ctx.inject(['connection'], (serviceCtx) => {
        registerRoute(serviceCtx, options);
    });
}
