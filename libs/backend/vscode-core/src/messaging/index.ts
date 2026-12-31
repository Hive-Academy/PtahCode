/**
 * Messaging Module - RPC Infrastructure
 *
 * NOTE: RPC handler composition lives in `@ptah-extension/rpc-handlers`
 * (`registerRpcSurface`) to break the circular dependency between
 * vscode-core and agent-sdk.
 */
export { RpcHandler, ALLOWED_METHOD_PREFIXES } from './rpc-handler';
export {
  FixedTextUserError,
  RemoteCallerRefusal,
  RpcUserError,
} from './rpc-types';
export type { RpcMessage, RpcResponse, RpcMethodHandler } from './rpc-types';
export {
  assertNoAgentApprovalWhileDesktopGrant,
  desktopApprovalGuard,
  DESKTOP_APPROVAL_GUARD_SITES,
  DESKTOP_GRANT_APPROVAL_METHODS,
  DESKTOP_GRANT_REFUSED_TOOLS,
  DesktopApprovalGuard,
  NON_APPROVAL_METHOD_NAMES,
  PENDING_APPROVAL_METHOD_NAMES,
  type DesktopApprovalGuardSite,
  type DesktopApprovalRefusalReason,
  type DesktopControlWaitingApproval,
  type DesktopGrantRefusedToolName,
} from './desktop-approval-guard';
