import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  OnboardingFlagService,
  type OnboardingFlag,
} from '../first-run/onboarding-flag.service';
import { SetupProgressStore } from './setup-progress.store';
import { SetupStripComponent } from './setup-strip.component';

describe('SetupStripComponent', () => {
  function render(
    current: 'connect' | 'cli' | 'home',
    initial: OnboardingFlag = {},
  ) {
    const flag = signal(initial);
    TestBed.configureTestingModule({
      imports: [SetupStripComponent],
      providers: [
        { provide: OnboardingFlagService, useValue: { flag } },
        { provide: SetupProgressStore, useValue: { follow: jest.fn() } },
      ],
    });
    const fixture = TestBed.createComponent(SetupStripComponent);
    fixture.componentRef.setInput('current', current);
    fixture.componentRef.setInput('connectionName', 'Claude Code');
    fixture.componentRef.setInput('connectionState', 'Ready');
    fixture.detectChanges();
    return { host: fixture.nativeElement as HTMLElement, fixture };
  }
  it('marks exactly one later open step Next and keeps Home a non-link', () => {
    const { host } = render('connect');
    expect(host.textContent?.match(/Next/g)).toHaveLength(1);
    expect(host.querySelector('[aria-current="step"]')?.textContent).toContain(
      'Claude Code: Ready',
    );
    expect(
      Array.from(host.querySelectorAll('a'), (a) => a.textContent?.trim()),
    ).toEqual([
      expect.stringContaining('Project'),
      expect.stringContaining('CLI tools'),
    ]);
    expect(host.querySelector('a')?.getAttribute('aria-label')).toBe(
      'Project, Next',
    );
  });
  it('shows no Next after Home and retains live words for a skipped connection', () => {
    const { host } = render('home', {
      ready: { steps: { connect: { skippedAt: '2026-01-01T00:00:00Z' } } },
    });
    expect(host.textContent).not.toContain('Next');
    expect(host.querySelector('a')?.getAttribute('aria-label')).toBe(
      'Connect, Skipped, Claude Code: Ready',
    );
  });
  it('keeps the compact labels in the DOM and limits clipping to non-current items at 720px', () => {
    const { host } = render('cli');
    expect(host.querySelectorAll('li:not(.current) .words')).toHaveLength(3);
    const words = Array.from(host.querySelectorAll('.words'));
    expect(words.map((el) => el.classList.contains('compact-label'))).toEqual([
      true,
      true,
      false,
      true,
    ]);
  });

  it('shows Set in Providers with a neutral icon when another connection is saved', () => {
    const { host, fixture } = render('connect');
    fixture.componentRef.setInput('connectionName', 'Anthropic API key');
    fixture.componentRef.setInput('connectionState', 'Set in Providers');
    fixture.detectChanges();
    const current = host.querySelector('[aria-current="step"]')?.closest('li');
    expect(current?.textContent).toContain('Anthropic API key: Set in Providers');
    expect(current?.classList.contains('need')).toBe(false);
    expect(current?.classList.contains('done')).toBe(false);
  });

  it('gives the full word in a title, because the visible word can be cut off', () => {
    const { host } = render('connect');
    expect(
      host.querySelector('[aria-current="step"] [title]')?.getAttribute('title'),
    ).toBe('Claude Code: Ready');
  });
});
