import type { DependencyContainer } from 'tsyringe';
import {
  PLATFORM_TOKENS,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import {
  isValidSendMessageParams,
  runWithRpcSource,
  SEND_MESSAGE_IDEMPOTENCY_KEY_MAX_CHARS,
} from '@ptah-extension/rpc-handlers';
import {
  CLI_AGENT_RUNTIME_TOKENS,
  type AgentMessageCoordinator,
} from '@ptah-extension/cli-agent-runtime';
import {
  AgentId,
  type AgentDeliveryReceiptState,
  type AgentMessageEnvelopeState,
  type AgentMessageOutcome,
  type AgentMessageSender,
} from '@ptah-extension/shared';
import type {
  DispatchOutcome,
  RemoteRendererGateway,
  RemoteMessageSource,
  RemoteFireAndForgetType,
  RemoteStartupConfig,
  RemoteUploadClaims,
  RpcCall,
  RpcResponseEnvelope,
} from '@ptah-extension/remote-access';
import { readStartupConfig } from '../activation/startup-config-ipc';
import type { IpcBridge } from '../ipc/ipc-bridge';
import { admitRemoteWorkspaceParams } from './remote-workspace-admission';
import {
  rewriteRemoteAttachments,
  type AttachmentClaims,
} from './remote-attachment-refs';

/** The upload-store operations the gateway uses around one dispatch. */
export type GatewayUploadClaims = AttachmentClaims &
  Pick<RemoteUploadClaims, 'observeDispatch'>;

function refusal(call: RpcCall, error: string): RpcResponseEnvelope {
  return {
    type: 'rpc:response',
    success: false,
    correlationId: call.correlationId,
    error,
    errorCode: 'REMOTE_FORBIDDEN',
  };
}

function isPlain(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * `agent:sendMessage`'s own RPC handler always calls `coordinator.send`
 * with this exact sender, local or remote (`agent-message-rpc.handlers.ts`).
 * The idempotency pre-check below must use the same one, or it would never
 * find the envelope `send` itself would recognize as a duplicate.
 */
const AGENT_MESSAGE_SENDER: AgentMessageSender = { kind: 'user' };

/**
 * A committed receipt already stored for this exact `agentId` +
 * `idempotencyKey`, read before any attachment claim (P2 round 7). The
 * caller only reaches this once `admitted.params` has passed the method's
 * own RPC schema (P2 round 9): a pre-check run on unvalidated params could
 * recognize a "duplicate" of a call the real handler would instead refuse.
 */
async function findDuplicateOutcome(
  coordinator: Pick<AgentMessageCoordinator, 'findDuplicate'>,
  params: unknown,
): Promise<AgentMessageOutcome | undefined> {
  if (!isPlain(params)) return undefined;
  const { agentId, idempotencyKey } = params;
  if (
    typeof agentId !== 'string' ||
    !AgentId.validate(agentId) ||
    typeof idempotencyKey !== 'string' ||
    idempotencyKey.length === 0
  )
    return undefined;
  return coordinator.findDuplicate(
    AgentId.from(agentId),
    idempotencyKey,
    AGENT_MESSAGE_SENDER,
  );
}

/**
 * The coordinator keys a duplicate lookup by sender kind + lane lineage +
 * `idempotencyKey`, never by device (P2 round 9 MAJOR): two remote devices
 * sharing a key would collide, each recovering or blocking the other's
 * send. Namespacing the key per device before both the pre-check and the
 * dispatch gives every device its own key space without the coordinator
 * needing to know devices exist. A key already too long to carry the
 * namespace is refused rather than silently truncated, which would reopen
 * the same collision between two keys that differ only past the cut.
 */
function namespacedSendMessageParams(
  params: unknown,
  deviceId: string,
): { ok: true; params: unknown } | { ok: false } {
  if (!isPlain(params) || typeof params['idempotencyKey'] !== 'string')
    return { ok: true, params };
  const key = params['idempotencyKey'];
  // An empty key must fail validation the same way locally and remotely;
  // namespacing it would turn an invalid empty key into a valid-looking one.
  if (key.length === 0) return { ok: true, params };
  if (key.length > SEND_MESSAGE_IDEMPOTENCY_KEY_MAX_CHARS - deviceId.length - 1)
    return { ok: false };
  return {
    ok: true,
    params: { ...params, idempotencyKey: `${deviceId}:${key}` },
  };
}

/** A shape `isValidSendMessageParams`'s literal `{ data, mediaType }` image check would pass. */
const PLACEHOLDER_IMAGE = { data: 'AA==', mediaType: 'image/png' };

/**
 * `turn.images`'s wire shape ahead of the attachment claim is a ref
 * (`{ uploadId }`, `remote-attachment-refs.ts`), never the literal
 * `{ data, mediaType }` `agent:sendMessage`'s own schema checks for. The
 * duplicate pre-check (P2 round 9 MINOR) must still gate on that real
 * schema without the literal image data it has not claimed yet, so each
 * ref is swapped for a placeholder that shape-validates; a malformed entry
 * that is neither a ref nor a literal image is left alone; its own schema
 * check is unaffected and still fails it.
 */
function schemaShapedSendMessageParams(params: unknown): unknown {
  if (!isPlain(params)) return params;
  const turn = params['turn'];
  if (!isPlain(turn) || !Array.isArray(turn['images'])) return params;
  let changed = false;
  const images = turn['images'].map((entry: unknown) => {
    if (
      isPlain(entry) &&
      Object.keys(entry).length === 1 &&
      typeof entry['uploadId'] === 'string'
    ) {
      changed = true;
      return PLACEHOLDER_IMAGE;
    }
    return entry;
  });
  return changed ? { ...params, turn: { ...turn, images } } : params;
}

/**
 * The envelope state behind each receipt state: the inverse of
 * `projectAgentMessageEnvelope` (`not-started` is shown as `accepted`, a
 * `failed` envelope with reason `interrupted-undelivered` under that name).
 */
const ENVELOPE_STATE_OF_RECEIPT: Readonly<
  Record<AgentDeliveryReceiptState, AgentMessageEnvelopeState>
> = {
  accepted: 'not-started',
  dispatching: 'dispatching',
  started: 'started',
  settled: 'settled',
  failed: 'failed',
  expired: 'expired',
  'interrupted-undelivered': 'failed',
  'blocked-retryable': 'blocked-retryable',
  'outcome-unknown': 'outcome-unknown',
  cancelled: 'cancelled',
};

function isReceiptState(value: unknown): value is AgentDeliveryReceiptState {
  return (
    typeof value === 'string' && Object.hasOwn(ENVELOPE_STATE_OF_RECEIPT, value)
  );
}

/**
 * An `agent:sendMessage` reply (`AgentMessageOutcome`): the envelope it
 * stored (`messageId`), whether it named an earlier one, and that envelope's
 * state when the receipt describes the same envelope.
 */
function laneOutcome(data: Record<string, unknown>): DispatchOutcome {
  const { messageId, deduplicated, receipt } = data;
  if (typeof messageId !== 'string' || messageId.length === 0)
    return { kind: 'lane' };
  const receiptState =
    isPlain(receipt) &&
    receipt['id'] === messageId &&
    isReceiptState(receipt['state'])
      ? ENVELOPE_STATE_OF_RECEIPT[receipt['state']]
      : undefined;
  return {
    kind: 'lane',
    envelopeId: messageId,
    ...(deduplicated === true ? { deduplicated } : {}),
    ...(receiptState !== undefined ? { state: receiptState } : {}),
  };
}

/**
 * T1/T2, C2/C3 and binding input from a reply. Chat results carry
 * `cancelled`, `success`, `sessionId`, `settled`, `queueState`, `enqueued`
 * and `deduplicated`; a lane reply is read by `laneOutcome`.
 */
function dispatchOutcome(
  method: string,
  result: { success: boolean; data?: unknown },
): DispatchOutcome {
  if (!result.success) return { kind: 'failed' };
  const data = result.data;
  if (method === 'agent:sendMessage')
    return isPlain(data) ? laneOutcome(data) : { kind: 'lane' };
  if (!isPlain(data)) return { kind: 'replied' };
  const neverAdmitted =
    data['attachmentsNeverAdmitted'] === true
      ? { neverAdmitted: true as const }
      : {};
  if (data['cancelled'] === true)
    return { kind: 'cancelled', ...neverAdmitted };
  if (data['success'] === false) return { kind: 'failed', ...neverAdmitted };
  const { sessionId, settled, queueState, enqueued, deduplicated } = data;
  return {
    kind: 'replied',
    ...(typeof sessionId === 'string' ? { sessionId } : {}),
    ...(settled === true ? { settled } : {}),
    ...(queueState === 'queued' || queueState === 'admitted'
      ? { queueState }
      : {}),
    ...(enqueued === true ? { enqueued } : {}),
    ...(deduplicated === true ? { deduplicated } : {}),
  };
}

export class ElectronRemoteGateway implements RemoteRendererGateway {
  /** Set by the registration once the service that owns the store exists. */
  private uploadClaims?: GatewayUploadClaims;

  constructor(
    private readonly container: DependencyContainer,
    private readonly bridge: Pick<
      IpcBridge,
      'dispatcher' | 'flushPendingPushes'
    >,
  ) {}

  /** Until this runs, every call that carries attachment refs is refused. */
  setUploadClaims(claims: GatewayUploadClaims): void {
    this.uploadClaims = claims;
  }

  async dispatchRpc(
    call: RpcCall,
    source: RemoteMessageSource,
  ): Promise<RpcResponseEnvelope> {
    const admission = await admitRemoteWorkspaceParams({
      method: call.method,
      params: call.params,
      source,
      registeredRoots: () => this.registeredWorkspaceFolders(),
    });
    if (!admission.allow)
      return refusal(call, 'This workspace is unavailable remotely.');
    // A remote switch runs on the registered spelling, never the caller's
    // alias, so the handler cannot record or create storage for a second name.
    let admitted =
      admission.switchPath === undefined
        ? call
        : {
            ...call,
            params: {
              ...(typeof call.params === 'object' ? call.params : null),
              path: admission.switchPath,
            },
          };
    if (admission.indexingRoot !== undefined)
      admitted = {
        ...admitted,
        params: {
          ...(typeof admitted.params === 'object' ? admitted.params : null),
          workspaceRoot: admission.indexingRoot,
        },
      };
    // Before claiming any attachment: a retry of an already-accepted
    // `agent:sendMessage` call must recover its own receipt, not be refused
    // because this call's files are no longer pending (P2 round 7).
    if (admitted.method === 'agent:sendMessage') {
      const namespaced = namespacedSendMessageParams(
        admitted.params,
        source.deviceId,
      );
      if (!namespaced.ok) return refusal(call, 'Invalid request.');
      if (namespaced.params !== admitted.params)
        admitted = { ...admitted, params: namespaced.params };
      if (
        isValidSendMessageParams(schemaShapedSendMessageParams(admitted.params))
      ) {
        let duplicate: AgentMessageOutcome | undefined;
        try {
          duplicate = await findDuplicateOutcome(
            this.container.resolve<AgentMessageCoordinator>(
              CLI_AGENT_RUNTIME_TOKENS.AGENT_MESSAGE_COORDINATOR,
            ),
            admitted.params,
          );
        } catch {
          // Unavailable, not duplicate: fall through to the normal dispatch
          // path below, where `runWithRpcSource` redacts a real failure.
          duplicate = undefined;
        }
        if (duplicate !== undefined) {
          return runWithRpcSource(source, async () => {
            this.bridge.flushPendingPushes();
            return {
              success: true,
              data: duplicate,
              type: 'rpc:response' as const,
              correlationId: call.correlationId,
            };
          });
        }
      }
    }
    const claims = this.uploadClaims;
    const attachments = await rewriteRemoteAttachments(
      admitted.method,
      admitted.params,
      claims,
      source.deviceId,
    );
    if (!attachments.ok) return refusal(call, 'Invalid request.');
    const { claimId } = attachments;
    const dispatched =
      attachments.params === admitted.params
        ? admitted
        : { ...admitted, params: attachments.params };
    return runWithRpcSource(source, async () => {
      let result: Awaited<ReturnType<IpcBridge['dispatcher']['dispatchRpc']>>;
      try {
        result = await this.bridge.dispatcher.dispatchRpc(dispatched, {
          source,
          diagnostics: 'redacted',
        });
      } catch (error) {
        if (claimId !== undefined)
          claims?.observeDispatch(claimId, { kind: 'failed' });
        throw error;
      }
      if (claimId !== undefined)
        claims?.observeDispatch(
          claimId,
          dispatchOutcome(dispatched.method, result),
        );
      this.bridge.flushPendingPushes();
      return {
        ...result,
        type: 'rpc:response' as const,
        correlationId: call.correlationId,
      };
    });
  }

  /** The folders the desktop user opened; the only roots a remote caller may name. */
  private registeredWorkspaceFolders(): readonly string[] {
    return this.container
      .resolve<IWorkspaceProvider>(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
      .getWorkspaceFolders();
  }

  dispatchFireAndForget(
    type: RemoteFireAndForgetType,
    message: Record<string, unknown>,
    source: RemoteMessageSource,
  ) {
    return runWithRpcSource(source, () =>
      this.bridge.dispatcher.dispatchFireAndForget(type, message, source),
    );
  }

  readStartupConfig(): RemoteStartupConfig {
    const {
      workspaceRoot,
      workspaceName,
      initialView,
      zoneChangeDetectionFallback,
      isDevInstance,
    } = readStartupConfig(this.container);
    return {
      workspaceRoot,
      workspaceName,
      platform: process.platform,
      initialView,
      zoneChangeDetectionFallback,
      isDevInstance,
    };
  }
}
