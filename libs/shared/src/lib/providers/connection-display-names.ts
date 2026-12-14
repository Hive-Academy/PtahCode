import type { QuotaOwnerRef } from '../types/plan-limit.types';

/** Display only. Provider ids remain the wire and storage values. */
export const CONNECTION_DISPLAY_NAMES = {
  'claude-cli': 'Claude (subscription)',
  anthropic: 'Claude (API)',
  'openai-codex': 'Codex (subscription)',
  'codex-api': 'Codex (API)',
  'antigravity-cli': 'Antigravity (subscription)',
  'gemini-api': 'Antigravity (API)',
} as const;

export function connectionDisplayName(id: string): string | undefined {
  return Object.hasOwn(CONNECTION_DISPLAY_NAMES, id)
    ? CONNECTION_DISPLAY_NAMES[id as keyof typeof CONNECTION_DISPLAY_NAMES]
    : undefined;
}

/** Plan owners use profile ids. An unknown Claude owner does not identify a payer. */
export function planConnectionDisplayName(owner: QuotaOwnerRef): string | undefined {
  if (owner.providerId === 'antigravity') return CONNECTION_DISPLAY_NAMES['antigravity-cli'];
  if (owner.providerId === 'anthropic') {
    if (owner.identityKind === 'unknown') return undefined;
    return owner.identityKind === 'credential'
      ? CONNECTION_DISPLAY_NAMES.anthropic
      : CONNECTION_DISPLAY_NAMES['claude-cli'];
  }
  return connectionDisplayName(owner.providerId);
}
