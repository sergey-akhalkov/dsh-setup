/**
 * Retained Codex run facts and teardown: the failure/diagnostic vocabulary and
 * the whole-range subprocess disposal the hidden `codex-cli` adapter uses. The
 * upstream one-shot provider run is removed with the external provider
 * instances.
 *
 * Vendored from `@deepseek-ai/dsh-subagent-codex` 0.2.1-rc.3 and patched for
 * bundled/installed-CLI resolution; the lifecycle itself is retained upstream
 * code.
 *
 * @module @dsh-studio/plugin-codex-subagent/run
 */
import type { SubprocessHandle } from '@deepseek-ai/dsh-subprocess'
import type { CodexAppServerWire } from './wire.js'
/** Default POSIX grace between subprocess termination tiers. */
export declare const DEFAULT_DISPOSE_GRACE_MS = 3000
/** Profile-selectable non-interactive Codex permission mode. */
export type CodexPermissionMode = 'never' | 'approve-for-me' | 'dangerously-bypass-approvals-and-sandbox'
/** Sandbox mode accepted by the wire; the visible child fixes `read-only`. */
export type CodexSandboxMode = 'read-only' | 'workspace-write'
/** Native non-interactive Codex modes mapped to official `thread/start` fields. */
export declare const CODEX_PERMISSION_MODES: readonly [
  'never',
  'approve-for-me',
  'dangerously-bypass-approvals-and-sandbox',
]
/** Sandbox modes the wire accepts; the visible child fixes `read-only`. */
export declare const CODEX_SANDBOX_MODES: readonly ['read-only', 'workspace-write']
/** Safe default for unattended Codex runs. */
export declare const DEFAULT_CODEX_PERMISSION_MODE: CodexPermissionMode
/**
 * Close the private wire, terminate the managed range, and wait for the
 * subprocess owner to prove it is quiescent.
 * @param wire - private app-server protocol connection.
 * @param child - shared-service handle that owns the managed range.
 * @param codexVersion - installed CLI version included in a teardown failure.
 */
export declare function disposeCodexChild(
  wire: CodexAppServerWire,
  child: SubprocessHandle,
  codexVersion: string,
): Promise<void>
