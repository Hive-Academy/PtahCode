import { HttpClient } from '@angular/common/http';
import { inject, Injectable, signal } from '@angular/core';
import type { Subscription } from 'rxjs';

export interface ReleaseAsset {
  name: string;
  size: number;
  browser_download_url: string;
}

export interface GitHubRelease {
  tag_name: string;
  name: string;
  published_at: string;
  html_url: string;
  assets: ReleaseAsset[];
}

export interface PlatformAsset {
  label: string;
  fileName: string;
  downloadUrl: string;
  size: string;
}

export interface ParsedRelease {
  version: string;
  tagName: string;
  name: string;
  publishedAt: string;
  releaseUrl: string;
  windows: PlatformAsset[];
  macos: PlatformAsset[];
  linux: PlatformAsset[];
}

const GITHUB_API =
  'https://api.github.com/repos/Hive-Academy/PtahCode/releases';

/**
 * Same-origin copy of the newest releases, written into the build output by
 * `scripts/landing/write-release-snapshot.mjs` at deploy time. It shows the
 * release card without waiting on the GitHub API (which allows 60 calls an
 * hour per visitor IP), and stays on screen if that call fails.
 */
export const RELEASE_SNAPSHOT_URL = '/releases.json';

@Injectable({ providedIn: 'root' })
export class GitHubReleaseService {
  private readonly http = inject(HttpClient);

  readonly releases = signal<ParsedRelease[]>([]);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);

  /** Bumped on each fetch, so answers to an older fetch are ignored. */
  private fetchId = 0;
  /** Set once a usable live GitHub list is on screen; the snapshot never replaces it. */
  private hasLiveList = false;
  /** The requests of the current fetch, cancelled when a newer fetch starts. */
  private snapshotRequest: Subscription | null = null;
  private liveRequest: Subscription | null = null;

  /**
   * Asks for the build-time snapshot and the GitHub API at the same time.
   * The snapshot fills the page only while no live list has arrived, so a
   * slow snapshot never holds up the live list and never replaces it. If the
   * live call fails, what is on screen stays, with `error` set so the page
   * can say it may be out of date. An empty live list counts as no answer,
   * so it never clears what is on screen.
   */
  fetchReleases(count = 3): void {
    const id = ++this.fetchId;
    // A newer fetch replaces the older one's requests, so they stop using
    // the visitor's GitHub API allowance.
    this.snapshotRequest?.unsubscribe();
    this.liveRequest?.unsubscribe();
    this.snapshotRequest = null;
    this.loading.set(this.releases().length === 0);
    this.error.set(null);

    if (!this.hasLiveList) {
      this.snapshotRequest = this.http
        .get<unknown>(RELEASE_SNAPSHOT_URL)
        .subscribe({
          next: (data) => {
            if (id !== this.fetchId || this.hasLiveList) return;
            const snapshot = this.parseSnapshot(data, count);
            if (snapshot.length > 0) {
              this.releases.set(snapshot);
              this.loading.set(false);
            }
          },
          // No snapshot (local dev, or the build could not reach GitHub): the
          // live call below decides.
          error: () => undefined,
        });
    }

    this.liveRequest = this.http
      .get<GitHubRelease[]>(GITHUB_API, {
        params: { per_page: count.toString() },
      })
      .subscribe({
        next: (data) => {
          if (id !== this.fetchId) return;
          this.loading.set(false);
          // No releases: keep what is on screen and let a pending snapshot fill it.
          if (!Array.isArray(data) || data.length === 0) return;
          this.releases.set(data.map((r) => this.parseRelease(r)));
          this.hasLiveList = true;
          this.error.set(null);
          this.snapshotRequest?.unsubscribe();
          this.snapshotRequest = null;
        },
        error: (err) => {
          if (id !== this.fetchId) return;
          this.error.set(
            err.status === 403
              ? 'GitHub API rate limit reached. Please try again later.'
              : 'Failed to load releases. Please try again.',
          );
          this.loading.set(false);
        },
      });
  }

  /** Parses the snapshot, or returns nothing when any entry is not a usable release. */
  private parseSnapshot(data: unknown, count: number): ParsedRelease[] {
    if (!Array.isArray(data)) return [];
    const entries = data.slice(0, count);
    return entries.every((r) => this.isRelease(r))
      ? entries.map((r: GitHubRelease) => this.parseRelease(r))
      : [];
  }

  private isRelease(value: unknown): value is GitHubRelease {
    if (typeof value !== 'object' || value === null) return false;
    const r = value as Partial<GitHubRelease>;
    return (
      typeof r.tag_name === 'string' &&
      typeof r.published_at === 'string' &&
      typeof r.html_url === 'string' &&
      Array.isArray(r.assets) &&
      r.assets.every(
        (a) =>
          typeof a?.name === 'string' &&
          typeof a.size === 'number' &&
          typeof a.browser_download_url === 'string',
      )
    );
  }

  private parseRelease(release: GitHubRelease): ParsedRelease {
    const version = release.tag_name.replace('electron-v', '');
    const installAssets = release.assets.filter(
      (a) => !a.name.endsWith('.yml') && !a.name.endsWith('.yaml'),
    );

    return {
      version,
      tagName: release.tag_name,
      name: release.name,
      publishedAt: release.published_at,
      releaseUrl: release.html_url,
      windows: this.filterPlatform(installAssets, 'windows'),
      macos: this.filterPlatform(installAssets, 'macos'),
      linux: this.filterPlatform(installAssets, 'linux'),
    };
  }

  private filterPlatform(
    assets: ReleaseAsset[],
    platform: 'windows' | 'macos' | 'linux',
  ): PlatformAsset[] {
    return assets
      .filter((a) => this.matchesPlatform(a.name, platform))
      .map((a) => ({
        label: this.getAssetLabel(a.name, platform),
        fileName: a.name,
        downloadUrl: a.browser_download_url,
        size: this.formatSize(a.size),
      }));
  }

  private matchesPlatform(
    name: string,
    platform: 'windows' | 'macos' | 'linux',
  ): boolean {
    const lower = name.toLowerCase();
    switch (platform) {
      case 'windows':
        return lower.endsWith('.exe');
      case 'macos':
        return lower.endsWith('.dmg') || lower.endsWith('-mac.zip');
      case 'linux':
        return lower.endsWith('.appimage') || lower.endsWith('.deb');
    }
  }

  private getAssetLabel(
    name: string,
    platform: 'windows' | 'macos' | 'linux',
  ): string {
    const lower = name.toLowerCase();
    if (platform === 'windows') return 'Windows Installer (.exe)';
    if (platform === 'macos') {
      if (lower.endsWith('.dmg')) return 'macOS Apple Silicon (.dmg)';
      return 'macOS Apple Silicon (.zip)';
    }
    if (lower.endsWith('.appimage')) return 'Linux AppImage';
    if (lower.endsWith('.deb')) return 'Debian / Ubuntu (.deb)';
    return name;
  }

  private formatSize(bytes: number): string {
    const mb = bytes / (1024 * 1024);
    return mb >= 1000 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
  }
}
