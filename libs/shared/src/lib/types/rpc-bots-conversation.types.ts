import type { z } from 'zod';
import type * as schemas from './rpc-bots-conversation.schemas';

export type BotRunState = z.output<typeof schemas.BotRunStateSchema>;
export type BotRunKind = z.output<typeof schemas.BotRunKindSchema>;
export type BotRunSource = z.output<typeof schemas.BotRunSourceSchema>;
export type BotRunChannel = z.output<typeof schemas.BotRunChannelSchema>;
export type BotRunPolicyMode = z.output<typeof schemas.BotRunPolicyModeSchema>;
export type BotRunInitialLevel = z.output<
  typeof schemas.BotRunInitialLevelSchema
>;
export type BotCallerLevel = z.output<typeof schemas.BotCallerLevelSchema>;
export type BotCallerCap = z.output<typeof schemas.BotCallerCapSchema>;
export type BotRunPolicySnapshot = z.output<
  typeof schemas.BotRunPolicySnapshotSchema
>;
export type BotResolvedConfig = z.output<
  typeof schemas.BotResolvedConfigSchema
>;
export type BotRunUsage = z.output<typeof schemas.BotRunUsageSchema>;
export type BotRun = z.output<typeof schemas.BotRunSchema>;
export type BotSessionLinkState = z.output<
  typeof schemas.BotSessionLinkStateSchema
>;
export type BotSessionLink = z.output<typeof schemas.BotSessionLinkSchema>;
export type BotConversationPhase = z.output<
  typeof schemas.BotConversationPhaseSchema
>;
export type BotRolloverPrompt = z.output<
  typeof schemas.BotRolloverPromptSchema
>;
export type BotConversation = z.output<typeof schemas.BotConversationSchema>;
export type BotMessageMode = z.output<typeof schemas.BotMessageModeSchema>;
export type BotRolloverOutcome = z.output<
  typeof schemas.BotRolloverOutcomeSchema
>;
export type BotsStartParams = z.output<typeof schemas.BotsStartParamsSchema>;
export type BotsStartResult = z.output<typeof schemas.BotsStartResultSchema>;
export type BotsMessageParams = z.output<
  typeof schemas.BotsMessageParamsSchema
>;
export type BotsMessageResult = z.output<
  typeof schemas.BotsMessageResultSchema
>;
export type BotsStopParams = z.output<typeof schemas.BotsStopParamsSchema>;
export type BotsStopResult = z.output<typeof schemas.BotsStopResultSchema>;
export type BotsStatusParams = z.output<typeof schemas.BotsStatusParamsSchema>;
export type BotsStatusResult = z.output<typeof schemas.BotsStatusResultSchema>;
export type BotsRolloverParams = z.output<
  typeof schemas.BotsRolloverParamsSchema
>;
export type BotsRolloverResult = z.output<
  typeof schemas.BotsRolloverResultSchema
>;
export type BotsRunsParams = z.output<typeof schemas.BotsRunsParamsSchema>;
export type BotsRunsResult = z.output<typeof schemas.BotsRunsResultSchema>;
export type BotTranscriptRole = z.output<
  typeof schemas.BotTranscriptRoleSchema
>;
export type BotTranscriptEntry = z.output<
  typeof schemas.BotTranscriptEntrySchema
>;
export type BotsTranscriptParams = z.output<
  typeof schemas.BotsTranscriptParamsSchema
>;
export type BotsTranscriptResult = z.output<
  typeof schemas.BotsTranscriptResultSchema
>;

export type BotsOpenParams = z.output<typeof schemas.BotsOpenParamsSchema>;
export type BotsOpenResult = z.output<typeof schemas.BotsOpenResultSchema>;
export type BotsWithdrawParams = z.output<
  typeof schemas.BotsWithdrawParamsSchema
>;
export type BotsWithdrawResult = z.output<
  typeof schemas.BotsWithdrawResultSchema
>;
export type BotsPromoteToSteerParams = z.output<
  typeof schemas.BotsPromoteToSteerParamsSchema
>;
export type BotsPromoteToSteerResult = z.output<
  typeof schemas.BotsPromoteToSteerResultSchema
>;
export type BotsConversationChangedEvent = z.output<
  typeof schemas.BotsConversationChangedEventSchema
>;
export type BotRecordState = z.output<typeof schemas.BotRecordStateSchema>;
export type BotsBotChangedEvent = z.output<
  typeof schemas.BotsBotChangedEventSchema
>;

/** Wire inputs and validated results for bot conversation RPC methods. */
export type BotsConversationRpcMethods = {
  [M in keyof typeof schemas.BotsConversationRpcSchemas]: {
    params: z.input<(typeof schemas.BotsConversationRpcSchemas)[M]['params']>;
    result: z.output<(typeof schemas.BotsConversationRpcSchemas)[M]['result']>;
  };
};
