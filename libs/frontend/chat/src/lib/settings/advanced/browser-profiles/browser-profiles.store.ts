import { Injectable, computed, inject, signal } from '@angular/core';
import { ClaudeRpcService } from '@ptah-extension/core';
import type {
  BrowserPolicyView,
  BrowserProfileSaveParams,
  BrowserProfileSaveResult,
  BrowserProfileStateView,
  RpcMethodParams,
} from '@ptah-extension/shared';
import {
  rebasePolicy,
  retentionError,
  samePolicy,
} from './browser-profiles-policy';

/** Starting or closing Chrome and unlocking the OS keyring can each take longer than a usual call. */
const RPC_TIMEOUT_MS = 60_000;

export const NO_ANSWER =
  'Ptah did not answer. Check the settings on this page before you try again.';
export const STALE_SETTINGS =
  'Nothing was saved, because the settings changed after you opened this page. Your edits are still here, on top of the new settings. Check them, then save again.';
export const CANNOT_WIDEN =
  'Nothing was saved. This change gives agents more rights, and Ptah cannot store your approval without an OS keyring:';

type StateMethod =
  | 'browserProfile:getState'
  | 'browserProfile:save'
  | 'browserProfile:confirmPending'
  | 'browserProfile:discardPending'
  | 'browserProfile:revoke'
  | 'browserProfile:signIn'
  | 'browserProfile:erase';

/** Where the cause of a message is: the message shows there. */
export type MessagePlace = 'switch' | 'pending' | 'save' | `profile:${string}`;
export interface BrowserProfileMessage {
  readonly place: MessagePlace;
  readonly tone: 'done' | 'error';
  readonly text: string;
  readonly items?: readonly string[];
}

export type BrowserProfileAction =
  | 'save'
  | 'confirm'
  | 'discard'
  | 'revoke'
  | `sign-in:${string}`
  | `erase:${string}`;

/** A save that waits for the user. It keeps the exact policy that the widenings belong to. */
interface PendingSave {
  readonly params: BrowserProfileSaveParams;
  readonly widenings: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The fields that the screen reads first. The host is trusted. */
function isState(value: unknown): value is BrowserProfileStateView {
  return (
    isRecord(value) &&
    typeof value['fingerprint'] === 'string' &&
    isRecord(value['policy']) &&
    isRecord(value['effective']) &&
    isRecord(value['windows']) &&
    Array.isArray(value['pendingWidenings']) &&
    Array.isArray(value['rejectedEntries'])
  );
}

/**
 * State of the Browser profiles page: the last host state, the edits of the user (the draft) and
 * one call at a time. Root scope keeps unsaved edits when the user opens another settings page.
 *
 * Every host answer replaces the state, and the edits move on top of it (`rebasePolicy`). Rights
 * grow only through `confirmSave` and `confirmPending`.
 */
@Injectable({ providedIn: 'root' })
export class BrowserProfilesStore {
  private readonly rpc = inject(ClaudeRpcService);

  private readonly stateSignal = signal<BrowserProfileStateView | null>(null);
  private readonly draftSignal = signal<BrowserPolicyView | null>(null);
  private readonly loadSignal = signal<'loading' | 'error' | 'ready'>(
    'loading',
  );
  private readonly busySignal = signal<BrowserProfileAction | null>(null);
  private readonly messageSignal = signal<BrowserProfileMessage | null>(null);
  private readonly pendingSaveSignal = signal<PendingSave | null>(null);
  /** Counts host calls: an answer to an older call never replaces a newer state. */
  private lastCall = 0;

  readonly state = this.stateSignal.asReadonly();
  readonly draft = this.draftSignal.asReadonly();
  readonly load = this.loadSignal.asReadonly();
  readonly busy = this.busySignal.asReadonly();
  readonly message = this.messageSignal.asReadonly();
  /** The rights to confirm before a save; null when no confirmation is open. */
  readonly wideningsToConfirm = computed(
    () => this.pendingSaveSignal()?.widenings ?? null,
  );
  readonly dirty = computed(() => {
    const state = this.stateSignal();
    const draft = this.draftSignal();
    return state !== null && draft !== null && !samePolicy(state.policy, draft);
  });
  readonly canSave = computed(() => {
    const draft = this.draftSignal();
    return (
      this.dirty() &&
      draft !== null &&
      retentionError(draft.auditRetentionDays) === null
    );
  });

  /** Reads the state. Unsaved edits stay. */
  async refresh(): Promise<void> {
    if (this.busySignal() !== null) return;
    if (this.stateSignal() === null) this.loadSignal.set('loading');
    const call = ++this.lastCall;
    const result = await this.call('browserProfile:getState', {});
    if (call !== this.lastCall) return;
    if (result?.state) this.apply(result.state);
    else if (this.stateSignal() === null) this.loadSignal.set('error');
  }

  edit(change: (draft: BrowserPolicyView) => BrowserPolicyView): void {
    this.draftSignal.update((draft) => (draft ? change(draft) : draft));
    this.clearMessage('save');
  }

  reset(): void {
    this.draftSignal.set(this.stateSignal()?.policy ?? null);
    this.messageSignal.set(null);
  }

  async save(): Promise<void> {
    const state = this.stateSignal();
    const draft = this.draftSignal();
    if (!state || !draft || !this.canSave()) return;
    await this.submit({ policy: draft, seenFingerprint: state.fingerprint });
  }

  /** Sends the same policy again with exactly the rights that the dialog listed. */
  async confirmSave(): Promise<void> {
    const pending = this.pendingSaveSignal();
    if (!pending) return;
    this.pendingSaveSignal.set(null);
    await this.submit({
      ...pending.params,
      confirmedWidenings: pending.widenings,
    });
  }

