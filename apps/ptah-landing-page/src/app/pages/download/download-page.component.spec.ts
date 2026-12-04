/** @jest-environment jsdom */
import { PLATFORM_ID, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { GitHubReleaseService, ParsedRelease, SeoService } from '@ptah-web/core';
import { DownloadPageComponent } from './download-page.component';

function makeRelease(overrides: Partial<ParsedRelease> = {}): ParsedRelease {
  return {
    version: '1.0.0',
    tagName: 'electron-v1.0.0',
    name: 'PtahCode 1.0.0',
    publishedAt: '2026-10-01T12:00:00Z',
    releaseUrl: 'https://github.com/Hive-Academy/PtahCode/releases/tag/electron-v1.0.0',
    windows: [{
      label: 'Windows Installer (.exe)',
      fileName: 'PtahCode.exe',
      downloadUrl: 'https://github.com/Hive-Academy/PtahCode/releases/download/electron-v1.0.0/PtahCode.exe',
      size: '100 MB',
    }],
    macos: [],
    linux: [],
    ...overrides,
  };
}

function renderDownloadPage(options: {
  loading: boolean;
  error?: string;
  releases?: ParsedRelease[];
}): { fixture: ComponentFixture<DownloadPageComponent>; service: { fetchReleases: jest.Mock }; seo: { setPage: jest.Mock } } {
  const service = {
    releases: signal(options.releases ?? []),
    loading: signal(options.loading),
    error: signal(options.error ?? null),
    fetchReleases: jest.fn(),
  };
  const seo = { setPage: jest.fn() };
  TestBed.configureTestingModule({
    imports: [DownloadPageComponent],
    providers: [
      provideRouter([]),
      { provide: PLATFORM_ID, useValue: 'server' },
      { provide: GitHubReleaseService, useValue: service },
      { provide: SeoService, useValue: seo },
    ],
  });
  const fixture = TestBed.createComponent(DownloadPageComponent);
  fixture.detectChanges();
  return { fixture, service, seo };
}

function expandRelease(fixture: ComponentFixture<DownloadPageComponent>, version: string): void {
  const root = fixture.nativeElement as HTMLElement;
  const button = Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.includes(version));
  button?.click();
  fixture.detectChanges();
}

describe('DownloadPageComponent hero card', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('sets the page SEO and fetches three releases after render', async () => {
    const { fixture, seo, service } = renderDownloadPage({ loading: true });
    await fixture.whenStable();

    expect(seo.setPage).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Download PtahCode — AI Coding Agent for Windows, macOS & Linux',
      url: 'https://ptah.live/download',
    }));
    expect(service.fetchReleases).toHaveBeenCalledWith(3);
  });

  it('renders two sections: the stage with the hero card, then the releases', () => {
    const root = renderDownloadPage({ loading: false, releases: [makeRelease()] }).fixture.nativeElement as HTMLElement;
    const sections = Array.from(root.querySelectorAll('main > * > section'));
    const stage = root.querySelector('section[aria-labelledby="download-title"]');

    expect(sections.map((section) => section.getAttribute('aria-labelledby'))).toEqual(['download-title', 'releases-title']);
    expect(root.querySelector('h1')?.textContent?.trim()).toBe('Download PtahCode');
    expect(stage?.querySelector('ptah-lightfall')).not.toBeNull();
    expect(stage?.querySelector('img[src$="command-center.jpg"]')).toBeNull();
    expect(root.querySelector('#releases')?.textContent).toContain('Previous versions stay available here');
  });

  it('shows the latest release as an always-expanded, non-collapsible card in the stage', () => {
    const release = makeRelease();
    const root = renderDownloadPage({ loading: false, releases: [release] }).fixture.nativeElement as HTMLElement;
    const stage = root.querySelector('section[aria-labelledby="download-title"]') as HTMLElement;
    const card = stage.querySelector('.rl-release');

    expect(card?.querySelector('.rl-version')?.textContent?.trim()).toBe('1.0.0');
    expect(card?.querySelector('.rl-badge')?.textContent?.trim()).toBe('Latest');
    expect(card?.querySelector('.rl-date')?.textContent?.trim()).toBe('Oct 1, 2026');
    expect(card?.querySelector('button.rl-toggle')).toBeNull();
    expect(stage.textContent).toContain('Windows Installer (.exe)');
    const notes = Array.from(stage.querySelectorAll<HTMLAnchorElement>('a')).find((a) => a.textContent?.includes('View release notes'));
    expect(notes?.href).toBe(release.releaseUrl);
  });

  it('shows a loading state in the stage before releases arrive, with real destinations', () => {
    const root = renderDownloadPage({ loading: true }).fixture.nativeElement as HTMLElement;
    const stage = root.querySelector('section[aria-labelledby="download-title"]') as HTMLElement;

    expect(stage.textContent).toContain('Loading the latest release');
    expect(stage.querySelector('.rl-release')).toBeNull();
    // A prerendered page (or one with JavaScript disabled) never leaves the loading branch,
    // so it needs a real installer destination even before the GitHub request settles.
    expect(stage.querySelector<HTMLAnchorElement>('a[href="https://apps.microsoft.com/detail/9N80K3HFX0JT"]')).not.toBeNull();
    expect(stage.querySelector<HTMLAnchorElement>('a[href="https://github.com/Hive-Academy/PtahCode/releases"]')).not.toBeNull();
  });

  it('flags a cached hero release as stale when a later refresh fails', () => {
    const release = makeRelease();
    const root = renderDownloadPage({ loading: false, releases: [release], error: 'GitHub API rate limit reached.' })
      .fixture.nativeElement as HTMLElement;
    const stage = root.querySelector('section[aria-labelledby="download-title"]') as HTMLElement;

    expect(stage.querySelector('.rl-release')).not.toBeNull();
    expect(stage.textContent).toContain('Showing a cached version');
  });

  it('falls back to an all-releases link when the API errors out', () => {
    const root = renderDownloadPage({ loading: false, error: 'GitHub API rate limit reached.' }).fixture.nativeElement as HTMLElement;
    const stage = root.querySelector('section[aria-labelledby="download-title"]') as HTMLElement;
    const link = stage.querySelector<HTMLAnchorElement>('a[href="https://github.com/Hive-Academy/PtahCode/releases"]');

    expect(stage.textContent).toContain('GitHub API rate limit reached.');
    expect(link).not.toBeNull();
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('falls back to an all-releases link when no release details are available', () => {
    const root = renderDownloadPage({ loading: false }).fixture.nativeElement as HTMLElement;
    const stage = root.querySelector('section[aria-labelledby="download-title"]') as HTMLElement;

    expect(stage.textContent).toContain('No release details are available right now.');
    expect(stage.querySelector<HTMLAnchorElement>('a[href="https://github.com/Hive-Academy/PtahCode/releases"]')).not.toBeNull();
  });
});

