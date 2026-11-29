/**
 * Telegram bridge plugin entry: inert without a token, owner id, and group id;
 * otherwise it wires the Host surfaces, the durable state, the outbound queue,
 * the Telegram client, and starts outbound long polling.
 */
import type { Context } from '@deepseek-ai/cordis';
import { type Config } from './config.js';
/** Cordis plugin name, equal to the package name. */
export declare const name = "@dsh-setup/plugin-telegram";
/** Host services the bridge composes on; the row stays disabled until configured. */
export declare const inject: string[];
/** Wire the bridge into one Harness host. */
export declare function apply(ctx: Context, config?: Config): void;
