/** Connections sharing the Antigravity profile keep distinct credentials. */
export type GeminiConnectionId = 'antigravity-cli' | 'gemini-api';

export function isGeminiConnectionId(id: unknown): id is GeminiConnectionId {
  return id === 'antigravity-cli' || id === 'gemini-api';
}

/** Both connections run on App Server. The physical slot 'codex' is not a connection. */
export type CodexConnectionId = 'openai-codex' | 'codex-api';

export function isCodexConnectionId(id: unknown): id is CodexConnectionId {
  return id === 'openai-codex' || id === 'codex-api';
}

// Only API connections own key slots. Never infer a slot from a runtime profile.
const NATIVE_API_KEYS = [
  { providerId: 'gemini-api', slot: 'antigravity' },
  { providerId: 'codex-api', slot: 'codex' },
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
