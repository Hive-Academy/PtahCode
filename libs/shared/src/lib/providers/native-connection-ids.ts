/** Connections sharing the Antigravity profile keep distinct credentials. */
export type GeminiConnectionId = 'antigravity-cli' | 'gemini-api';

export function isGeminiConnectionId(id: unknown): id is GeminiConnectionId {
  return id === 'antigravity-cli' || id === 'gemini-api';
}

// Only API connections own key slots. Never infer a slot from a runtime profile.
const NATIVE_API_KEYS = [
  { providerId: 'gemini-api', slot: 'antigravity' },
] as const;

export type NativeApiProviderId = (typeof NATIVE_API_KEYS)[number]['providerId'];
export type NativeApiKeySlot = (typeof NATIVE_API_KEYS)[number]['slot'];

export function nativeApiKeySlotFor(id: unknown): NativeApiKeySlot | undefined {
  return NATIVE_API_KEYS.find((entry) => entry.providerId === id)?.slot;
}

/** Resolve a changed storage slot to the connection whose status is stale. */
export function nativeApiProviderIdForSlot(
  slot: unknown,
): NativeApiProviderId | undefined {
  return NATIVE_API_KEYS.find((entry) => entry.slot === slot)?.providerId;
}

export function isNativeApiProviderId(id: unknown): id is NativeApiProviderId {
  return nativeApiKeySlotFor(id) !== undefined;
}

export function isNativeApiKeySlot(slot: unknown): slot is NativeApiKeySlot {
  return nativeApiProviderIdForSlot(slot) !== undefined;
}
