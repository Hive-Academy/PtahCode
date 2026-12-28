/** @jest-environment jsdom */
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import {
  GitHubRelease,
  GitHubReleaseService,
  RELEASE_SNAPSHOT_URL,
} from './github-release.service';

function release(
  assets: readonly { name: string; browser_download_url: string }[],
): GitHubRelease {
  return {
    tag_name: 'electron-v2.0.0',
    name: 'PtahCode 2.0.0',
    published_at: '2026-12-01T00:00:00Z',
    html_url:
      'https://github.com/Hive-Academy/PtahCode/releases/tag/electron-v2.0.0',
    assets: assets.map((a) => ({ ...a, size: 1000 })),
  };
}

describe('GitHubReleaseService', () => {
  let service: GitHubReleaseService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(GitHubReleaseService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => httpMock.verify());

  const isApi = (r: { url: string }) =>
    r.url.startsWith(
      'https://api.github.com/repos/Hive-Academy/PtahCode/releases',
    );
  const noSnapshot = () =>
    httpMock
      .expectOne(RELEASE_SNAPSHOT_URL)
      .flush('Not found', { status: 404, statusText: 'Not Found' });

  it('excludes the .blockmap sidecar from the macOS zip asset, so the hero CTA never offers it', () => {
    service.fetchReleases(1);
    noSnapshot();
    const req = httpMock.expectOne((r) =>
      r.url.startsWith(
        'https://api.github.com/repos/Hive-Academy/PtahCode/releases',
      ),
    );
    req.flush([
      release([
        {
          name: 'Ptah-2.0.0-arm64-mac.zip',
          browser_download_url:
            'https://example.invalid/Ptah-2.0.0-arm64-mac.zip',
        },
        {
          name: 'Ptah-2.0.0-arm64-mac.zip.blockmap',
          browser_download_url:
            'https://example.invalid/Ptah-2.0.0-arm64-mac.zip.blockmap',
        },
      ]),
    ]);

    const [parsed] = service.releases();
    expect(parsed.macos.map((asset) => asset.fileName)).toEqual([
      'Ptah-2.0.0-arm64-mac.zip',
    ]);
  });

  const v = (version: string): GitHubRelease => ({
    ...release([
      {
        name: `Ptah-${version}.AppImage`,
        browser_download_url: `https://example.invalid/${version}`,
      },
    ]),
    tag_name: `electron-v${version}`,
  });

  it('shows the build-time snapshot at once, then replaces it with the live list', () => {
    service.fetchReleases(3);
    httpMock.expectOne(RELEASE_SNAPSHOT_URL).flush([v('2.1.2')]);
    expect(service.loading()).toBe(false);
    expect(service.releases().map((r) => r.version)).toEqual(['2.1.2']);

    httpMock.expectOne(isApi).flush([v('2.1.3'), v('2.1.2')]);
    expect(service.releases().map((r) => r.version)).toEqual([
      '2.1.3',
      '2.1.2',
    ]);
    expect(service.error()).toBeNull();
  });

  it('keeps the snapshot on screen and flags it when the GitHub API fails', () => {
    service.fetchReleases(3);
    httpMock.expectOne(RELEASE_SNAPSHOT_URL).flush([v('2.1.3')]);
    httpMock
      .expectOne(isApi)
      .flush('rate limited', { status: 403, statusText: 'Forbidden' });

    expect(service.releases().map((r) => r.version)).toEqual(['2.1.3']);
    expect(service.loading()).toBe(false);
    expect(service.error()).toBe(
      'GitHub API rate limit reached. Please try again later.',
    );
  });

  it('falls back to the GitHub API alone when there is no snapshot', () => {
    service.fetchReleases(3);
    expect(service.loading()).toBe(true);
    noSnapshot();
    httpMock.expectOne(isApi).flush([v('2.1.3')]);
    expect(service.releases().map((r) => r.version)).toEqual(['2.1.3']);
    expect(service.loading()).toBe(false);
  });

  it('ignores an empty snapshot', () => {
    service.fetchReleases(3);
    httpMock.expectOne(RELEASE_SNAPSHOT_URL).flush([]);
    expect(service.loading()).toBe(true);
    httpMock.expectOne(isApi).flush([v('2.1.3')]);
    expect(service.releases().map((r) => r.version)).toEqual(['2.1.3']);
  });
  it('shows the live list even while the snapshot is still loading, and cancels the snapshot', () => {
    service.fetchReleases(3);
    const snapshot = httpMock.expectOne(RELEASE_SNAPSHOT_URL);
    httpMock.expectOne(isApi).flush([v('2.1.3')]);
    expect(service.releases().map((r) => r.version)).toEqual(['2.1.3']);
    expect(service.loading()).toBe(false);
    expect(snapshot.cancelled).toBe(true);
  });

  it('treats an empty live list as no answer, so the snapshot still shows and stays in use', () => {
    service.fetchReleases(3);
    const snapshot = httpMock.expectOne(RELEASE_SNAPSHOT_URL);
    httpMock.expectOne(isApi).flush([]);
    expect(snapshot.cancelled).toBe(false);
    snapshot.flush([v('2.1.2')]);
    expect(service.releases().map((r) => r.version)).toEqual(['2.1.2']);

    // The next fetch still asks for the snapshot, since no live list arrived.
    service.fetchReleases(3);
    httpMock.expectOne(RELEASE_SNAPSHOT_URL).flush([v('2.1.2')]);
    httpMock.expectOne(isApi).flush([]);
    expect(service.releases().map((r) => r.version)).toEqual(['2.1.2']);
  });

  it('keeps the live list when the page is opened again and the refresh fails', () => {
    service.fetchReleases(3);
    noSnapshot();
    httpMock.expectOne(isApi).flush([v('2.1.3')]);

    service.fetchReleases(3);
    httpMock.expectNone(RELEASE_SNAPSHOT_URL);
    httpMock
      .expectOne(isApi)
      .flush('down', { status: 500, statusText: 'Server Error' });

    expect(service.releases().map((r) => r.version)).toEqual(['2.1.3']);
    expect(service.error()).toBe('Failed to load releases. Please try again.');
  });

  it('ignores answers to a fetch that a newer fetch replaced', () => {
    service.fetchReleases(3);
    noSnapshot();
    const firstApi = httpMock.expectOne(isApi);

    service.fetchReleases(3);
    expect(firstApi.cancelled).toBe(true);
    noSnapshot();
    httpMock.expectOne(isApi).flush([v('2.1.4')]);

    expect(service.releases().map((r) => r.version)).toEqual(['2.1.4']);
  });

  it('skips a snapshot entry without a date or release page', () => {
    service.fetchReleases(3);
    const noDate: Partial<GitHubRelease> = { ...v('2.1.2') };
    delete noDate.published_at;
    httpMock.expectOne(RELEASE_SNAPSHOT_URL).flush([noDate]);
    expect(service.releases()).toEqual([]);
    httpMock.expectOne(isApi).flush([v('2.1.3')]);
    expect(service.releases().map((r) => r.version)).toEqual(['2.1.3']);
  });

  it('skips a snapshot with a broken entry and still loads the live list', () => {
    service.fetchReleases(3);
    httpMock
      .expectOne(RELEASE_SNAPSHOT_URL)
      .flush([{ name: 'no tag or assets' }]);
    expect(service.releases()).toEqual([]);
    expect(service.loading()).toBe(true);

    httpMock.expectOne(isApi).flush([v('2.1.3')]);
    expect(service.releases().map((r) => r.version)).toEqual(['2.1.3']);
    expect(service.loading()).toBe(false);
  });
});
