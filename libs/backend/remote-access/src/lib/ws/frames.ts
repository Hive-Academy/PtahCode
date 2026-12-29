import { z } from 'zod';
import type { RemoteCapabilitySnapshot } from '@ptah-extension/shared';
import {
  REMOTE_FIRE_AND_FORGET_TYPES,
  type RemoteStartupConfig,
} from '../ports';
export const AuthFrameSchema = z
  .object({
    type: z.literal('auth'),
    token: z.string().min(1).max(256),
    v: z.literal(1).optional(),
  })
  .strict();

/** The renderer envelope, unchanged (claude-rpc.service.ts:165,190-206). Unknown keys are stripped. */
export const RpcCallFrameSchema = z.object({
  type: z.literal('rpc:call'),
  payload: z.object({
    method: z.string().min(1).max(128),
    params: z.unknown().optional(),
    correlationId: z.string().min(1).max(128),
  }),
});
export const FireAndForgetFrameSchema = z.looseObject({
  type: z.enum(REMOTE_FIRE_AND_FORGET_TYPES),
});
export const RemotePingFrameSchema = z
  .object({
    type: z.literal('remote:ping'),
    id: z.number().refine((n) => Number.isSafeInteger(n) && n > 0),
  })
  .strict();
export type AuthFrame = z.infer<typeof AuthFrameSchema>;
export type RpcCallFrame = z.infer<typeof RpcCallFrameSchema>;
export type FireAndForgetFrame = z.infer<typeof FireAndForgetFrameSchema>;
export type RemotePingFrame = z.infer<typeof RemotePingFrameSchema>;
export interface RemotePongFrame {
  type: 'remote:pong';
  id: number;
}
export interface AuthOkFrame {
  type: 'auth:ok';
  v: 1;
  deviceId: string;
  expiresAt: number;
  config: RemoteStartupConfig;
  capabilities: RemoteCapabilitySnapshot;
  features?: string[];
}
