/**
 * Local provider health (`provider:localHealth`, TASK_2027_049_93ca).
 *
 * One answer to "is this local model server ready": it is reachable, the
 * saved key is accepted, and a model is loaded. The host probes the server's
 * OpenAI-style model list on this computer only (127.0.0.1 or [::1];
 * `localhost` is checked as 127.0.0.1).
 *
 * The result never carries the key. An unhealthy server is a `state`, not an
 * error: the call rejects only for a request that is not valid.
 */

import { UNSLOTH_PROVIDER_ENTRY } from '../../providers/entries/unsloth-provider-entry';

/** Built-in providers whose local server the health check can probe. */
export const LOCAL_HEALTH_PROVIDER_IDS = [UNSLOTH_PROVIDER_ENTRY.id] as const;

export type LocalHealthProviderId = (typeof LOCAL_HEALTH_PROVIDER_IDS)[number];

/** True when `providerId` names a provider that {@link LOCAL_HEALTH_PROVIDER_IDS} lists. */
export function isLocalHealthProviderId(
  providerId: string,
): providerId is LocalHealthProviderId {
  return (LOCAL_HEALTH_PROVIDER_IDS as readonly string[]).includes(providerId);
}

/**
 * - `ready`: reachable, key accepted, at least one model is loaded.
 * - `no-model`: reachable and key accepted, but no model is loaded.
 * - `models-unrecognised`: reachable, but Ptah could not read the IDs of the
 *   listed models, so it cannot tell whether one is loaded.
 * - `missing-key`: no key is saved for this provider.
 * - `bad-key`: the server refused the saved key.
 * - `unreachable`: nothing answered at the address (not started, wrong port).
 * - `unavailable`: something answered but not with a model list, or the
 *   saved address is not on this computer (`notLocal`).
 * - `check-failed`: Ptah could not read or send the saved key (secret-store
 *   error, key-read timeout, a key that is not valid in a header) or the
 *   check ran out of time, also while the server was busy; nothing is known
 *   about the server.
 */
export type LocalProviderHealthState =
  | 'ready'
  | 'no-model'
  | 'models-unrecognised'
  | 'missing-key'
  | 'bad-key'
  | 'unreachable'
  | 'unavailable'
  | 'check-failed';

export interface LocalProviderHealthModel {
  readonly id: string;
  /** Context window the server reports for the model, when it does. */
  readonly contextWindow?: number;
  /** Whether the server reports the model as loaded; absent when it does not say. */
  readonly loaded?: boolean;
}

export interface ProviderLocalHealthParams {
  readonly providerId: LocalHealthProviderId;
}

export interface ProviderLocalHealthResult {
  readonly providerId: LocalHealthProviderId;
  readonly state: LocalProviderHealthState;
  /**
   * The origin that was checked, e.g. `http://127.0.0.1:8888`. For an address
   * that is not checked, only its `scheme://host:port` (empty when it does
   * not parse): never a key, user info, path or query.
   */
  readonly address: string;
  /** Set when the saved address is not on this computer, so no request was made. */
  readonly notLocal?: true;
  /** Models the server listed. Present for `ready` and `no-model`. */
  readonly models?: readonly LocalProviderHealthModel[];
  /** ISO time of the check. */
  readonly checkedAt: string;
}
