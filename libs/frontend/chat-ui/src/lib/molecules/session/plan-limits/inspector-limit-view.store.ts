import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { LoggingService } from '@ptah-extension/core';

export type InspectorLimitView = 'dials' | 'bars';
export const INSPECTOR_LIMIT_VIEW_STORAGE_KEY = 'ptah.inspector-limit-view.v1';

const LOG_CONTEXT = 'InspectorLimitView';

type StorageFailureKind = 'read' | 'write';

function parseStoredView(raw: string | null): InspectorLimitView {
  return raw === 'bars' ? 'bars' : 'dials';
}

/** The plan limit view shared by inspectors in the same storage scope. */
@Injectable({ providedIn: 'root' })
export class InspectorLimitViewStore {
  private readonly logger = inject(LoggingService);
  private readonly viewState = signal<InspectorLimitView>('dials');
  private readonly reportedFailures = new Set<StorageFailureKind>();

  readonly view = this.viewState.asReadonly();

  constructor() {
    this.viewState.set(this.restore());
    if (typeof window === 'undefined') return;
    const onStorage = (event: StorageEvent): void => this.onStorage(event);
    window.addEventListener('storage', onStorage);
    inject(DestroyRef).onDestroy(() =>
      window.removeEventListener('storage', onStorage),
    );
  }

  setView(view: InspectorLimitView): void {
    this.viewState.set(view);
    try {
      localStorage.setItem(INSPECTOR_LIMIT_VIEW_STORAGE_KEY, view);
    } catch (error) {
      this.reportFailure('write', error);
    }
  }

  private restore(): InspectorLimitView {
    try {
      return parseStoredView(
        localStorage.getItem(INSPECTOR_LIMIT_VIEW_STORAGE_KEY),
      );
    } catch (error) {
      // degradation-audit: reported - storage read failure is logged via LoggingService.warn;
      // the default dials view is used
      this.reportFailure('read', error);
      return 'dials';
    }
  }

  /** Apply changes from another document without writing them back. */
  private onStorage(event: StorageEvent): void {
    // A null key means that the other document cleared the whole storage.
    if (event.key !== null && event.key !== INSPECTOR_LIMIT_VIEW_STORAGE_KEY) return;
    if (!this.isLocalStorage(event.storageArea)) return;
    this.viewState.set(parseStoredView(event.newValue));
  }

  private isLocalStorage(area: Storage | null): boolean {
    if (area === null) return false;
    let local: Storage | null = null;
    try {
      local = window.localStorage;
    } catch (error) {
      this.reportFailure('read', error);
    }
    return area === local;
  }

  private reportFailure(kind: StorageFailureKind, error: unknown): void {
    if (this.reportedFailures.has(kind)) return;
    this.reportedFailures.add(kind);
    this.logger.warn(
      LOG_CONTEXT,
      `${kind} failed; view kept in memory only`,
      error,
    );
  }
}
