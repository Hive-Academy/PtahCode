import { HttpClient } from '@angular/common/http';
import { inject, Injectable, signal } from '@angular/core';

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

  /**
   * Shows the build-time snapshot first when there is one, then refreshes
   * from the GitHub API. If the refresh fails, a snapshot already on screen
   * stays, with `error` set so the page can say it may be out of date.
   */
  fetchReleases(count = 3): void {
    this.loading.set(this.releases().length === 0);
    this.error.set(null);

    this.http.get<GitHubRelease[]>(RELEASE_SNAPSHOT_URL).subscribe({
      next: (data) => {
        if (Array.isArray(data) && data.length > 0) {
          this.releases.set(data.slice(0, count).map((r) => this.parseRelease(r)));
          this.loading.set(false);
        }
        this.fetchFromGitHub(count);
      },
      // No snapshot (local dev, or the build could not reach GitHub).
      error: () => this.fetchFromGitHub(count),
    });
  }

  private fetchFromGitHub(count: number): void {
    this.http
      .get<GitHubRelease[]>(GITHUB_API, {
        params: { per_page: count.toString() },
      })
      .subscribe({
        next: (data) => {
          this.releases.set(data.map((r) => this.parseRelease(r)));
          this.error.set(null);
          this.loading.set(false);
        },
        error: (err) => {
          this.error.set(
            err.status === 403
              ? 'GitHub API rate limit reached. Please try again later.'
              : 'Failed to load releases. Please try again.',
          );
          this.loading.set(false);
        },
      });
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
