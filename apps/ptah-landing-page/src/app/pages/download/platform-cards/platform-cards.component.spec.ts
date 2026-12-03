/** @jest-environment jsdom */
import { TestBed } from '@angular/core/testing';
import type { ParsedRelease } from '@ptah-web/core';
import { PlatformCardsComponent } from './platform-cards.component';

const release: ParsedRelease = {
  version: '1.0.0',
  tagName: 'electron-v1.0.0',
  name: 'PtahCode 1.0.0',
  publishedAt: '2026-10-01T12:00:00Z',
  releaseUrl: 'https://github.com/Hive-Academy/PtahCode/releases/tag/electron-v1.0.0',
  windows: [],
  macos: [{ label: 'macOS Apple Silicon (.dmg)', fileName: 'PtahCode.dmg', downloadUrl: 'https://example.invalid/PtahCode.dmg', size: '1 MB' }],
  linux: [],
};

function render(os: 'windows' | 'macos' | 'linux' | null, latest: ParsedRelease | null): HTMLElement {
  const fixture = TestBed.createComponent(PlatformCardsComponent);
  fixture.componentRef.setInput('os', os);
  fixture.componentRef.setInput('latest', latest);
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

describe('PlatformCardsComponent', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('orders the cards macOS, Windows, Linux so Windows sits under the beam', () => {
    const root = render(null, null);
    const names = Array.from(root.querySelectorAll('.dl-platform h2')).map((h) => h.textContent?.trim());

    expect(names).toEqual(['macOS', 'Windows', 'Linux']);
  });

  it('marks the detected platform without changing its link text', () => {
    const root = render('macos', null);
    const cards = Array.from(root.querySelectorAll('.dl-platform'));

    expect(cards.map((card) => card.classList.contains('is-detected'))).toEqual([true, false, false]);
    expect(cards[0].querySelector('a')?.textContent?.trim()).toBe('Download for macOS');
    expect(cards[0].textContent).toContain('This device');
  });

  it('makes the detected card the primary download', () => {
    const root = render('linux', null);
    const primary = root.querySelectorAll<HTMLAnchorElement>('[data-testid="download-primary"]');

    expect(primary).toHaveLength(1);
    expect(primary[0].textContent?.trim()).toBe('Download for Linux');
    expect(primary[0].href).toBe('https://github.com/Hive-Academy/PtahCode/releases/latest');
    expect(primary[0].getAttribute('rel')).toBe('noopener noreferrer');
    expect(primary[0].classList).toContain('is-solid');
  });

  it('always sends the Windows card to the Microsoft Store, labelled accordingly', () => {
    const root = render(null, release);
    const windowsCard = Array.from(root.querySelectorAll('.dl-platform')).find((card) =>
      card.querySelector('h2')?.textContent?.includes('Windows'),
    );
    const link = windowsCard?.querySelector<HTMLAnchorElement>('a');

    expect(link?.href).toBe('https://apps.microsoft.com/detail/9N80K3HFX0JT');
    expect(link?.textContent?.trim()).toBe('Get it from Microsoft Store');
  });

  it('sends macOS straight to the latest release asset once it has loaded', () => {
    const root = render(null, release);
    const macosCard = Array.from(root.querySelectorAll('.dl-platform')).find((card) =>
      card.querySelector('h2')?.textContent?.includes('macOS'),
    );

    expect(macosCard?.querySelector<HTMLAnchorElement>('a')?.href).toBe('https://example.invalid/PtahCode.dmg');
  });

  it('lists the latest installers, the Store for Windows, and missing builds', () => {
    const details = Array.from(render(null, release).querySelectorAll('.dl-detail')).map((p) => p.textContent?.trim());

    expect(details).toEqual(['macOS Apple Silicon (.dmg)', 'Get it from the Microsoft Store', 'No Linux builds']);
  });

  it('falls back to the latest release page before details load', () => {
    const root = render(null, null);

    expect(root.querySelectorAll('.is-detected')).toHaveLength(0);
    expect(root.querySelector('.dl-detail')?.textContent?.trim()).toBe('Latest GitHub release');
  });
});
