import type { Context } from '@deepseek-ai/cordis';
import type { ExportConfig } from './export-config.js';
export type { ArchiveCounts, ArchiveScopeOptions, BankExportMetadata, RepositoryIndex, RepositoryIndexEntry, } from './export-archive.js';
export { applyArchiveScope, BANK_METADATA_FILE, BANKS_DIR, bankFolderName, buildBankFiles, buildRepositoryIndex, INDEX_FILE, METADATA_SCHEMA_VERSION, parseBankMetadata, parseRepositoryIndex, sanitizeBankId, sha256Hex, TRANSFER_SCHEMA_VERSION, unsanitizeBankId, } from './export-archive.js';
export type { BankTransferResult, CompletedExportOperation, OperationMetadata, TransferClientOptions, } from './export-client.js';
export { TransferClient } from './export-client.js';
export type { ExportConfig, MachineExportConfig, ResolvedExportConfig } from './export-config.js';
export { DEFAULT_EXPORT_CONFIG, EXPORT_CONFIG_FILE, isForbiddenExportDir, machineExportConfigPath, readMachineExportConfig, resolveExportConfig, } from './export-config.js';
export type { ExportCycleOptions, ExportCycleResult } from './export-cycle.js';
export { runExportCycle } from './export-cycle.js';
export type { ExportErrorCode } from './export-errors.js';
export { ExportError, messageOf } from './export-errors.js';
export type { CommitOptions, GitBootstrapOptions, GitBootstrapResult, GitRunOptions, GitRunResult, PackOptions, PushOptions, PushResult, } from './export-git.js';
export { bootstrapRepository, clearStaleIndexLock, commitSnapshot, currentBranch, EXPORT_GIT_IDENTITY, EXPORT_GITIGNORE, gitOutput, hasCommits, hasUnpushedCommits, LOOSE_OBJECT_LIMIT, MAX_PUSHABLE_BLOB_BYTES, packLooseObjects, pushSnapshot, rememberedExportRemote, STALE_INDEX_LOCK_MS, } from './export-git.js';
export type { ExportScheduler, SchedulerOptions } from './export-scheduler.js';
export { createExportScheduler } from './export-scheduler.js';
export type { BankSnapshotInput, LockOptions, SnapshotLock, SnapshotOptions, SnapshotResult, } from './export-snapshot.js';
export { acquireSnapshotLock, DEFAULT_LOCK_STALE_MS, LOCK_FILE, normalizedContentHash, PENDING_FILE, recoverPendingSnapshot, STAGING_DIR, writeSnapshot, } from './export-snapshot.js';
export type { ArchiveEntries } from './export-zip.js';
export { packArchive, unpackArchive } from './export-zip.js';
/**
 * Hindsight memory plugin: delegates the whole memory lifecycle (seeding,
 * recall, injection, retention, native tools, companion skill) to the official
 * native DSH plugin. This module supplies the setup's local-server defaults,
 * only when the machine has not set them already, and starts the installed
 * local daemon if it is missing.
 */
/** Cordis plugin name, equal to the package name. */
export declare const name = "@dsh-studio/plugin-hindsight";
/** The official plugin binds the agent lifecycle events. */
export declare const inject: string[];
export interface HindsightConfig {
    serverMode?: 'cloud' | 'self-hosted' | 'daemon';
    apiUrl?: string;
    /** Start the installed local daemon when a local self-hosted server is down. Default true. */
    autostart?: boolean;
    /** Durable JSON export of every memory bank; on by default. */
    export?: ExportConfig;
}
export interface MachineConfig {
    serverMode?: string;
    apiUrl?: string;
    disabled?: boolean;
    autostart?: boolean;
    harnesses?: Record<string, MachineConfig>;
    paths?: Record<string, MachineConfig>;
    banks?: Record<string, MachineConfig>;
}
/** Whether a URL addresses the machine itself. */
export declare function isLoopbackUrl(apiUrl: string | undefined): boolean;
/** Whether a URL is the managed hindsight-embed default profile endpoint. */
export declare function isManagedEndpoint(apiUrl: string | undefined): boolean;
/**
 * Autostart only for an explicitly local self-hosted connection, unless the
 * row or machine-local config disables it. The upstream file wins over the
 * environment and the row.
 */
export declare function shouldAutostart(config: HindsightConfig, machine?: MachineConfig): boolean;
/**
 * The command that starts the installed local daemon: the installer's start
 * script when it exists on Windows (it selects the default profile and the TLS
 * bundle even when the uv tool is off PATH), otherwise the tool itself.
 */
export declare function daemonStartCommand(platform: NodeJS.Platform, startScript: string, scriptExists: boolean): {
    command: string;
    args: string[];
};
/**
 * Apply the row's connection defaults as environment fallbacks, then start the
 * official plugin. The upstream config file wins over these values, and an
 * explicit environment variable is never overwritten. The export scheduler is
 * a timer plus two lifecycle hooks: no tool, command, or prompt surface.
 */
export declare function apply(ctx: Context, config?: HindsightConfig): void;
