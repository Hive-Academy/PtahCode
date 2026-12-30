/**
 * Bot run attendance port (G25-1, R11).
 *
 * A bot run may show an approval prompt or an `AskUserQuestion` only while a
 * person attends it: the host bound the run to a tab, and a renderer has that
 * tab open. `SdkPermissionHandler` reads the port live at prompt time, after
 * the bot run policy gate decided that the call needs a prompt, so a tab that
 * closes mid-run makes the next prompt a deny.
 *
 * `agent-sdk` declares the port and `SDK_TOKENS.BOT_RUN_ATTENDANCE`; the chat
 * host implements it. A host that binds no implementation leaves every bot
 * run unattended, which keeps the fail-closed deny.
 */
import { SDK_TOKENS } from '../di/tokens';

export interface BotRunAttendanceLookup {
  /** Run id of the active bot run, from the bot run policy lookup. */
  readonly runId: string;
  /** Routing id (tab id) the prompt would be delivered to. */
  readonly routingId?: string;
  /** SDK session id of the session, when known. */
  readonly sessionId?: string;
}

export interface BotRunAttendancePort {
  /** True only when a person attends this run in the tab the prompt routes to. */
  isAttended(lookup: BotRunAttendanceLookup): boolean;
}

/**
 * Who delivered an answer to a permission prompt or question. A bot prompt
 * accepts only `'host'`; an answer without a source counts as not from the
 * host, so a caller that does not say where the answer came from cannot
 * answer a bot prompt.
 */
export type PromptAnswerSource = 'host' | 'remote';

export const BOT_RUN_ATTENDANCE_TOKEN = SDK_TOKENS.BOT_RUN_ATTENDANCE;

/**
 * Default binding: no run is attended. A host that has bot tabs registers
 * its own implementation in place of this one.
 */
export const UNATTENDED_BOT_RUN_ATTENDANCE: BotRunAttendancePort = {
  isAttended: () => false,
};
