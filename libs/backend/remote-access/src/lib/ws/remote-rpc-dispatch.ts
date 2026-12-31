import {
  redactGitText,
  redactGitWriteResult,
} from '../policy/remote-redactions';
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
import { normalizeRemotePromptAnswer } from '../policy/remote-param-rules';
import {
  checkRemoteRpc,
  isSafeRemoteId,
  isRemoteFireAndForget,
} from '../policy/remote-rpc-gate';
import {
  RemotePingFrameSchema,
  RpcCallFrameSchema,
  type RemotePongFrame,
} from './frames';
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

function promptId(type: RemoteFireAndForgetType, raw: unknown) {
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
  if (type === 'remote:ping') {
    const parsed = RemotePingFrameSchema.safeParse(frame);
    if (!parsed.success) return client.logDrop(type);
    if (!client.allowWakePing()) return client.logDrop(type);
    client.send<RemotePongFrame>({ type: 'remote:pong', id: parsed.data.id });
    return;
  }
  if (type !== 'rpc:call') {
    if (!isRemoteFireAndForget(type))
      return client.logDrop(knownTypes.has(type) ? type : 'unknown');
    const message: Record<string, unknown> = frame;
    const field =
      type === MESSAGE_TYPES.SDK_PERMISSION_RESPONSE &&
      message['response'] != null
        ? 'response'
        : 'payload';
    const id = promptId(type, message[field]);
    if (!isSafeRemoteId(id)) return client.logDrop(type);
    if (!hub.activity(client)) return;
    client.log.event('prompt-answer', { type, promptId: id });
    try {
      const normalized = normalizeRemotePromptAnswer(type, message);
      // The SDK helper returns the selected answer, copying only on downgrade.
      const downgraded =
        type === MESSAGE_TYPES.SDK_PERMISSION_RESPONSE &&
        normalized !== message[field];
      if (downgraded)
        client.log.event('prompt-answer-downgraded', { type, promptId: id });
      await gateway.dispatchFireAndForget(
        type,
        downgraded ? { ...message, [field]: normalized } : message,
        client.source,
      );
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
      { method: gate.method, params: gate.params, correlationId: hostId },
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
  if (gate.redact === redactGitWriteResult && !response.success) {
    response = {
      ...response,
      error: response.error && redactGitText(response.error),
      data: undefined,
    };
  }
  if (gate.redact) {
    try {
      // Failed envelopes can carry data too. Never forward it unfiltered.
      response = {
        ...response,
        data: response.success ? gate.redact(response.data) : undefined,
      };
    } catch {
      client.log.event('rpc-redaction-failed', { method });
      response = {
        type: 'rpc:response',
        success: false,
        error: 'Request failed',
        correlationId: hostId,
      };
    }
  }
  const original = client.finishCall(hostId);
  if (original && client.canDeliver())
    client.send({ ...response, correlationId: original });
}
