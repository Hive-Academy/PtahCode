/**
 * The neutral provider-session contract: types every provider-session
 * runtime implements and every consumer reads, plus two pure projectors.
 * No I/O lives here.
 */
export type {
  ProviderMcpAttachment,
  ProviderHttpMcpAttachment,
  ProviderStdioMcpAttachment,
  ProviderModelInfo,
  ProviderSession,
  ProviderSessionAttach,
  ProviderSessionCapabilities,
  ProviderSessionLogger,
  AcpProviderSessionOpenRequest,
  AntigravityTemplateLookup,
  PiChatRuntimePort,
  PiProviderSessionOpenRequest,
  PiSourceSelection,
  PreparedProviderSlashTurn,
  ProviderSessionOpenRequest,
  ProviderSessionSpawnedProcess,
  ProviderSessionPermission,
  ProviderSessionPolicy,
  ProviderSessionProfileId,
  ProviderSessionRuntime,
  ProviderTurnFile,
  ProviderTurnImage,
  ProviderTurnInput,
  ProviderTurnReceipt,
} from './lib/provider-session.types';
export type {
  AntigravitySlashCommandKind,
  AntigravitySlashResolution,
  AntigravitySlashTemplateRef,
  ProviderAvailableCommand,
  ProviderSlashTemplateScan,
} from './lib/provider-slash-command';
export {
  ANTIGRAVITY_COLD_START_CHAT_COMMANDS,
  expandSlashCommandTemplate,
  isProviderSlashTraversal,
  isValidProviderSlashCommandName,
  parseProviderSlashCommand,
  resolveAntigravitySlashCommand,
} from './lib/provider-slash-command';
export type {
  ProviderApprovalDecision,
  ProviderApprovalRequest,
  ProviderApprovalSink,
  ProviderBackgroundTask,
  ProviderPlanEntry,
  ProviderReplayAttachment,
  ProviderSessionError,
  ProviderSessionErrorCode,
  ProviderSessionEvent,
  ProviderSessionEventBody,
  ProviderSessionEventIdentity,
  ProviderSessionEventType,
  ProviderUsage,
} from './lib/provider-session-events';
export { projectToCliSegments } from './lib/cli-segment-projector';
export {
  createFlatStreamProjector,
  providerMessageTokenUsage,
} from './lib/flat-stream-projector';
export type {
  FlatStreamProjector,
  FlatStreamProjectorIds,
} from './lib/flat-stream-projector';
export {
  isPiWorkingDirectory,
  piWorkingDirectory,
} from './lib/provider-session.types';
export { parseKimiWireUsage } from './lib/kimi-wire-usage';