describe('DownloadPageComponent release history', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('lists only the older releases, since the stage already shows the latest one', () => {
    const latest = makeRelease();
    const older = makeRelease({ version: '0.1.70', tagName: 'electron-v0.1.70' });
    const root = renderDownloadPage({ loading: false, releases: [latest, older] }).fixture.nativeElement as HTMLElement;
    const list = root.querySelector('#releases') as HTMLElement;

    expect(list.textContent).not.toContain('2.0.0');
    expect(list.querySelectorAll('.rl-release')).toHaveLength(1);
    expect(list.querySelector('.rl-version')?.textContent?.trim()).toBe('0.1.70');
    expect(list.querySelector('.rl-badge')).toBeNull();
  });

  it('explains there is no history yet when only the latest release exists', () => {
    const root = renderDownloadPage({ loading: false, releases: [makeRelease()] }).fixture.nativeElement as HTMLElement;
    const list = root.querySelector('#releases') as HTMLElement;

    expect(list.textContent).toContain('No earlier releases yet');
  });

  it('offers the Microsoft Store when an older release has no Windows asset', () => {
    const latest = makeRelease();
    const older = makeRelease({ version: '0.1.70', tagName: 'electron-v0.1.70', windows: [] });
    const { fixture } = renderDownloadPage({ loading: false, releases: [latest, older] });
    expandRelease(fixture, '0.1.70');
    const root = fixture.nativeElement as HTMLElement;
    const store = root.querySelector<HTMLAnchorElement>('[data-testid="microsoft-store-link"]');

    expect(store?.href).toBe('https://apps.microsoft.com/detail/9N80K3HFX0JT');
    expect(root.textContent).toContain('No macOS builds');
    expect(root.textContent).toContain('No Linux builds');
  });

  it('links an expanded older release to its notes and collapses on a second click', () => {
    const latest = makeRelease();
    const older = makeRelease({ version: '0.1.70', tagName: 'electron-v0.1.70' });
    const { fixture } = renderDownloadPage({ loading: false, releases: [latest, older] });
    const root = fixture.nativeElement as HTMLElement;
    expandRelease(fixture, '0.1.70');

    const notes = Array.from(root.querySelectorAll<HTMLAnchorElement>('a')).find((a) => a.textContent?.includes('View release notes'));
    expect(notes?.href).toBe(older.releaseUrl);
    expect(root.querySelector('#releases .rl-toggle')?.getAttribute('aria-expanded')).toBe('true');

    expandRelease(fixture, '0.1.70');
    expect(root.querySelector('#releases .rl-toggle')?.getAttribute('aria-expanded')).toBe('false');
  });

  it('retries the fetch from the error state', () => {
    const { fixture, service } = renderDownloadPage({ loading: false, error: 'GitHub API rate limit reached.' });
    const root = fixture.nativeElement as HTMLElement;
    service.fetchReleases.mockClear();
    Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.includes('Try Again'))?.click();

    expect(root.textContent).toContain('GitHub API rate limit reached.');
    expect(service.fetchReleases).toHaveBeenCalledWith(3);
  });
});
