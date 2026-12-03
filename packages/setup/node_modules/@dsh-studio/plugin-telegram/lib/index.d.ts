/**
 * Telegram bridge plugin entry: inert without a token, owner id, and group id;
 * otherwise it wires the Host surfaces, the durable state, the outbound queue,
 * the Telegram client, and starts outbound long polling.
 */
import type { Context } from '@deepseek-ai/cordis';
import { type Config } from './config.js';
import type { AskUserQuestionAnswerLike, SessionControllerLike, SessionQueryLike, SessionsLike, UserQuestionsLike } from './surfaces.js';
/** Cordis plugin name, equal to the package name. */
export declare const name = "@dsh-studio/plugin-telegram";
/** Host services the bridge composes on; the row stays disabled until configured. */
export declare const inject: string[];
/** The surfaces a late question answer needs. */
export interface AnswerLateDeps {
    readonly controller: SessionControllerLike;
    readonly sessions: SessionsLike;
    readonly userQuestions: UserQuestionsLike;
    readonly sessionQuery?: SessionQueryLike | undefined;
}
/** Build the durable late-answer bridge used by the question broker. */
export declare function createAnswerLate(deps: AnswerLateDeps): (sessionId: string, callId: string, answer: AskUserQuestionAnswerLike) => Promise<'answered' | 'closed' | 'error'>;
/** Wire the bridge into one Harness host. */
export declare function apply(ctx: Context, config?: Config): void;
