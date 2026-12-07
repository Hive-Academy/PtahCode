import { signal } from '@angular/core';

/**
 * Per-tab "seen" display keys behind the Display badge and the cards' "New"
 * chips (rail spec §3 inv. 5). The first sighting of a tab seeds it with every
 * current key (0 unseen). Keys merge into the seen set only while the Display
 * tab shows that tab; changing the bound tab never resets a count.
 */
export class RailSeenDisplays {
  private readonly seenByTab = new Map<string, ReadonlySet<string>>();
  private readonly shownByTab = signal<ReadonlyMap<string, ReadonlySet<string>>>(
    new Map(),
  );
  private readonly unseenByTab = signal<ReadonlyMap<string, number>>(new Map());
  /** The tab the Display tab is showing right now, or null. */
  private viewingTabId: string | null = null;
  /**
   * The set the Display tab marks "New" against. During a visit it keeps the
   * set from before the visit, so the chips stay until the visit ends.
   */
  public readonly shown = this.shownByTab.asReadonly();
  public readonly unseen = this.unseenByTab.asReadonly();

  /**
   * One step of the rail: the bound tab (null while a worker is bound), its
   * current display keys and whether the Display tab is showing it. A visit
   * ends when the Display tab closes or the bound tab changes, by any route
   * (tab switch, worker or child selection); its seen keys then become the
   * shown set, so a later visit starts with no stale "New" chips.
   */
  public sync(
    tabId: string | null,
    keys: readonly string[],
    viewing: boolean,
  ): void {
    const nowViewing = viewing ? tabId : null;
    if (this.viewingTabId !== null && this.viewingTabId !== nowViewing)
      this.endVisit(this.viewingTabId);
    this.viewingTabId = nowViewing;
    if (tabId !== null) this.track(tabId, keys, viewing);
  }

  /** Closed tabs drop their entries. */
  public forget(tabIds: readonly string[]): void {
    const drop = <T>(map: ReadonlyMap<string, T>): Map<string, T> => {
      const next = new Map(map);
      tabIds.forEach((id) => next.delete(id));
      return next;
    };
    tabIds.forEach((id) => this.seenByTab.delete(id));
    if (this.viewingTabId !== null && tabIds.includes(this.viewingTabId))
      this.viewingTabId = null;
    this.shownByTab.update(drop);
    this.unseenByTab.update(drop);
  }

  private track(tabId: string, keys: readonly string[], viewing: boolean): void {
    const known = this.seenByTab.get(tabId);
    let shown: ReadonlySet<string>;
    let unseen = 0;
    if (!known) {
      shown = new Set(keys);
      this.seenByTab.set(tabId, shown);
    } else if (viewing) {
      this.seenByTab.set(tabId, new Set([...known, ...keys]));
      shown = this.shownByTab().get(tabId) ?? known;
    } else {
      shown = known;
      unseen = keys.filter((key) => !known.has(key)).length;
    }
    this.setShown(tabId, shown);
    if ((this.unseenByTab().get(tabId) ?? 0) !== unseen)
      this.unseenByTab.update((map) => new Map(map).set(tabId, unseen));
  }

  /** What was seen during the visit is no longer new. */
  private endVisit(tabId: string): void {
    const seen = this.seenByTab.get(tabId);
    if (seen) this.setShown(tabId, seen);
  }

  private setShown(tabId: string, shown: ReadonlySet<string>): void {
    if (this.shownByTab().get(tabId) !== shown)
      this.shownByTab.update((map) => new Map(map).set(tabId, shown));
  }
}
