const STORAGE_KEY = 'ptah.sessionStarts.hiddenReconciliation';
/** Oldest first. A record the backend dropped while closed leaves its id here. */
const MAX_IDS = 200;

export function readHiddenStarts(): ReadonlySet<string> {
  try {
    const saved: unknown = JSON.parse(
      localStorage.getItem(STORAGE_KEY) ?? '[]',
    );
    if (!Array.isArray(saved)) throw new Error('not a list');
    return new Set(saved.filter((id) => typeof id === 'string'));
  } catch {
    // degradation-audit: reported - show every card when the list is unknown.
    console.warn('[HiddenSessionStarts] could not read dismissed cards');
    return new Set();
  }
}

export function saveHiddenStarts(ids: readonly string[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(ids.slice(-MAX_IDS)));
  } catch {
    // degradation-audit: reported - the card stays hidden until a reload.
    console.warn('[HiddenSessionStarts] could not save dismissed cards');
  }
}
