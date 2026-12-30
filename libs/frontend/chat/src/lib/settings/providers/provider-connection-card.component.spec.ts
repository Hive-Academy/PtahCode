import { VSCodeService } from '@ptah-extension/core';
import { OverlayContainer } from '@angular/cdk/overlay';
/**
 * ProviderConnectionCardComponent specs — TASK_2026_555 Batch 24 (compact card, plan :627-636).
 *
 * The state table itself (label, copy, tone, dot, primary action) is pinned in
 * `provider-connection-card.state.spec.ts`. These specs pin what the component renders from it:
 * - the whole card has one native details trigger: click, Enter and Space emit `detailsRequested`, a click
 *   on the inline action never does (RUX-4: every card opens its drawer);
 * - one list row: initials avatar, name over provenance, "Used by N" and the consumer names; status
 *   dot + label, at most one inline action (`btn-sm`, 32 px target), auth-modality badge;
 * - each state's single inline action emits its own output, with an accessible name naming the
 *   provider; Active and Checking carry none;
 * - the state-table copy is the card's accessible name and tooltip;
 * - never Connected without confirmed evidence; a blocked main route says it needs attention;
 * - colour on the dot, avatar and badges only; the kept testids (provider-connection-card,
 *   provider-name, status-copy, auth-modality) are present;
 * - a D16 scope badge forwards its intents; "Used by" is hidden while unknown.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { CONNECTION_DISPLAY_NAMES } from '@ptah-extension/shared';
import { ProviderMarkComponent } from '@ptah-extension/ui';
import { ProviderConnectionCardComponent } from './provider-connection-card.component';
import type { SettingScopeDisplay } from './setting-scope-row.component';
import {
  resolveCodexApiCardState,
  resolveGeminiApiCardState,
  type CodexApiCardInput,
  siblingKeyHint,
  type GeminiApiCardInput,
} from './provider-connection-card.state';

function overlay(): HTMLElement {
  return TestBed.inject(OverlayContainer).getContainerElement();
}

type CardInputs = {
  [K in keyof ProviderConnectionCardComponent]: unknown;
};

function createComponent(
  inputs: Partial<CardInputs> = {},
): ComponentFixture<ProviderConnectionCardComponent> {
  const fixture = TestBed.createComponent(ProviderConnectionCardComponent);
  for (const [key, value] of Object.entries(inputs)) {
    fixture.componentRef.setInput(key, value);
  }
  fixture.detectChanges();
  return fixture;
}

function query(
  fixture: ComponentFixture<ProviderConnectionCardComponent>,
  testId: string,
): HTMLElement | null {
  return (
    (fixture.nativeElement as HTMLElement).querySelector(
      `[data-testid="${testId}"]`,
    ) ?? overlay().querySelector(`[data-testid="${testId}"]`)
  );
}

/** The card's full-surface native details trigger. */
function surface(
  fixture: ComponentFixture<ProviderConnectionCardComponent>,
): HTMLButtonElement {
  const trigger = query(
    fixture,
    'provider-card-details-trigger',
  ) as HTMLButtonElement | null;
  if (!trigger) throw new Error('No card details trigger');
  return trigger;
}

/** All buttons in the noninteractive card frame. */
function buttons(
  fixture: ComponentFixture<ProviderConnectionCardComponent>,
): HTMLButtonElement[] {
  return Array.from(
    fixture.nativeElement.querySelectorAll('button'),
  ) as HTMLButtonElement[];
}

const Z_AI = {
  providerId: 'z-ai',
  providerName: 'Z.AI',
  authModality: 'apiKey',
};