  cancelSave(): void {
    this.pendingSaveSignal.set(null);
  }

  confirmPending(): Promise<boolean> {
    const seenFingerprint = this.stateSignal()?.fingerprint ?? '';
    return this.run(
      'confirm',
      'pending',
      'browserProfile:confirmPending',
      { seenFingerprint },
      'These rights are allowed now.',
    );
  }

  discardPending(): Promise<boolean> {
    const seenFingerprint = this.stateSignal()?.fingerprint ?? '';
    return this.run(
      'discard',
      'pending',
      'browserProfile:discardPending',
      { seenFingerprint },
      'The change was discarded. The rights in force did not change.',
    );
  }

  /** Works at any time, also while another call runs. */
  revoke(): Promise<boolean> {
    if (this.busySignal() === 'revoke') return Promise.resolve(false);
    return this.run(
      'revoke',
      'switch',
      'browserProfile:revoke',
      {},
      'Access is revoked. Agents cannot use a real browser profile.',
      true,
    );
  }

  signIn(profileId: string): Promise<boolean> {
    return this.run(
      `sign-in:${profileId}`,
      `profile:${profileId}`,
      'browserProfile:signIn',
      { profileId },
      null,
    );
  }

  erase(profileId: string): Promise<boolean> {
    return this.run(
      `erase:${profileId}`,
      `profile:${profileId}`,
      'browserProfile:erase',
      { profileId },
      'The data of this profile was erased.',
    );
  }

  private async submit(params: BrowserProfileSaveParams): Promise<void> {
    if (this.busySignal() !== null) return;
    const call = this.begin('save');
    const result = await this.call('browserProfile:save', params);
    if (!this.end('save', call)) return;

    const widenings = result?.widenings ?? [];
    if (result && widenings.length > 0) {
      if (result.state) this.apply(result.state);
      if (this.stateSignal()?.canConfirm === false) {
        this.messageSignal.set({
          place: 'save',
          tone: 'error',
          text: CANNOT_WIDEN,
          items: widenings,
        });
      } else {
        this.pendingSaveSignal.set({ params, widenings });
      }
      return;
    }
    if (result?.success && result.state) {
      // Edits made while the save ran stay on top of the saved policy.
      this.apply(result.state, params.policy);
      this.messageSignal.set({ place: 'save', tone: 'done', text: 'Saved.' });
      return;
    }
    await this.fail('save', result, params.seenFingerprint);
  }

  private async run<M extends StateMethod>(
    action: BrowserProfileAction,
    place: MessagePlace,
    method: M,
    params: RpcMethodParams<M>,
    done: string | null,
    force = false,
  ): Promise<boolean> {
    if (this.busySignal() !== null && !force) return false;
    const seen = this.stateSignal()?.fingerprint;
    const call = this.begin(action);
    const result = await this.call(method, params);
    if (!this.end(action, call)) return false;
    if (!result?.success || !result.state) {
      await this.fail(place, result, seen);
      return false;
    }
    this.apply(result.state);
    if (done) this.messageSignal.set({ place, tone: 'done', text: done });
    return true;
  }

  /** Reloads the state, keeps the edits and says what happened near the cause. */
  private async fail(
    place: MessagePlace,
    result: BrowserProfileSaveResult | null,
    seenFingerprint: string | undefined,
  ): Promise<void> {
    const state = result?.state ?? (await this.reload());
    if (state) this.apply(state);
    const stale = state !== null && state.fingerprint !== seenFingerprint;
    let text = result?.error || NO_ANSWER;
    if (stale && place === 'save' && this.dirty()) text = STALE_SETTINGS;
    else if (stale && place === 'pending') {
      text =
        'Nothing was changed, because the settings file changed again. Check the new list, then choose again.';
    }
    this.messageSignal.set({ place, tone: 'error', text });
  }

  private async reload(): Promise<BrowserProfileStateView | null> {
    const call = ++this.lastCall;
    const result = await this.call('browserProfile:getState', {});
    return call === this.lastCall ? (result?.state ?? null) : null;
  }

  private begin(action: BrowserProfileAction): number {
    this.busySignal.set(action);
    this.messageSignal.set(null);
    return ++this.lastCall;
  }

  /** False when a newer call replaced this one: then its answer is old, and the state is read again. */
  private end(action: BrowserProfileAction, call: number): boolean {
    this.busySignal.update((busy) => (busy === action ? null : busy));
    if (call === this.lastCall) return true;
    void this.refresh();
    return false;
  }

  private apply(
    state: BrowserProfileStateView,
    base = this.stateSignal()?.policy,
  ): void {
    const draft = this.draftSignal();
    this.draftSignal.set(
      draft && base ? rebasePolicy(base, draft, state.policy) : state.policy,
    );
    this.stateSignal.set(state);
    this.loadSignal.set('ready');
  }

  private clearMessage(place: MessagePlace): void {
    if (this.messageSignal()?.place === place) this.messageSignal.set(null);
  }

  /** Null when the host did not answer, or answered with data that this screen cannot read. */
  private async call<M extends StateMethod>(
    method: M,
    params: RpcMethodParams<M>,
  ): Promise<BrowserProfileSaveResult | null> {
    try {
      const result = await this.rpc.call(method, params, {
        timeout: RPC_TIMEOUT_MS,
      });
      const data: BrowserProfileSaveResult | undefined = result.isSuccess()
        ? result.data
        : undefined;
      if (!isRecord(data)) return null;
      return data.state === undefined || isState(data.state) ? data : null;
    } catch {
      // degradation-audit: reported - the caller shows NO_ANSWER or the load error.
      return null;
    }
  }
}
