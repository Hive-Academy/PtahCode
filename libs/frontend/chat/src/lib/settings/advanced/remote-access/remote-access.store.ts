import { Injectable, inject, signal } from '@angular/core';
import {
  ClaudeRpcService,
  LoggingService,
  VSCodeService,
  type MessageHandler,
} from '@ptah-extension/core';
import { MESSAGE_TYPES } from '@ptah-extension/shared';
import type {
  RemoteAccessConfirmManualMappingTargetResult,
  RemoteAccessCreatePairingCodeResult,
  RemoteAccessEnableResult,
  RemoteAccessPushPayloads,
  RemoteAccessRecheckManualMappingResult,
  RemoteAccessRpcMethodName,
  RpcMethodParams,
  RpcMethodResult,
  RemoteAccessSetManualOriginResult,
  RemoteAccessSignOutResult,
  RemoteAccessStatusView,
} from '@ptah-extension/shared';

const LOG_CONTEXT = 'RemoteAccessStore';
/** Reads and plain actions. */
const RPC_TIMEOUT_MS = 10_000;
/** Enable runs the preflight and disable the verified removal (each bounded on the host). */
const LIFECYCLE_TIMEOUT_MS = 30_000;

export type RemoteAccessLoad = 'idle' | 'loading' | 'error' | 'ready';
export type PairingCodeEndReason =
  RemoteAccessPushPayloads[typeof MESSAGE_TYPES.REMOTE_ACCESS_PAIRING_CODE_ENDED]['reason'];

/** The U5 toast: "New device paired: <label>". `id` makes a repeated label a new toast. */
export interface RemoteAccessToast {
  readonly id: number;
  readonly message: string;
}

/** The last `remoteAccess:pairingCodeEnded` push. `seq` tells a repeated reason apart. */
export interface PairingCodeEnded {
  readonly seq: number;
  readonly reason: PairingCodeEndReason;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A structural check of the host view: the fields the UI reads first. The host is trusted. */
function isStatusView(value: unknown): value is RemoteAccessStatusView {
  return (
    isRecord(value) &&
    typeof value['revision'] === 'number' &&
    typeof value['state'] === 'string' &&
    typeof value['enabled'] === 'boolean' &&
    isRecord(value['tailscale']) &&
    isRecord(value['ports']) &&
    isRecord(value['urls']) &&
    isRecord(value['manual']) &&
    isRecord(value['pairing']) &&
    isRecord(value['counts'])
  );
}

const END_REASONS: ReadonlySet<string> = new Set<PairingCodeEndReason>([
  'expired',
  'cancelled',
  'consumed',
  'disabled',
  'trust-lost',
  'save-failed',
]);

/** A safe log classification: the constructor name, never the message or fields. */
function errorTypeOf(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}

/**
 * Desktop state of remote access (TASK_2026_2458 P1, plan 3.3 "Renderer", design U1 / U2 / U5).
 *
 * - Root singleton and `MESSAGE_HANDLERS` entry for the three `remoteAccess:*` pushes, so the
 *   U5 toast shows also while Settings is closed.
 * - Holds the latest status view (metadata only, never a pairing code) and the U5 toast.
 * - `createPairingCode` hands its reply to the caller only. The code never enters a signal,
 *   a log or a toast of this store (design 4.1, 4.3).
 * - In a remote client (`VSCodeService.isRemoteClient`) the store is inert: it calls no RPC
 *   and ignores every push (R-P1-31).
 */
@Injectable({ providedIn: 'root' })
export class RemoteAccessStore implements MessageHandler {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly logger = inject(LoggingService);
  /** Inert outside the desktop window: a remote browser never reads or changes admin state. */
  readonly inert = inject(VSCodeService).isRemoteClient;

  readonly handledMessageTypes = [
    MESSAGE_TYPES.REMOTE_ACCESS_STATUS_CHANGED,
    MESSAGE_TYPES.REMOTE_ACCESS_DEVICE_PAIRED,
    MESSAGE_TYPES.REMOTE_ACCESS_PAIRING_CODE_ENDED,
  ] as const;

  private readonly statusState = signal<RemoteAccessStatusView | null>(null);
  private readonly loadState = signal<RemoteAccessLoad>('idle');
  private readonly toastState = signal<RemoteAccessToast | null>(null);
  private readonly pairingEndedState = signal<PairingCodeEnded | null>(null);
  private readonly pairedLabelState = signal<string | null>(null);
  private nextToastId = 0;
  private nextEndSeq = 0;
  /** Bumped by every push, so a slower `getStatus` reply never overwrites a newer push. */
  private pushSeq = 0;

  readonly status = this.statusState.asReadonly();
  readonly load = this.loadState.asReadonly();
  readonly toast = this.toastState.asReadonly();
  readonly pairingEnded = this.pairingEndedState.asReadonly();
  /** The label of the last `remoteAccess:devicePaired` push (P5 before the status push). */
  readonly lastPairedLabel = this.pairedLabelState.asReadonly();

