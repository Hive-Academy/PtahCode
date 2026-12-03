/** @jest-environment jsdom */
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { GitHubRelease, GitHubReleaseService } from './github-release.service';

function release(assets: readonly { name: string; browser_download_url: string }[]): GitHubRelease {
  return {
    tag_name: 'electron-v2.0.0',
    name: 'PtahCode 2.0.0',
    published_at: '2026-12-01T00:00:00Z',
    html_url: 'https://github.com/Hive-Academy/PtahCode/releases/tag/electron-v2.0.0',
    assets: assets.map((a) => ({ ...a, size: 1000 })),
  };
}

describe('GitHubReleaseService', () => {
  let service: GitHubReleaseService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    service = TestBed.inject(GitHubReleaseService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => httpMock.verify());

  it('excludes the .blockmap sidecar from the macOS zip asset, so the hero CTA never offers it', () => {
    service.fetchReleases(1);
    const req = httpMock.expectOne((r) => r.url.startsWith('https://api.github.com/repos/Hive-Academy/PtahCode/releases'));
    req.flush([
      release([
        { name: 'Ptah-2.0.0-arm64-mac.zip', browser_download_url: 'https://example.invalid/Ptah-2.0.0-arm64-mac.zip' },
        {
          name: 'Ptah-2.0.0-arm64-mac.zip.blockmap',
          browser_download_url: 'https://example.invalid/Ptah-2.0.0-arm64-mac.zip.blockmap',
        },
      ]),
    ]);

    const [parsed] = service.releases();
    expect(parsed.macos.map((asset) => asset.fileName)).toEqual(['Ptah-2.0.0-arm64-mac.zip']);
  });
});
