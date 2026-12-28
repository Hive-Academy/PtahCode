import { DestroyRef, Injectable, Injector, inject, signal, untracked } from '@angular/core';
import {
  GIT_ROOT_MISSING_MESSAGE,
  GIT_ROOT_UNAVAILABLE_MESSAGE,
  isSameWorkingRoot,
  normalizeWorkspaceRoot,
} from '@ptah-extension/shared';
import { Subject } from 'rxjs';
import { rpcCall, type RpcCallResult } from './rpc-call.util';
import { VSCodeService } from './vscode.service';

const PROBE_DELAYS = [5_000, 15_000, 60_000];
interface RootProbe {
  path: string;
  attempt: number;
  due: number;
}

export const UNAVAILABLE_GIT_ROOT_MS = 60_000;
export const MAX_UNAVAILABLE_GIT_ROOT_MS = 15 * 60_000;
const MAX_STRIKE_KEYS = 200;

/** The exclusion window for one root after its `strike`-th refusal. */
function windowForStrike(strike: number): number {
  return Math.min(
    UNAVAILABLE_GIT_ROOT_MS * 2 ** (strike - 1),
    MAX_UNAVAILABLE_GIT_ROOT_MS,
  );
}

/** Renderer-wide, short-lived record of roots refused by the host. */
@Injectable({ providedIn: 'root' })
export class UnavailableGitRootsStore {
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly probes = new Map<string, RootProbe>();
  private readonly resumed = new Subject<string>();
  readonly resumed$ = this.resumed.asObservable();
  private readonly entries = signal<readonly { path: string; until: number }[]>([]);
  readonly roots = this.entries.asReadonly();
  /**
   * Refusals per root, keyed by the first spelling the store saw. Survives
   * expiry, so a root that keeps missing backs off instead of looping every
   * {@link UNAVAILABLE_GIT_ROOT_MS}; `clear` forgets them because a
   * successful read means the root is back.
   */
  private readonly strikes = new Map<string, number>();
  private expiry: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.destroyRef.onDestroy(() => {
      if (this.expiry !== null) clearTimeout(this.expiry);
      this.probes.clear();
      this.resumed.complete();
    });
  }

  isPaused(path: string): boolean {
    if (!path.trim()) return false;
    return this.roots().some(
      (entry) => entry.until === Infinity && isSameWorkingRoot(entry.path, path),
    );
  }

  /** Older hosts send only a message. A probe timeout must never start an episode. */
  pauseIfUnavailable(path: string, result: RpcCallResult<unknown>): boolean {
    if (!path.trim() || result.success || this.destroyRef.destroyed) return false;
    const unavailable = result.errorCode
      ? result.errorCode === 'GIT_ROOT_UNAVAILABLE'
      : result.error === GIT_ROOT_MISSING_MESSAGE || result.error === GIT_ROOT_UNAVAILABLE_MESSAGE;
    if (!unavailable) return false;
    const key = normalizeWorkspaceRoot(path);
    if (this.probes.has(key)) return true;

    console.warn('[UnavailableGitRootsStore]', GIT_ROOT_UNAVAILABLE_MESSAGE);
    this.probes.set(key, { path, attempt: 0, due: Date.now() + PROBE_DELAYS[0] });
    // Keep the exclusion through failed probes, independent of legacy strike expiry.
    this.entries.update((entries) => [
      ...entries.filter((entry) => !isSameWorkingRoot(entry.path, path)),
      { path, until: Infinity },
    ]);
    this.scheduleExpiry();
    return true;
  }

  private async probe(probe: RootProbe): Promise<void> {
    const key = normalizeWorkspaceRoot(probe.path);
    probe.due = Infinity;
    try {
      const result = await rpcCall(
        this.injector.get(VSCodeService),
        'git:remotes',
        { workspaceRoot: probe.path },
        10_000,
      );
      if (this.probes.get(key) !== probe) return;
      if (result.success) {
        this.clear(probe.path);
        return;
      }
    } catch {
      // The episode was logged on admission. Transport failures retry below.
    }
    if (this.probes.get(key) !== probe) return;
    probe.attempt = Math.min(probe.attempt + 1, PROBE_DELAYS.length - 1);
    probe.due = Date.now() + PROBE_DELAYS[probe.attempt];
    this.scheduleExpiry();
  }

  mark(path: string): void {
    if (this.probes.has(normalizeWorkspaceRoot(path))) return;
    const key = this.strikeKeyFor(path) ?? path;
    const strikes = this.strikes.get(key) ?? 0;
    const live = this.entries().some((entry) => entry.until > Date.now() && isSameWorkingRoot(entry.path, path));
    // A refusal while the root is already excluded refreshes the window only.
    const windowMs = live
      ? windowForStrike(Math.max(strikes, 1))
      : windowForStrike(strikes + 1);
    if (!live) {
      if (!this.strikes.has(key) && this.strikes.size >= MAX_STRIKE_KEYS) {
        const oldest = this.strikes.keys().next().value;
        if (oldest !== undefined) this.strikes.delete(oldest);
      }
      this.strikes.set(key, strikes + 1);
    }
    this.entries.update((entries) => [
      ...entries.filter((entry) => !isSameWorkingRoot(entry.path, path)),
      { path, until: Date.now() + windowMs },
    ]);
    this.scheduleExpiry();
  }

  clear(path: string): void {
    const key = this.strikeKeyFor(path);
    if (key !== null) this.strikes.delete(key);
    const paused = this.probes.has(normalizeWorkspaceRoot(path));
    this.release(path);
    if (paused) this.resumed.next(path);
  }

  release(path: string): void {
    this.probes.delete(normalizeWorkspaceRoot(path));
    this.entries.update((entries) => entries.filter((entry) => !isSameWorkingRoot(entry.path, path)));
    this.scheduleExpiry();
  }

  /** The stored strike key of this root, or null when the root has none. */
  private strikeKeyFor(path: string): string | null {
    for (const key of this.strikes.keys()) {
      if (isSameWorkingRoot(key, path)) return key;
    }
    return null;
  }

  private scheduleExpiry(): void {
    if (this.expiry !== null) clearTimeout(this.expiry);
    const entries = untracked(this.entries);
    let next = Math.min(...entries.map((entry) => entry.until));
    for (const probe of this.probes.values()) next = Math.min(next, probe.due);
    if (!Number.isFinite(next)) {
      this.expiry = null;
      return;
    }
    this.expiry = setTimeout(() => {
      const now = Date.now();
      if (this.entries().some((entry) => entry.until <= now)) {
        this.entries.update((current) => current.filter((entry) => entry.until > now));
      }
      for (const probe of this.probes.values()) {
        if (probe.due <= now) void this.probe(probe);
      }
      this.scheduleExpiry();
    }, Math.max(0, next - Date.now()));
  }
}