  handleMessage(message: { type: string; payload?: unknown }): void {
    if (this.inert) return;
    switch (message.type) {
      case MESSAGE_TYPES.REMOTE_ACCESS_STATUS_CHANGED:
        if (isStatusView(message.payload)) {
          this.pushSeq += 1;
          this.statusState.set(message.payload);
          this.loadState.set('ready');
        }
        return;
      case MESSAGE_TYPES.REMOTE_ACCESS_DEVICE_PAIRED: {
        const label = isRecord(message.payload) ? message.payload['label'] : undefined;
        const text = typeof label === 'string' ? label.trim() : '';
        this.pairedLabelState.set(text || null);
        this.nextToastId += 1;
        this.toastState.set({
          id: this.nextToastId,
          message: text ? `New device paired: ${text}` : 'New device paired',
        });
        return;
      }
      case MESSAGE_TYPES.REMOTE_ACCESS_PAIRING_CODE_ENDED: {
        const reason = isRecord(message.payload) ? message.payload['reason'] : undefined;
        if (typeof reason === 'string' && END_REASONS.has(reason)) {
          this.nextEndSeq += 1;
          this.pairingEndedState.set({
            seq: this.nextEndSeq,
            reason: reason as PairingCodeEndReason,
          });
        }
        return;
      }
      default:
        return;
    }
  }

  /** Clears the U5 toast if it is still the one with `id`. */
  dismissToast(id: number): void {
    if (this.toastState()?.id === id) this.toastState.set(null);
  }

  /** `remoteAccess:getStatus`. A push that arrived during the call wins over the reply. */
  async refresh(): Promise<void> {
    if (this.inert) return;
    const seqAtStart = this.pushSeq;
    if (this.statusState() === null) this.loadState.set('loading');
    const view = await this.invoke('remoteAccess:getStatus', {}, RPC_TIMEOUT_MS);
    if (view === null || !isStatusView(view)) {
      if (this.statusState() === null) this.loadState.set('error');
      return;
    }
    if (this.pushSeq === seqAtStart) this.statusState.set(view);
    this.loadState.set('ready');
  }

  enable(): Promise<RemoteAccessEnableResult | null> {
    return this.invoke('remoteAccess:enable', {}, LIFECYCLE_TIMEOUT_MS);
  }

  disable(): Promise<RemoteAccessSignOutResult | null> {
    return this.invoke('remoteAccess:disable', {}, LIFECYCLE_TIMEOUT_MS);
  }

  /**
   * The reply holds the plaintext code once. It goes to the caller (the open U2 panel) only;
   * this store keeps no reference to it.
   */
  createPairingCode(
    scope: 'loopback' | 'tailnet',
  ): Promise<RemoteAccessCreatePairingCodeResult | null> {
    return this.invoke('remoteAccess:createPairingCode', { scope }, RPC_TIMEOUT_MS);
  }

  async cancelPairingCode(): Promise<boolean> {
    return (await this.invoke('remoteAccess:cancelPairingCode', {}, RPC_TIMEOUT_MS)) !== null;
  }

  async resumePairing(): Promise<boolean> {
    return (await this.invoke('remoteAccess:resumePairing', {}, RPC_TIMEOUT_MS)) !== null;
  }

  signOutAllDevices(resetUnreadableStore = false): Promise<RemoteAccessSignOutResult | null> {
    return this.invoke(
      'remoteAccess:signOutAllDevices',
      resetUnreadableStore ? { resetUnreadableStore: true } : {},
      RPC_TIMEOUT_MS,
    );
  }

  setManualOrigin(
    origin: string | null,
    exclusiveUse: boolean,
  ): Promise<RemoteAccessSetManualOriginResult | null> {
    return this.invoke('remoteAccess:setManualOrigin', { origin, exclusiveUse }, RPC_TIMEOUT_MS);
  }

  recheckManualMapping(): Promise<RemoteAccessRecheckManualMappingResult | null> {
    return this.invoke('remoteAccess:recheckManualMapping', {}, RPC_TIMEOUT_MS);
  }

  confirmManualMappingTarget(
    port: number,
    target: string,
    revision: number,
  ): Promise<RemoteAccessConfirmManualMappingTargetResult | null> {
    return this.invoke(
      'remoteAccess:confirmManualMappingTarget',
      { port, target, revision },
      RPC_TIMEOUT_MS,
    );
  }

  /**
   * One RPC call. `null` for an inert store, a refused call or a transport failure. The log
   * line holds only the method name and an error type, never params or results.
   */
  private async invoke<M extends RemoteAccessMethod>(
    method: M,
    params: RemoteAccessParams<M>,
    timeout: number,
  ): Promise<RemoteAccessResult<M> | null> {
    if (this.inert) return null;
    try {
      const result = await this.rpc.call(method, params, { timeout });
      if (result.isSuccess()) return result.data;
      this.logger.warn(LOG_CONTEXT, `${method} failed`);
      return null;
    } catch (error: unknown) {
      // degradation-audit: reported - the caller shows its fixed failure state.
      this.logger.warn(LOG_CONTEXT, `${method} threw`, { errorType: errorTypeOf(error) });
      return null;
    }
  }
}

type RemoteAccessMethod = RemoteAccessRpcMethodName;
type RemoteAccessParams<M extends RemoteAccessMethod> = RpcMethodParams<M>;
type RemoteAccessResult<M extends RemoteAccessMethod> = RpcMethodResult<M>;
