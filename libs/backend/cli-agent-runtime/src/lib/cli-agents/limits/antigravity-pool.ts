/** Stable pool names for Antigravity's grouped usage windows and model ids. */
export function antigravityModelPool(model: string | null | undefined): string | undefined {
  const id = model?.trim().toLowerCase();
  if (!id) return undefined;
  if (id === 'gemini' || id.startsWith('gemini-')) return 'gemini';
  if (id === 'claude-gpt' || id.startsWith('claude-') || id.startsWith('gpt-')) return 'claude-gpt';
  return undefined;
}

export function antigravityGroupPool(group: string | undefined): string | undefined {
  const name = group?.trim().toLowerCase();
  if (name === 'gemini models') return 'gemini';
  if (name === 'claude and gpt models') return 'claude-gpt';
  return undefined;
}