describe('ProviderConnectionCardComponent', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ProviderConnectionCardComponent],
    }).compileComponents();
  });

  it.each(['openai-codex', 'claude-cli'])(
    'replaces unavailable %s sign-in with a desktop reason',
    (providerId) => {
      const availability = jest
        .spyOn(TestBed.inject(VSCodeService), 'isAvailableRemotely')
        .mockReturnValue(false);
      try {
        const fixture = createComponent({
          providerId,
          providerName: 'Fixture',
          authModality: 'oauth',
          status: 'unauthenticated',
        });
        expect(query(fixture, 'btn-sign-in')).toBeNull();
        expect((fixture.nativeElement as HTMLElement).textContent).toContain(
          'Sign in on the desktop app.',
        );
      } finally {
        availability.mockRestore();
      }
    },
  );

  describe('whole-card trigger (RUX-4)', () => {
    it('the card-area trigger is a focusable native button for click, Enter and Space', () => {
      const fixture = createComponent({
        ...Z_AI,
        status: 'connected',
        positiveProbeEvidence: true,
      });
      const emitted = jest.fn();
      fixture.componentInstance.detailsRequested.subscribe(emitted);
      const frame = fixture.nativeElement.querySelector(
        'ptah-surface-card > div',
      ) as HTMLElement;
      expect(frame.getAttribute('role')).toBeNull();
      expect(frame.getAttribute('tabindex')).toBeNull();
      expect(frame.contains(surface(fixture))).toBe(true);
      expect(surface(fixture).tagName).toBe('BUTTON');
      expect(surface(fixture).getAttribute('type')).toBe('button');
      surface(fixture).focus();
      expect(document.activeElement).toBe(surface(fixture));
      surface(fixture).click();
      // jsdom does not synthesize a click from keyboard default actions; the click after each
      // keydown models the browser's native button activation without adding a custom handler.
      surface(fixture).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
      surface(fixture).click();
      surface(fixture).dispatchEvent(
        new KeyboardEvent('keydown', { key: ' ', bubbles: true }),
      );
      surface(fixture).click();
      expect(emitted).toHaveBeenCalledTimes(3);
      expect(surface(fixture).className).toContain(
        'focus-visible:outline-base-content',
      );
    });

    it('the inline action emits its own output, never detailsRequested', () => {
      const fixture = createComponent({ ...Z_AI, status: 'unreachable' });
      const details = jest.fn();
      const retry = jest.fn();
      fixture.componentInstance.detailsRequested.subscribe(details);
      fixture.componentInstance.retryRequested.subscribe(retry);
      const action = query(fixture, 'btn-retry') as HTMLButtonElement;
      expect(action.parentElement).not.toBe(surface(fixture));
      expect(surface(fixture).contains(action)).toBe(false);
      expect(action.className).toContain('pointer-events-auto');
      action.click();
      expect(retry).toHaveBeenCalledTimes(1);
      expect(details).not.toHaveBeenCalled();
    });

    it('its accessible name and tooltip carry the status and the state-table copy', () => {
      const fixture = createComponent({ ...Z_AI, status: 'unreachable' });
      expect(surface(fixture).getAttribute('aria-label')).toBe(
        'Z.AI: Unreachable. Could not reach Z.AI; check the connection and retry. Open connection details.',
      );
      expect(
        query(fixture, 'provider-connection-card')?.getAttribute('title'),
      ).toBe('Could not reach Z.AI; check the connection and retry.');
    });

    it('exposes status and subtitle without duplicating usage that fits', () => {
      const fixture = createComponent({
        ...Z_AI,
        status: 'unreachable',
        sourceLabel: 'Key stored on this machine',
        usedByCount: 2,
        usedByLabels: ['Main agent', 'Memory curator'],
      });
      expect(surface(fixture).getAttribute('title')).toBe(
        'Could not reach Z.AI; check the connection and retry.\nKey stored on this machine',
      );

      const withoutSegments = createComponent({
        providerId: 'x',
        providerName: 'X',
        status: 'unreachable',
      });
      expect(query(withoutSegments, 'card-subtitle')).toBeNull();
      expect(query(withoutSegments, 'used-for')).toBeNull();
      expect(surface(withoutSegments).getAttribute('title')).toBe(
        'Could not reach X; check the connection and retry.',
      );
    });
  });

  it('keeps the provenance separator with a nonempty usage segment', () => {
    const fixture = createComponent({
      ...Z_AI,
      authModality: 'cli',
      sourceLabel: 'CLI subscription',
    });
    const subtitle = query(fixture, 'card-subtitle');
    expect(subtitle).not.toBeNull();
    expect(subtitle?.parentElement?.textContent?.trim()).toBe(
      'CLI subscription',
    );
    expect(query(fixture, 'used-by-segment')).toBeNull();
    fixture.componentRef.setInput('usedByCount', 0);
    fixture.detectChanges();
    expect(query(fixture, 'card-subtitle')?.textContent?.trim()).toBe(
      'CLI subscription',
    );
    expect(
      query(fixture, 'used-by-segment')
        ?.textContent?.replace(/\s+/g, ' ')
        .trim(),
    ).toBe('CLI subscription \u00b7 Used by 0');
  });

  it('omits key-place provenance for a generic API card with a key and no check time', () => {
    const fixture = createComponent({
      ...Z_AI,
      status: 'connected',
      positiveProbeEvidence: true,
      sourceLabel: null,
    });
    expect(query(fixture, 'auth-modality')?.textContent?.trim()).toBe(
      'API key',
    );
    expect(query(fixture, 'card-subtitle')).toBeNull();
  });

  describe('compact layout (≤ 80 px, prototype .conn-card)', () => {
    it('renders the mark, name, provenance and auth-modality badge on a single card', () => {
      const fixture = createComponent({
        ...Z_AI,
        status: 'connected',
        positiveProbeEvidence: true,
        sourceLabel: 'Key stored on this machine',
      });
      expect(query(fixture, 'card-mark')).not.toBeNull();
      const mark: ProviderMarkComponent = fixture.debugElement.query(
        By.directive(ProviderMarkComponent),
      ).componentInstance;
      expect(mark.providerId()).toBe('z-ai');
      expect(query(fixture, 'provider-name')?.textContent?.trim()).toBe('Z.AI');
      expect(query(fixture, 'card-subtitle')?.textContent?.trim()).toBe(
        'Key stored on this machine',
      );
      expect(query(fixture, 'auth-modality')?.textContent?.trim()).toBe(
        'API key',
      );
    });

    it('falls back to the last connected / failed time, then the full modality, for the provenance line', () => {
      expect(
        query(
          createComponent({ ...Z_AI, lastConnectedText: '2 hours ago' }),
          'card-subtitle',
        )?.textContent?.trim(),
      ).toBe('Last connected 2 hours ago');
      expect(
        query(
          createComponent({ ...Z_AI, lastFailedText: '5 minutes ago' }),
          'card-subtitle',
        )?.textContent?.trim(),
      ).toBe('Last check failed 5 minutes ago');
      const cli = createComponent({
        providerId: 'claude-cli',
        providerName: CONNECTION_DISPLAY_NAMES['claude-cli'],
        authModality: 'cli',
      });
      expect(query(cli, 'card-subtitle')?.textContent?.trim()).toBe(
        'CLI sign-in',
      );
      expect(query(cli, 'auth-modality')?.textContent?.trim()).toBe('CLI');
      expect(
        query(
          createComponent({ providerId: 'x', providerName: 'X' }),
          'card-subtitle',
        ),
      ).toBeNull();
    });

    it.each([
      ['sakana', 'Sakana AI', false, 'SA'],
      ['requesty', 'Requesty', false, 'RE'],
      ['custom-gateway', 'Custom Gateway', true, 'CG'],
      ['openai', 'Custom OpenAI', true, 'CO'],
    ])(
      'shows initials when %s has no applicable mark',
      (providerId, providerName, isCustom, initials) => {
        const fixture = createComponent({ providerId, providerName, isCustom });
        expect(query(fixture, 'card-mark')).toBeNull();
        expect(query(fixture, 'card-avatar')?.textContent?.trim()).toBe(
          initials,
        );
        expect(query(fixture, 'card-avatar')?.className).toContain(
          'text-base-content',
        );
      },
    );

    it('uses the Kimi CLI mark on a single card', () => {
      const fixture = createComponent({
        providerId: 'kimi-cli',
        authModality: 'cli',
      });
      const mark: ProviderMarkComponent = fixture.debugElement.query(
        By.directive(ProviderMarkComponent),
      ).componentInstance;
      expect(mark.providerId()).toBe('kimi-cli');
      expect(query(fixture, 'auth-modality')?.textContent?.trim()).toBe('CLI');
    });

    it.each(['copilot-cli', 'openrouter', 'z-ai', 'ollama', 'lm-studio'])(
      'renders the registry mark for the eligible single connection %s',
      (providerId) => {
        const fixture = createComponent({ providerId });
        const mark = fixture.debugElement
          .query(By.directive(ProviderMarkComponent))
          .injector.get(ProviderMarkComponent);
        expect(mark.providerId()).toBe(providerId);
        expect(query(fixture, 'card-avatar')).toBeNull();
      },
    );

    it.each([
      ['api-key', null, null],
      ['custom', 'Custom', 'custom'],
      ['api-key', ' API key ', 'API key'],
    ])(
      'suppresses only a modality fallback identical to the badge (%s, %s)',
      (authModality, authModalityText, fallback) => {
        const fixture = createComponent({
          ...Z_AI,
          authModality,
          authModalityText,
        });
        expect(
          query(fixture, 'card-subtitle')?.textContent?.trim() ?? null,
        ).toBe(fallback);
      },
    );

    it('a preformatted modality (the page passes "Custom" for a custom gateway) replaces the badge text', () => {
      expect(
        query(
          createComponent({ ...Z_AI, authModalityText: 'Custom' }),
          'auth-modality',
        )?.textContent?.trim(),
      ).toBe('Custom');
    });

    it('never truncates the name or the modality', () => {
      const fixture = createComponent({
        ...Z_AI,
        providerName: 'A very long provider name that wraps',
        status: 'connected',
      });
      for (const id of ['provider-name', 'auth-modality']) {
        expect(query(fixture, id)?.className).not.toMatch(
          /truncate|line-clamp|text-ellipsis/,
        );
      }
    });

    it('row 2 holds the status dot and label, the inline action and "Used by N"', () => {
      const fixture = createComponent({
        ...Z_AI,
        status: 'connected',
        positiveProbeEvidence: true,
        usedByCount: 2,
      });
      expect(query(fixture, 'status-copy')?.textContent?.trim()).toBe(
        'Connected',
      );
      expect(
        query(fixture, 'status-badge')?.querySelector('.bg-success'),
      ).not.toBeNull();
      expect(query(fixture, 'status-badge')?.className).toContain(
        'text-base-content',
      );
      expect(query(fixture, 'used-by-count')?.textContent?.trim()).toBe(
        'Used by 2',
      );
    });

    it('keeps many consumers in a two-line clamp without style overrides', () => {
      const fixture = createComponent({
        ...Z_AI,
        sourceLabel: 'Key saved',
        usedByCount: 40,
        usedByLabels: Array.from({ length: 40 }, (_, i) => `Consumer ${i}`),
      });
      const segment = query(fixture, 'used-by-segment') as HTMLElement;
      expect(segment.classList.contains('line-clamp-2')).toBe(true);
      expect(
        segment.querySelector('[data-testid="card-subtitle"]'),
      ).not.toBeNull();
      const source = readFileSync(
        join(__dirname, 'provider-connection-card.component.ts'),
        'utf8',
      );
      const styles = source.split('styles: `')[1].split('`,')[0];
      for (const rule of styles.matchAll(/([^{}]+)\{([^{}]+)\}/g)) {
        if (
          /display:\s*inline|overflow:\s*visible|-webkit-line-clamp:\s*unset/.test(
            rule[2],
          )
        ) {
          expect(segment.matches(rule[1].trim())).toBe(false);
        }
      }
    });

    it('names the consumers next to "Used by N" when labels are given, and omits them when empty', () => {
      const fixture = createComponent({
        ...Z_AI,
        usedByCount: 2,
        usedByLabels: ['Main agent', 'Memory curator'],
      });
      const usedFor = query(fixture, 'used-for');
      expect(usedFor?.textContent?.trim()).toBe(': Main agent, Memory curator');
      expect(usedFor?.getAttribute('title')).toBeNull();
      // The usage count and names share the two-line clamp.
      expect(query(fixture, 'used-by-segment')?.className).toContain(
        'line-clamp-2',
      );
      expect(query(fixture, 'used-by-segment')?.className).not.toContain(
        'truncate',
      );
      expect(query(fixture, 'used-by-segment')?.contains(usedFor ?? null)).toBe(
        true,
      );
      expect(query(fixture, 'used-by-count')?.textContent?.trim()).toBe(
        'Used by 2',
      );
      expect(
        query(createComponent({ ...Z_AI, usedByCount: 0 }), 'used-for'),
      ).toBeNull();
      expect(
        query(
          createComponent({
            ...Z_AI,
            usedByCount: null,
            usedByLabels: ['Main agent'],
          }),
          'used-for',
        ),
      ).toBeNull();
    });

    it('adds the full usage title only while the measured content overflows', () => {
      const fixture = createComponent({
        ...Z_AI,
        usedByCount: 2,
        usedByLabels: ['Main agent', 'Memory curator'],
      });
      const segment = query(fixture, 'used-by-segment') as HTMLElement;
      let height = 60;
      Object.defineProperties(segment, {
        scrollHeight: { get: () => height },
        clientHeight: { get: () => 32 },
      });
      // Input changes also remeasure usage when labels are reassigned.
      fixture.componentRef.setInput('usedByLabels', [
        'Main agent',
        'Memory curator',
        'Enhancement',
      ]);
      fixture.detectChanges();
      fixture.detectChanges();
      expect(query(fixture, 'used-for')?.getAttribute('title')).toBe(
        'Main agent, Memory curator, Enhancement',
      );
      expect(surface(fixture).getAttribute('title')).toContain(
        'Used by 2: Main agent, Memory curator, Enhancement',
      );
      height = 32;
      fixture.componentRef.setInput('usedByLabels', ['Main agent']);
      fixture.detectChanges();
      fixture.detectChanges();
      expect(query(fixture, 'used-for')?.getAttribute('title')).toBeNull();
      expect(surface(fixture).getAttribute('title')).not.toContain('Used by');
    });

    it('exposes full usage when the shared provenance clamp overflows', () => {
      const fixture = createComponent({
        ...Z_AI,
        usedByCount: 2,
        usedByLabels: ['Main agent'],
      });
      const provenance = query(fixture, 'used-by-segment')?.parentElement;
      Object.defineProperties(provenance, {
        scrollHeight: { get: () => 60 },
        clientHeight: { get: () => 32 },
      });
      fixture.componentRef.setInput('usedByLabels', [
        'Main agent',
        'Memory curator',
      ]);
      fixture.detectChanges();
      fixture.detectChanges();
      expect(query(fixture, 'used-for')?.getAttribute('title')).toBe(
        'Main agent, Memory curator',
      );
    });

    it('keeps text at the 12 px floor; the card frame is the surface card own frame (no second glass frame on the host)', () => {
      const fixture = createComponent({
        ...Z_AI,
        status: 'needs-key',
        sourceLabel: 'Key stored on this machine',
        usedByCount: 1,
      });
      expect(fixture.nativeElement.innerHTML).not.toMatch(
        /text-\[(9|10|11)px\]/,
      );
      expect(
        fixture.nativeElement
          .querySelector('ptah-surface-card')
          ?.hasAttribute('data-glass-surface'),
      ).toBe(false);
    });

    it('gives a long provider name room without wrapping the status controls', () => {
      const fixture = createComponent({
        ...Z_AI,
        providerName: CONNECTION_DISPLAY_NAMES['claude-cli'],
      });
      const name = query(fixture, 'provider-name');
      const status = query(fixture, 'status-badge');
      expect(name?.textContent?.trim()).toBe(
        CONNECTION_DISPLAY_NAMES['claude-cli'],
      );
      expect(name?.parentElement?.className).toContain('min-w-[7rem]');
      expect(name?.parentElement?.className).toContain('flex-1');
      expect(name?.parentElement?.className).toContain('basis-0');
      expect(status?.parentElement?.className).toContain('flex-nowrap');
      expect(fixture.nativeElement.className).toContain('self-start');
    });

    it('keeps a configured local provider status, action and modality on one line', () => {
      const fixture = createComponent({
        providerId: 'ollama',
        providerName: 'Ollama',
        authModality: 'local-native',
        status: 'not-checked',
        usedByCount: 0,
      });
      const name = query(fixture, 'provider-name');
      const status = query(fixture, 'status-badge');
      expect(name?.textContent?.trim()).toBe('Ollama');
      expect(name?.parentElement?.className).toContain('min-w-[7rem]');
      expect(name?.parentElement?.className).toContain('flex-1');
      expect(name?.parentElement?.className).toContain('basis-0');
      expect(status?.parentElement?.className).toContain('flex-nowrap');
      expect(status?.className).toContain('min-w-0');
      expect(query(fixture, 'status-copy')?.className).toContain('truncate');
      expect(query(fixture, 'btn-check-connection')?.className).toContain(
        'shrink-0',
      );
      expect(query(fixture, 'auth-modality')?.textContent?.trim()).toBe(
        'Local',
      );
      expect(fixture.nativeElement.className).toContain('self-start');
    });

    it('"Used by" is hidden while the count is unknown, and shows 0 when known and unused', () => {
      expect(
        query(createComponent({ ...Z_AI, usedByCount: null }), 'used-by-count'),
      ).toBeNull();
      expect(
        query(
          createComponent({ ...Z_AI, usedByCount: 0 }),
          'used-by-count',
        )?.textContent?.trim(),
      ).toBe('Used by 0');
    });
  });

  describe('one inline action per state (every other action lives in the drawer)', () => {
    it.each([
      ['needs-key', {}, 'btn-add-key', 'addKeyRequested', 'Add key for Z.AI'],
      [
        'unauthenticated',
        {},
        'btn-replace-key',
        'replaceKeyRequested',
        'Replace key for Z.AI',
      ],
      [
        'unauthenticated',
        { authModality: 'oauth' },
        'btn-sign-in',
        'signInRequested',
        'Sign in to Z.AI',
      ],
      [
        'unauthenticated',
        {
          providerId: 'copilot-cli',
          providerName: 'GitHub Copilot',
          authModality: 'cli',
        },
        'btn-check-again',
        'checkAgainRequested',
        'Check again for GitHub Copilot CLI',
      ],
      [
        'unreachable',
        {},
        'btn-retry',
        'retryRequested',
        'Retry connection to Z.AI',
      ],
      [
        'not-installed',
        { cliName: 'Claude CLI' },
        'btn-check-again',
        'checkAgainRequested',
        'Check again for Claude CLI',
      ],
      ['not-configured', {}, 'btn-setup', 'setupRequested', 'Set up Z.AI'],
      [
        'connected',
        { positiveProbeEvidence: false },
        'btn-check-connection',
        'checkConnectionRequested',
        'Check connection for Z.AI',
      ],
      [
        'skipped',
        {},
        'btn-retry',
        'retryRequested',
        'Retry connection to Z.AI',
      ],
    ] as const)(
      '%s %j → %s',
      (status, extra, testId, outputName, ariaLabel) => {
        const fixture = createComponent({ ...Z_AI, status, ...extra });
        const card = fixture.componentInstance as unknown as Record<
          string,
          { subscribe(fn: () => void): unknown }
        >;
        const emitted = jest.fn();
        card[outputName].subscribe(emitted);
        expect(buttons(fixture)).toHaveLength(2);
        const action = query(fixture, testId) as HTMLButtonElement;
        expect(action.getAttribute('aria-label')).toBe(ariaLabel);
        expect(action.className).toContain('btn-sm');
        expect(action.className).not.toContain('btn-xs');
        expect(action.className).toContain('btn-ghost');
        expect(action.hasAttribute('data-ptah-button')).toBe(true);
        action.click();
        expect(emitted).toHaveBeenCalledTimes(1);
      },
    );

    it.each(['active', 'checking'] as const)(
      '%s carries no inline action',
      (status) => {
        expect(buttons(createComponent({ ...Z_AI, status }))).toHaveLength(1);
      },
    );

    // Gate V 28 (prototype cards): no "Use for main agent" on the face; the Main Agent popover changes the main
    // agent, and its provider select offers the same usable connections (parity #3).
    it('a connected card, or a not-checkable one, carries no inline action and no "Use for main agent"', () => {
      for (const extra of [
        { status: 'connected', positiveProbeEvidence: true },
        { status: 'unknown' },
      ] as const) {
        const fixture = createComponent({ ...Z_AI, ...extra });
        expect(buttons(fixture)).toHaveLength(1);
        expect(fixture.nativeElement.textContent).not.toContain(
          'Use for main agent',
        );
      }
    });

    it('no longer renders Manage, Change main provider, Edit connection or Installation instructions', () => {
      for (const status of [
        'active',
        'connected',
        'unreachable',
        'not-installed',
        'not-checked',
      ] as const) {
        const fixture = createComponent({
          ...Z_AI,
          status,
          positiveProbeEvidence: true,
        });
        for (const id of [
          'btn-manage',
          'btn-change-main',
          'btn-edit-connection',
          'btn-install-instructions',
        ]) {
          expect(query(fixture, id)).toBeNull();
        }
      }
    });
  });

  describe('never Connected without confirmed evidence', () => {
    it.each([
      ['unknown', null, 'Not checked'],
      ['skipped', null, 'Check unavailable'],
      ['missing', null, 'Not configured'],
      ['connected', false, 'Not checked'],
      ['active', false, 'Not checked'],
      ['reachable', null, 'Not checked'],
      ['reachable', true, 'Connected'],
    ] as const)(
      '%s (evidence %s) reads %s',
      (status, positiveProbeEvidence, label) => {
        const fixture = createComponent({
          ...Z_AI,
          status,
          positiveProbeEvidence,
        });
        expect(query(fixture, 'status-copy')?.textContent?.trim()).toBe(label);
      },
    );
  });

  describe('main agent', () => {
    it('the active card has the primary spine (prototype; Gate V 28) and "Active for main agent"', () => {
      const fixture = createComponent({
        ...Z_AI,
        status: 'connected',
        positiveProbeEvidence: true,
        isActive: true,
      });
      expect(query(fixture, 'status-copy')?.textContent?.trim()).toBe(
        'Active for main agent',
      );
      expect(query(fixture, 'surface-card-spine')).not.toBeNull();
      expect(
        fixture.nativeElement
          .querySelector('[data-tone]')
          ?.getAttribute('data-tone'),
      ).toBe('primary');
    });

    it('a blocked main route says it needs attention, with a warning tone, never the healthy label', () => {
      const fixture = createComponent({
        ...Z_AI,
        status: 'unreachable',
        isActive: true,
      });
      expect(query(fixture, 'blocked-main-badge')?.textContent?.trim()).toBe(
        'Main agent · Needs attention',
      );
      expect(query(fixture, 'status-copy')?.textContent?.trim()).toBe(
        'Unreachable',
      );
      expect(
        fixture.nativeElement
          .querySelector('[data-tone]')
          ?.getAttribute('data-tone'),
      ).toBe('warning');
      expect(surface(fixture).getAttribute('aria-label')).toContain(
        'main agent needs attention',
      );
    });

    it('isBlocked alone marks the card', () => {
      const fixture = createComponent({
        ...Z_AI,
        status: 'connected',
        positiveProbeEvidence: true,
        isBlocked: true,
      });
      expect(query(fixture, 'blocked-main-badge')).not.toBeNull();
    });
  });

  describe('narrow and blocked layout (plan :147, design §4.2)', () => {
    it('gives a blocked partner the full-width line in place of the inline status', () => {
      const fixture = createComponent({
        ...Z_AI,
        status: 'unreachable',
        isActive: true,
      });
      const status = query(fixture, 'status-copy') as HTMLElement;
      const line = status.closest('.connection-blocked') as HTMLElement;
      const separator = status.previousElementSibling;
      expect(separator?.textContent).toBe('·');
      expect(separator?.getAttribute('aria-hidden')).toBe('true');
      expect(status.parentElement?.parentElement).toBe(line);
      expect(status.textContent?.trim()).toBe('Unreachable');
      expect(
        status.parentElement?.textContent?.replace(/\s+/g, ' ').trim(),
      ).toBe('Main agent · Needs attention · Unreachable');
      expect(status.closest('.connection-cluster')).toBeNull();
      expect(
        fixture.nativeElement.querySelectorAll('[data-testid="status-badge"]'),
      ).toHaveLength(1);
    });

    it('keeps the unreadable-key text and Retry on a blocked partner', () => {
      const fixture = createComponent({
        ...Z_AI,
        isActive: true,
        keyUnreadable: true,
      });
      const status = query(fixture, 'card-key-unreadable');
      expect(status?.closest('.connection-blocked')).not.toBeNull();
      expect(status?.textContent?.trim()).toBe('Could not read the saved key.');
      expect(status?.previousElementSibling?.textContent).toBe('·');
      expect(status?.previousElementSibling?.getAttribute('aria-hidden')).toBe(
        'true',
      );
      expect(query(fixture, 'card-key-unreadable-retry')).not.toBeNull();
    });

    it('moves the action cluster below the provenance line under 26rem (container query)', () => {
      const source = readFileSync(
        join(__dirname, 'provider-connection-card.component.ts'),
        'utf8',
      );
      const styles = source.split('styles: `')[1].split('`,')[0];
      expect(styles).toContain('container-type: inline-size');
      const narrow = styles.split('@container (max-width: 25.999rem)')[1];
      expect(narrow).toMatch(
        /\.connection-face > \.connection-cluster \{[^}]*grid-row: 3;/,
      );
    });
  });

  describe('scope badge (D16)', () => {
    it('shows an overridden scope as a badge and forwards its popover actions', () => {
      const fixture = createComponent({
        ...Z_AI,
        scope: 'workspace' as SettingScopeDisplay,
        hasOverride: true,
        supportedTargets: ['global', 'workspace'],
      });
      const clear = jest.fn();
      fixture.componentInstance.scopeClearRequested.subscribe(clear);
      const badge = query(fixture, 'scope-badge') as HTMLButtonElement;
      expect(badge.getAttribute('data-field')).toBe('Z.AI');
      expect(surface(fixture).contains(badge)).toBe(false);
      const details = jest.fn();
      fixture.componentInstance.detailsRequested.subscribe(details);
      badge.click();
      expect(details).not.toHaveBeenCalled();
      fixture.detectChanges();
      (query(fixture, 'scope-clear-override') as HTMLButtonElement).click();
      expect(clear).toHaveBeenCalledTimes(1);
      expect(details).not.toHaveBeenCalled();
    });

    it('an inherited scope renders nothing', () => {
      const fixture = createComponent({
        ...Z_AI,
        scope: 'global' as SettingScopeDisplay,
        supportedTargets: ['global', 'workspace'],
      });
      expect(query(fixture, 'scope-badge')).toBeNull();
    });
  });

  describe('unreadable stored key (final review M-6)', () => {
    it('shows "Could not read the saved key." with Retry, even when the route says needs-key', () => {
      const fixture = createComponent({
        ...Z_AI,
        status: 'needs-key',
        keyUnreadable: true,
      });
      const text = query(fixture, 'card-key-unreadable');
      expect(text?.textContent?.trim()).toBe('Could not read the saved key.');
      expect(text?.className ?? '').not.toMatch(
        /text-(warning|error|success|info)/,
      );
      const retry = query(
        fixture,
        'card-key-unreadable-retry',
      ) as HTMLButtonElement;
      expect(retry.textContent?.trim()).toBe('Retry');
      expect(retry.className).toContain('btn-ghost');
      expect(retry.hasAttribute('data-ptah-button')).toBe(true);
      expect(retry.getAttribute('aria-label')).toBe(
        'Retry reading the saved key for Z.AI',
      );
      expect(query(fixture, 'btn-add-key')).toBeNull();
      expect(query(fixture, 'status-copy')).toBeNull();
      const all = (fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(all).not.toContain('Not set');
      expect(all).not.toMatch(/Add (?:API )?key/);
      expect(all).not.toContain('Needs key');
      expect(surface(fixture).getAttribute('aria-label')).toContain(
        'Could not read the saved key.',
      );
      expect(surface(fixture).getAttribute('aria-label')).not.toMatch(
        /Add (?:an API |a )?key/,
      );
      // Colour sits on the icon only.
      expect(
        fixture.nativeElement.querySelector('lucide-angular.text-warning'),
      ).not.toBeNull();
    });

    it('Retry emits keyRetryRequested only, never detailsRequested or addKeyRequested', () => {
      const fixture = createComponent({
        ...Z_AI,
        status: 'needs-key',
        keyUnreadable: true,
      });
      const retry = jest.fn(),
        details = jest.fn(),
        addKey = jest.fn();
      fixture.componentInstance.keyRetryRequested.subscribe(retry);
      fixture.componentInstance.detailsRequested.subscribe(details);
      fixture.componentInstance.addKeyRequested.subscribe(addKey);
      (
        query(fixture, 'card-key-unreadable-retry') as HTMLButtonElement
      ).click();
      expect(retry).toHaveBeenCalledTimes(1);
      expect(details).not.toHaveBeenCalled();
      expect(addKey).not.toHaveBeenCalled();
    });

    it('a readable connection renders no unreadable state', () => {
      const fixture = createComponent({ ...Z_AI, status: 'needs-key' });
      expect(query(fixture, 'card-key-unreadable')).toBeNull();
      expect(query(fixture, 'btn-add-key')).not.toBeNull();
      expect(surface(fixture).title).toBe('Add a key to connect Z.AI.');
    });
  });

  describe('connected-accounts badge (D41)', () => {
    const CLAUDE = {
      providerId: 'claude-cli',
      providerName: CONNECTION_DISPLAY_NAMES['claude-cli'],
      authModality: 'cli',
    };

    it.each([null, 0])('is hidden for %p', (connectedAccounts) => {
      const fixture = createComponent({
        ...CLAUDE,
        status: 'connected',
        positiveProbeEvidence: true,
        connectedAccounts,
      });
      expect(query(fixture, 'connected-accounts-badge')).toBeNull();
    });

    it('shows "N connected" only, as display text (no control, no account detail)', () => {
      const fixture = createComponent({
        ...CLAUDE,
        status: 'connected',
        positiveProbeEvidence: true,
        connectedAccounts: 2,
      });
      const badge = query(fixture, 'connected-accounts-badge');
      expect(badge?.textContent?.trim()).toBe('2 connected');
      expect(badge?.tagName).toBe('SPAN');
      expect(badge?.querySelector('a, button')).toBeNull();
      expect(badge?.hasAttribute('data-ptah-badge')).toBe(true);
      expect(badge?.getAttribute('data-tone')).toBe('neutral');
    });

    it('follows the input and hides again when it returns to null', () => {
      const fixture = createComponent({ ...CLAUDE, connectedAccounts: 3 });
      expect(
        query(fixture, 'connected-accounts-badge')?.textContent?.trim(),
      ).toBe('3 connected');
      fixture.componentRef.setInput('connectedAccounts', null);
      fixture.detectChanges();
      expect(query(fixture, 'connected-accounts-badge')).toBeNull();
    });

    it('with a badge shown, activating the card still opens the drawer once', () => {
      const fixture = createComponent({ ...CLAUDE, connectedAccounts: 1 });
      const details = jest.fn();
      fixture.componentInstance.detailsRequested.subscribe(details);
      surface(fixture).click();
      expect(details).toHaveBeenCalledTimes(1);
    });
  });

  describe('Codex API card', () => {
    const name = CONNECTION_DISPLAY_NAMES['codex-api'];
    const home = {
      homeAccount: 'chatgpt',
      installed: true,
      revision: 3,
      busy: false,
      ptahActivated: false,
      activeAccountConfirmed: false,
    } as const;
    const api = { ...home, homeAccount: 'apiKey' } as const;
    function render(over: Partial<CodexApiCardInput>) {
      const nativeState = resolveCodexApiCardState({
        hostSupported: true,
        keyStatus: 'saved',
        keyHint: null,
        codexHome: home,
        isDriver: false,
        usedByCount: 1,
        now: 0,
        ...over,
      });
      return createComponent({
        providerId: 'codex-api',
        providerName: name,
        nativeState,
      });
    }

    const unchecked = 'Connection has not been verified';
    it.each<[string, Partial<CodexApiCardInput>, string]>([
      ['Not checked', {}, unchecked],
      ['Not checked', { codexHome: api }, unchecked],
      ['Not checked', { codexHome: { ...home, busy: true } }, unchecked],
      [
        'Not checked',
        { command: { activation: 'failed', codexHome: home } },
        unchecked,
      ],
      [
        'Needs key',
        {
          keyStatus: 'missing',
          codexHome: { ...home, homeAccount: 'signedOut' },
        },
        '',
      ],
      ['Not checked', { codexHome: undefined }, unchecked],
      ['Needs key', { keyStatus: 'missing', codexHome: api }, ''],
      [
        'Needs key',
        {
          keyStatus: 'missing',
          codexHome: { ...api, activeAccountConfirmed: true },
        },
        '',
      ],
      ['Not available on this host', { hostSupported: false }, ''],
    ])(
      'renders accessible %s independently of home inputs %j',
      (status, over, copy) => {
        const fixture = render(over);
        expect(query(fixture, 'status-copy')?.textContent?.trim()).toBe(status);
        expect(surface(fixture).getAttribute('aria-label')).toBe(
          `${name}: ${status}. ${copy ? copy + '. ' : ''}Open connection details.`,
        );
      },
    );

    it.each([
      [
        'check-connection',
        'Check connection',
        'checkConnectionRequested',
        'addKeyRequested',
      ],
      ['add-key', 'Add key', 'addKeyRequested', 'checkConnectionRequested'],
    ] as const)('emits only the %s intent', (id, label, output, other) => {
      const fixture = render(
        id === 'check-connection'
          ? {}
          : { keyStatus: 'missing', codexHome: api },
      );
      const requested = jest.fn();
      const unrelated = jest.fn();
      fixture.componentInstance[output].subscribe(requested);
      fixture.componentInstance[other].subscribe(unrelated);
      fixture.componentInstance.detailsRequested.subscribe(unrelated);
      fixture.componentInstance.activateKeyRequested.subscribe(unrelated);
      fixture.componentInstance.saveKeyRequested.subscribe(unrelated);
      const button = query(fixture, `btn-${id}`) as HTMLButtonElement;
      expect(button.textContent?.trim()).toBe(label);
      expect(button.getAttribute('aria-label')).toBe(`${label} for ${name}`);
      button.click();
      expect(requested).toHaveBeenCalledTimes(1);
      expect(unrelated).not.toHaveBeenCalled();
    });
  });

  describe('native connection state (design §6.1)', () => {
    const SENTINEL = 'sentinel-gemini-key-do-not-render';
    const GEMINI = {
      providerId: 'gemini-api',
      providerName: CONNECTION_DISPLAY_NAMES['gemini-api'],
      authModality: 'apiKey',
    };

    function native(input: Partial<GeminiApiCardInput> = {}) {
      return resolveGeminiApiCardState({
        hostSupported: true,
        keyStatus: 'saved',
        keyHint: '···· 8f21',
        runtimeInstalled: true,
        lastCheck: null,
        checking: false,
        isDriver: false,
        usedByCount: 2,
        now: Date.now(),
        ...input,
      });
    }

    it('binds status, credential, Used by and the one action from the resolved state', () => {
      const fixture = createComponent({
        ...GEMINI,
        status: 'connected',
        positiveProbeEvidence: true,
        sourceLabel: 'Key stored on this machine',
        nativeState: native(),
      });
      expect(query(fixture, 'status-copy')?.textContent?.trim()).toBe(
        'Not checked',
      );
      expect(query(fixture, 'card-subtitle')?.textContent?.trim()).toBe(
        'Key ···· 8f21 · pay-as-you-go',
      );
      expect(query(fixture, 'used-by-count')?.textContent?.trim()).toBe(
        'Used by 2',
      );
      expect(surface(fixture).getAttribute('aria-label')).toBe(
        `${CONNECTION_DISPLAY_NAMES['gemini-api']}: Not checked. Connection has not been verified. Open connection details.`,
      );
      const check = jest.fn();
      fixture.componentInstance.checkConnectionRequested.subscribe(check);
      (query(fixture, 'btn-check-connection') as HTMLButtonElement).click();
      expect(check).toHaveBeenCalledTimes(1);
    });

    it('hides "Used by" while the count loads', () => {
      const fixture = createComponent({
        ...GEMINI,
        usedByCount: 4,
        nativeState: native({ usedByCount: null }),
      });
      expect(query(fixture, 'used-by-segment')).toBeNull();
    });

    it('honors the missing-key omission even when generic provenance is available', () => {
      const fixture = createComponent({
        ...GEMINI,
        nativeState: native({ keyStatus: 'missing' }),
        sourceLabel: 'Pay-as-you-go',
        lastConnectedText: '2 hours ago',
        lastFailedText: '5 minutes ago',
      });

      expect(query(fixture, 'card-subtitle')).toBeNull();
      expect((fixture.nativeElement as HTMLElement).textContent).not.toMatch(
        /pay-as-you-go/i,
      );
      expect(surface(fixture).title).not.toMatch(/pay-as-you-go/i);
      const title = `Add a key to connect ${GEMINI.providerName}.`;
      expect(surface(fixture).title).toBe(title);
      expect(query(fixture, 'provider-connection-card')?.title).toBe(title);
      expect(surface(fixture).getAttribute('aria-label')).toBe(
        `${GEMINI.providerName}: Needs key. Open connection details.`,
      );
      const addKey = query(fixture, 'btn-add-key');
      expect(addKey?.textContent?.trim()).toBe('Add key');
      expect(addKey?.getAttribute('aria-label')).toBe(
        `Add key for ${GEMINI.providerName}`,
      );
    });

    it('puts a blocked main route on its own line, outside the action cluster', () => {
      const fixture = createComponent({
        ...GEMINI,
        nativeState: native({ keyStatus: 'missing', isDriver: true }),
      });
      const status = query(fixture, 'status-copy') as HTMLElement;
      expect(status.textContent?.trim()).toBe(
        'Main agent · Needs attention · Needs key',
      );
      expect(surface(fixture).getAttribute('aria-label')).toBe(
        `${GEMINI.providerName}: Main agent · Needs attention · Needs key. Open connection details.`,
      );
      expect(status.closest('.connection-blocked')).not.toBeNull();
      expect(status.closest('.connection-cluster')).toBeNull();
      expect(query(fixture, 'btn-add-key')).not.toBeNull();
      expect(
        fixture.nativeElement
          .querySelector('[data-tone]')
          ?.getAttribute('data-tone'),
      ).toBe('warning');
    });

    it('an unreadable key keeps Retry as a key re-read', () => {
      const fixture = createComponent({
        ...GEMINI,
        nativeState: native({ keyStatus: 'unreadable' }),
      });
      const retry = jest.fn();
      fixture.componentInstance.keyRetryRequested.subscribe(retry);
      expect(query(fixture, 'btn-add-key')).toBeNull();
      (
        query(fixture, 'card-key-unreadable-retry') as HTMLButtonElement
      ).click();
      expect(retry).toHaveBeenCalledTimes(1);
      expect(surface(fixture).getAttribute('aria-label')).toBe(
        `${CONNECTION_DISPLAY_NAMES['gemini-api']}: Could not read the saved key. Open connection details.`,
      );
    });

    it('never renders a raw key', () => {
      const fixture = createComponent({
        ...GEMINI,
        nativeState: native({
          lastCheck: {
            status: 'failed',
            checkedAt: new Date().toISOString(),
            reason: SENTINEL,
          } as unknown as GeminiApiCardInput['lastCheck'],
        }),
      });
      expect((fixture.nativeElement as HTMLElement).outerHTML).not.toContain(
        SENTINEL,
      );
    });
  });

  describe('vendor sub-cards', () => {
    it.each([
      ['anthropic', 'API', 'api-key'],
      ['gemini-api', 'API', 'api-key'],
      ['codex-api', 'API', 'api-key'],
      ['claude-cli', 'Subscription', 'cli'],
      ['antigravity-cli', 'Subscription', 'cli'],
      ['openai-codex', 'Subscription', 'oauth'],
    ] as const)(
      'shows the short label and inset surface for %s',
      (providerId, subCardLabel, authModality) => {
        const providerName = CONNECTION_DISPLAY_NAMES[providerId];
        const fixture = createComponent({
          providerId,
          providerName,
          subCardLabel,
          authModality,
        });
        expect(query(fixture, 'provider-name')?.textContent?.trim()).toBe(
          subCardLabel,
        );
        expect(surface(fixture).getAttribute('aria-label')?.split(':')[0]).toBe(
          providerName,
        );
        expect(
          query(fixture, 'provider-connection-card')?.querySelector(
            '[data-variant="inset"][data-border="faint"]',
          ),
        ).not.toBeNull();
        for (const id of [
          'auth-modality',
          'card-mark',
          'card-avatar',
          'card-subtitle',
        ]) {
          expect(query(fixture, id)).toBeNull();
        }
        const countedText = [
          'provider-name',
          'status-copy',
          'card-subtitle',
          'card-sign-in-method',
          'auth-modality',
          'connected-accounts-badge',
        ].map((id) => query(fixture, id)?.textContent?.trim());
        const actions = Array.from(
          surface(fixture).querySelectorAll<HTMLButtonElement>(
            'button[data-testid^="btn-"], button[data-testid="card-key-unreadable-retry"]',
          ),
        );
        countedText.push(
          ...actions.map((action) => action.textContent?.trim()),
        );
        const face = countedText.filter(Boolean).join(' ');
        expect(face.match(/\bAPI key\b/gi)?.length ?? 0).toBeLessThanOrEqual(1);
        expect(
          face.match(new RegExp(`\\b${subCardLabel}\\b`, 'gi')),
        ).toHaveLength(1);
        if (subCardLabel === 'API') {
          expect(query(fixture, 'card-sign-in-method')).toBeNull();
        }
      },
    );

    it.each([
      ['claude-cli', 'CLI sign-in'],
      ['antigravity-cli', 'CLI sign-in'],
      ['openai-codex', 'ChatGPT sign-in'],
    ])(
      'keeps the %s sign-in method separate across provenance states',
      (providerId, method) => {
        const fixture = createComponent({
          providerId,
          subCardLabel: 'Subscription',
          authModality: 'cli',
          sourceLabel: method,
          status: 'unknown',
        });
        const expectProvenance = (expected: string, counted = false) => {
          const methodElement = query(fixture, 'card-sign-in-method');
          const line = methodElement?.parentElement;
          expect(methodElement?.textContent?.trim()).toBe(method);
          expect(line?.firstElementChild).toBe(methodElement);
          expect(line?.textContent?.replace(/\s+/g, ' ').trim()).toBe(expected);
          if (counted) expect(line).toBe(query(fixture, 'used-by-segment'));
          else expect(query(fixture, 'used-by-count')).toBeNull();
        };
        const cardTitle = query(
          fixture,
          'provider-connection-card',
        )?.getAttribute('title');
        expectProvenance(method);
        expect(surface(fixture).title.split('\n')).toEqual([cardTitle, method]);
        fixture.componentRef.setInput('lastConnectedText', '2 hours ago');
        fixture.detectChanges();
        expectProvenance(`${method} · Last connected 2 hours ago`);
        expect(surface(fixture).title.split('\n')).toEqual([
          cardTitle,
          `${method} · Last connected 2 hours ago`,
        ]);
        fixture.componentRef.setInput('lastConnectedText', null);
        fixture.componentRef.setInput('lastFailedText', '5 minutes ago');
        fixture.detectChanges();
        expectProvenance(`${method} · Last check failed 5 minutes ago`);
        fixture.componentRef.setInput('lastFailedText', null);
        fixture.componentRef.setInput('usedByCount', 1);
        fixture.componentRef.setInput('usedByLabels', ['Main agent']);
        fixture.detectChanges();
        expectProvenance(`${method} · Used by 1: Main agent`, true);
        expect(surface(fixture).title.split('\n')).toEqual([cardTitle, method]);
        Object.defineProperty(
          query(fixture, 'used-by-segment'),
          'scrollHeight',
          { value: 60 },
        );
        fixture.componentRef.setInput('usedByLabels', ['Memory curator']);
        fixture.detectChanges();
        fixture.detectChanges();
        expect(surface(fixture).title.split('\n')).toEqual([
          cardTitle,
          method,
          'Used by 1: Memory curator',
        ]);
        fixture.componentRef.setInput('isActive', true);
        fixture.componentRef.setInput('isBlocked', true);
        fixture.componentRef.setInput('status', 'unauthenticated');
        fixture.detectChanges();
        expectProvenance(`${method} · Used by 1: Memory curator`, true);
        expect(
          query(fixture, 'status-copy')?.closest('.connection-blocked'),
        ).not.toBeNull();
        fixture.componentRef.setInput('keyUnreadable', true);
        fixture.detectChanges();
        expectProvenance(`${method} · Used by 1: Memory curator`, true);
        expect(query(fixture, 'card-key-unreadable-retry')).not.toBeNull();
      },
    );

    it.each([
      [
        'antigravity-cli',
        'unauthenticated',
        'Sign-in required',
        'btn-check-again',
        'Check again',
      ],
      [
        'claude-cli',
        'unauthenticated',
        'Sign-in required',
        'btn-sign-in',
        'Sign in',
      ],
      [
        'claude-cli',
        'authentication-deferred',
        'Sign-in checked on open',
        'btn-sign-in',
        'Sign in',
      ],
    ] as const)(
      'preserves %s repair routing when %s',
      (providerId, status, label, actionId, action) => {
        const providerName = CONNECTION_DISPLAY_NAMES[providerId];
        const fixture = createComponent({
          providerId,
          providerName,
          status,
          subCardLabel: 'Subscription',
          authModality: 'cli',
        });
        expect(query(fixture, 'status-copy')?.textContent?.trim()).toBe(label);
        expect(query(fixture, actionId)?.textContent?.trim()).toBe(action);
        expect(query(fixture, actionId)?.getAttribute('aria-label')).toContain(
          providerName,
        );
      },
    );
  });

  describe('sibling key hint (D-14)', () => {
    const AGY = {
      providerId: 'antigravity-cli',
      providerName: CONNECTION_DISPLAY_NAMES['antigravity-cli'],
      authModality: 'cli',
      status: 'connected',
      positiveProbeEvidence: true,
    };
    const HINT = siblingKeyHint({
      connectionId: 'antigravity-cli',
      sibling: { hasKey: true },
      usedBy: [{ kind: 'main-agent' }],
    });

    it('shows no third line without a hint', () => {
      const fixture = createComponent(AGY);
      expect(query(fixture, 'sibling-hint-card')).toBeNull();
    });

    it('shows the hint and emits only the hint intent from its link', () => {
      const fixture = createComponent({ ...AGY, siblingKeyHint: HINT });
      const opened = jest.fn();
      const details = jest.fn();
      fixture.componentInstance.siblingHintRequested.subscribe(opened);
      fixture.componentInstance.detailsRequested.subscribe(details);
      expect(query(fixture, 'sibling-hint-card')?.textContent).toContain(
        `A Gemini API key is saved. ${CONNECTION_DISPLAY_NAMES['antigravity-cli']} still uses your CLI sign-in.`,
      );
      const link = query(fixture, 'sibling-hint-open') as HTMLButtonElement;
      expect(link.getAttribute('aria-label')).toBe(
        `Open ${CONNECTION_DISPLAY_NAMES['gemini-api']} connection`,
      );
      expect(link.className).toContain('pointer-events-auto');
      expect(surface(fixture).contains(link)).toBe(false);
      link.click();
      expect(opened).toHaveBeenCalledWith('gemini-api');
      expect(details).not.toHaveBeenCalled();
    });

    it.each([null, 'Subscription'])(
      'keeps the keyboard order with sub-card label %s',
      (subCardLabel) => {
        const fixture = createComponent({
          ...AGY,
          subCardLabel,
          status: 'unreachable',
          siblingKeyHint: HINT,
          scope: 'workspace' as SettingScopeDisplay,
          hasOverride: true,
          supportedTargets: ['global', 'workspace'],
        });
        expect(
          buttons(fixture).map((button) => button.getAttribute('data-testid')),
        ).toEqual([
          'provider-card-details-trigger',
          'btn-retry',
          'sibling-hint-open',
          'scope-badge',
        ]);
      },
    );
  });
});
