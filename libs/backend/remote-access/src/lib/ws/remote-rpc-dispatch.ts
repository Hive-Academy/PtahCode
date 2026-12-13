import { MESSAGE_TYPES } from '@ptah-extension/shared';
import {
  PermissionClosureRequestSchema,
  PermissionResponseSchema,
} from '@ptah-extension/shared/schemas';
import { z } from 'zod';
import type {
  RemoteRendererGateway,
  RpcResponseEnvelope,
  RemoteFireAndForgetType,
} from '../ports';
import { REMOTE_CLOSE } from '../remote-access.constants';
import {
  checkRemoteRpc,
  isSafeRemoteId,
  isRemoteFireAndForget,
} from '../policy/remote-rpc-gate';
import { RpcCallFrameSchema } from './frames';
import type { RemoteClient } from './remote-client';
import type { RemoteClientHub } from './remote-client-hub';

const promptSchemas = {
  [MESSAGE_TYPES.SDK_PERMISSION_RESPONSE]: PermissionResponseSchema,
  [MESSAGE_TYPES.SDK_PERMISSION_CLOSE]: PermissionClosureRequestSchema,
  [MESSAGE_TYPES.ASK_USER_QUESTION_RESPONSE]: z.object({
    id: z.string(),
    answers: z.record(z.string(), z.string()),
  }),
  [MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_RESPONSE]: z.object({
    requestId: z.string(),
    decision: z.enum(['allow', 'deny']),
    reason: z.string().optional(),
  }),
} satisfies Record<RemoteFireAndForgetType, z.ZodType>;
const knownTypes = new Set<string>(Object.values(MESSAGE_TYPES));

function promptId(
  type: RemoteFireAndForgetType,
  frame: Record<string, unknown>,
) {
  const raw =
    type === MESSAGE_TYPES.SDK_PERMISSION_RESPONSE
      ? (frame['response'] ?? frame['payload'])
      : frame['payload'];
  const parsed = promptSchemas[type].safeParse(raw);
  if (!parsed.success) return;
  return 'id' in parsed.data ? parsed.data.id : parsed.data.requestId;
}

export async function dispatchRemoteRpc(
  frame: unknown,
  client: RemoteClient,
  hub: Pick<RemoteClientHub, 'activity'>,
  gateway: RemoteRendererGateway,
): Promise<void> {
  if (!client.canDeliver()) return;
  if (
    !frame ||
    typeof frame !== 'object' ||
    !('type' in frame) ||
    typeof frame.type !== 'string' ||
    !frame.type
  )
    return client.close(REMOTE_CLOSE.PROTOCOL, 'protocol');
  const { type } = frame;
  if (type !== 'rpc:call') {
    if (!isRemoteFireAndForget(type))
      return client.logDrop(knownTypes.has(type) ? type : 'unknown');
    const id = promptId(type, frame);
    if (!isSafeRemoteId(id)) return client.logDrop(type);
    if (!hub.activity(client)) return;
    client.log.event('prompt-answer', { type, promptId: id });
    try {
      await gateway.dispatchFireAndForget(type, frame, client.source);
    } catch {
      client.log.event('prompt-failed', { type });
    }
    return;
  }
  const parsed = RpcCallFrameSchema.safeParse(frame);
  if (!parsed.success || !isSafeRemoteId(parsed.data.payload.correlationId))
    return client.close(REMOTE_CLOSE.PROTOCOL, 'protocol');
  const { method, params, correlationId } = parsed.data.payload;
  if (!hub.activity(client)) return;
  const gate = checkRemoteRpc(method, params);
  if (!gate.allow) {
    const refusal: RpcResponseEnvelope = {
      type: 'rpc:response',
      success: false,
      correlationId,
    };
    if ('reason' in gate) {
      refusal.error = 'Method not found';
      client.log.event('rpc-refused', { reason: gate.reason });
    } else {
      refusal.error = gate.error;
      refusal.errorCode = gate.errorCode;
      client.log.event('rpc-refused', {
        method,
        deviceId: client.deviceId,
        reason: gate.errorCode,
      });
    }
    client.send(refusal);
    return;
  }
  const hostId = client.beginCall(correlationId);
  let response: RpcResponseEnvelope;
  try {
    response = await gateway.dispatchRpc(
      { method, params, correlationId: hostId },
      client.source,
    );
  } catch {
    client.log.event('rpc-failed', { method });
    response = {
      type: 'rpc:response',
      success: false,
      error: 'Request failed',
      correlationId: hostId,
    };
  }
  const original = client.finishCall(hostId);
  if (original && client.canDeliver())
    client.send({ ...response, correlationId: original });
}
