/**
 * Forked bundled/installed-Codex integration for `@dsh-studio/plugin-codex-subagent`.
 *
 * Vendored from `@deepseek-ai/dsh-subagent-codex` 0.2.1-rc.3 (MIT, Copyright
 * (c) 2026 DeepSeek) and patched locally: resolution from `codexPath`, then the
 * pinned bundled `@openai/codex` platform binary, then PATH; `codex --version`
 * validation; Windows shim handling; the hidden `codex-cli` LLM adapter that
 * projects the transcript as a reasoning block and the answer as text; and the
 * visible `codex_subagent` tool. The external provider instances are removed, so
 * the plugin registers no subagent provider. See `NOTICE` and `README.md` in
 * this package.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import z from '@deepseek-ai/schemastery'
import type { CodexPermissionMode, CodexSandboxMode } from './run.js'

export declare const name = '@dsh-studio/plugin-codex-subagent'
export declare const inject: string[]
/** Discovery failure with an actionable message naming `codexPath` and the status tool. */
export declare class CodexCliError extends Error {}
/** Deployment-owned CLI, model, effort, environment, and process-release settings. */
export interface Config {
  /** Installed Codex path or command name; omitted to use the bundled binary, then PATH. */
  codexPath?: string
  /** Default native Codex model for the visible child and the `codex-cli` route. */
  model?: string
  /** Default Codex reasoning effort for the visible child and the `codex-cli` route. */
  reasoningEffort?: string
  /** Explicit environment entries layered over the subprocess seam's scrub. */
  env?: Record<string, string>
  /** Grace in milliseconds between app-server managed-range termination tiers. */
  disposeGraceMs?: number
}
export declare const Config: z<Config>
/** Where the resolved executable came from. */
export type CodexDiscoverySource = 'config' | 'bundled' | 'PATH'
/** One resolved Codex identity. */
export interface CodexCliInfo {
  readonly path: string
  readonly version: string
  readonly source: CodexDiscoverySource
  /** Installed `@openai/codex` package version, when the dependency resolves. */
  readonly bundledVersion?: string
}
/** Bundled-package resolution result (path absent when the platform binary is missing). */
export interface BundledCodexInfo {
  readonly path?: string
  readonly version?: string
}
/** Inputs shared by discovery and the status tool. */
export interface CodexResolveOptions {
  readonly codexPath?: string
  readonly env?: Record<string, string>
  readonly cwd: string
  readonly graceMs?: number
  readonly signal?: AbortSignal
  readonly spawn: (spec: SubprocessSpawnSpec) => SubprocessHandle
  /** Test seam: pass `{}` to simulate an absent bundled package. */
  readonly bundled?: BundledCodexInfo
}
/** Status-tool value; `path`/`version`/`source` are absent when discovery failed. */
export interface CodexSubagentStatus {
  readonly found: boolean
  readonly path?: string
  readonly version?: string
  readonly source?: CodexDiscoverySource
  readonly bundledVersion?: string
  /** Paste-ready login command for the resolved CLI (or `codex login`). */
  readonly loginCommand: string
  /** Codex home used as-is; never rewritten. */
  readonly codexHome: string
  readonly snippet: string
  readonly error?: string
}
/** Pinned bundled npm package name. */
export declare const BUNDLED_CODEX_PACKAGE: string
export declare function codexTargetTriple(platform: string, arch: string): string | undefined
export declare function bundledCodexInfo(): BundledCodexInfo
export declare function discoverCodexPath(
  codexPath: string | undefined,
  env: Record<string, string | undefined>,
  platform?: string,
  bundled?: BundledCodexInfo,
): { path?: string; source: CodexDiscoverySource }
export declare function parseCodexVersion(output: string): string | undefined
/** Build one spawn argv/env/cleanup; a Windows CMD shim uses a batch wrapper. */
export declare function codexSpawnPlan(
  executable: string,
  args: readonly string[],
  options?: {
    platform?: string
    env?: Record<string, string | undefined>
  },
): {
  argv: string[]
  env: Record<string, string>
  cleanup: () => void
}
/** Fixed `codex app-server --stdio` argument list (without the executable). */
export declare function codexAppServerArgs(): string[]
/** Paste-ready `<cli> login` command for a resolved executable. */
export declare function codexLoginCommand(executable?: string): string
export declare function resolveCodexCli(options: CodexResolveOptions): Promise<CodexCliInfo>
export declare function codexSubagentStatus(
  options: CodexResolveOptions,
): Promise<CodexSubagentStatus>
/**
 * Register the hidden `codex-cli` LLM adapter, the status tool, and the
 * visible-subagent tool. No subagent provider is registered.
 * @param ctx - context carrying shared LLM, subagent, subprocess, and tools services.
 * @param config - optional CLI path, model, effort, child environment, and disposal grace.
 */
export declare function apply(ctx: Context, config?: Config): void
export type { CodexPermissionMode, CodexSandboxMode }
export * from './wire.js'
