import type { ProvidersConnection } from '@ptah-extension/core';

// TODO(#1732, #1758): Interim display derives the Codex sign-in mode from the stored-key status row.
// #1732 proposes `codex-api` for the Codex API-key connection. ChatGPT sign-in stays `openai-codex`.
// Replace this derivation with that provider id when #1732 lands.
export function codexSignInLabels(
  id: string,
  mode: ProvidersConnection['signInMode'],
) {
  if (id !== 'openai-codex' || !mode) return null;
  return mode === 'api-key'
    ? { badge: 'API key', label: 'API key' }
    : { badge: 'ChatGPT', label: 'ChatGPT sign-in' };
}
