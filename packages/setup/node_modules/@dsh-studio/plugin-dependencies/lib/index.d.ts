/**
 * Dependency dashboard Host half: one read-only Fetch route serving the bundled
 * inventory and the once-per-run update check. The page needs no session and no
 * workspace, and this module never writes a pin, installs a package, or runs a
 * process at render time.
 */
import type { Context } from '@deepseek-ai/cordis';
import { DEPENDENCIES_ROUTE, type DependenciesRouteOptions } from './routes.js';
/** Cordis plugin name, equal to the package name. */
export declare const name = "@dsh-studio/plugin-dependencies";
/** The one read-only route the Client reads and refreshes. */
export { DEPENDENCIES_ROUTE };
/**
 * Resolve the running DSH version best-effort. The client also sends the boot
 * graph's release version; this fallback keeps the range row local when the
 * Host can read the app-boot manifest (the dev checkout), and reports
 * could-not-check when it cannot.
 */
export declare function resolveRuntimeVersion(): string | undefined;
/**
 * Register the list route once the Host Connection service exists. A CLI, TUI,
 * or ACP host keeps the row inert; a Web host waits through cordis `inject`.
 * @param ctx - the Host plugin context.
 * @param options - test seams forwarded to the route factory.
 */
export declare function apply(ctx: Context, options?: DependenciesRouteOptions): void;
