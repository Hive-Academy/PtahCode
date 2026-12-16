import { TestBed } from '@angular/core/testing';
import type { PlanWindowKey, PlanWindowState } from '@ptah-extension/shared';
import type { PlanLimitCardVm } from '@ptah-extension/ui';
import { inspectorLimitProviders } from './inspector-limit-presentation';
import { InspectorLimitsStripComponent } from './inspector-limits-strip.component';
import type {
  PlanLimitTileModel,
  ProviderLaneLimitModel,
} from './stats-limit-view-model.types';

const card = (providerId: string, notice: string | null = null): PlanLimitCardVm => ({
  id: providerId,
  providerId,
  title: providerId,
  accountLine: null,
  accountChip: null,
  selected: false,
  status: null,
  primary: null,
  sourceBadge: null,
  pools: [],
  usageOnly: null,
  notice,
  updatedText: null,
  updatedTitle: null,
  details: [],
  action: null,
});

const windowTile = (
  id: string,
  label: string,
  windowKey: PlanWindowKey,
  percent: number | undefined,
  state: PlanWindowState,
  group?: string,
): PlanLimitTileModel => ({
  id,
  kind: 'window',
  label,
  captionLead: '',
  caption: '',
  value: '',
  resetLine: '',
  tone: 'neutral',
  sourceChips: [],
  detailLines: [],
  window: {
    windowKey,
    label,
    state,
    usedText: percent === undefined ? 'unknown' : `${percent}% used`,
    percent,
    group: group ?? null,
    resetFacts: [],
    sourceChips: [],
  },
});

const providers: ProviderLaneLimitModel[] = [
  {
    id: 'provider:claude',
    label: 'Claude',
    ownerState: 'single',
    message: '',
    ownerDetails: [],
    card: card('claude'),
    windows: [
      windowTile('c5', '5 Hour', 'five_hour', 18, 'ok'),
      windowTile('c7', 'Weekly', 'weekly', 41, 'ok'),
    ],
  },
  {
    id: 'provider:antigravity',
    label: 'Antigravity',
    ownerState: 'single',
    message: '',
    ownerDetails: [],
    card: card('antigravity', 'Retry in 4 minutes'),
    windows: [
      windowTile('a5', '5 Hour', 'other:cli-gemini-five_hour', 1, 'not-confirmed', 'Gemini Models'),
      windowTile('a7', 'Weekly', 'other:cli-gemini-weekly', 23, 'not-confirmed', 'Gemini Models'),
    ],
  },
  {
    id: 'provider:zed',
    label: 'Zed',
    ownerState: 'untracked',
    message: 'The CLI returned no reading',
    ownerDetails: [],
    card: card('zed'),
    windows: [],
  },
];

const render = (models: readonly ProviderLaneLimitModel[] = providers) => {
  TestBed.configureTestingModule({ imports: [InspectorLimitsStripComponent] });
  const fixture = TestBed.createComponent(InspectorLimitsStripComponent);
  fixture.componentRef.setInput('providers', inspectorLimitProviders(models));
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
};

/** A provider that reports recorded usage instead of any plan window. */
const usageOnlyProvider = (): ProviderLaneLimitModel => ({
  id: 'provider:opencode',
  label: 'OpenCode',
  ownerState: 'single',
  message: '',
  ownerDetails: [],
  card: {
    ...card('opencode'),
    usageOnly: {
      reason:
        'OpenCode does not report plan limits. Showing usage from this machine.',
      summary: 'Usage only · $0.0123 · 14.2k tok',
      cells: [
        { key: 'cost', label: 'Cost', value: '$0.0123', caption: null, muted: false },
        { key: 'tokens', label: 'Tokens', value: '14.2k tok', caption: null, muted: false },
      ],
    },
  },
  windows: [],
});

describe('InspectorLimitsStripComponent', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('keeps the recorded usage of a provider that reports no window', () => {
    const root = render([usageOnlyProvider()]);
    // The usage IS the reading, so "No source" would contradict it.
    expect(root.querySelector('[data-testid="limit-chip"]')).toBeNull();
    expect(root.textContent).not.toContain('No source');
    expect(
      root.querySelector('[data-testid="limit-usage"]')?.textContent?.trim(),
    ).toBe('Usage only · $0.0123 · 14.2k tok');
    // The reason that explains the usage stays visible beside it.
    expect(root.textContent).toContain('does not report plan limits');
  });

  it('renders one chip per window and one mark per provider', () => {
    const root = render();
    expect(root.querySelectorAll('.chip')).toHaveLength(5);
    expect(root.querySelectorAll('ptah-provider-mark')).toHaveLength(3);
    expect(
      [...root.querySelectorAll('.cluster-name')].map((n) => n.textContent?.trim()),
    ).toEqual(['Claude', 'Antigravity', 'Zed']);
  });

  it('shows the short window name and one number per chip', () => {
    const root = render();
    const first = root.querySelector('.chip');
    expect(first?.querySelector('.chip-win')?.textContent?.trim()).toBe('5h');
    expect(first?.querySelector('.chip-num')?.textContent?.trim()).toBe('18');
  });

  it('gives every button an accessible name that carries the status', () => {
    const root = render();
    const buttons = [...root.querySelectorAll('button')];
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) {
      const label = button.getAttribute('aria-label')?.trim() ?? '';
      const text = button.textContent?.trim() ?? '';
      expect(label.length > 0 || text.length > 0).toBe(true);
    }
    const chips = [...root.querySelectorAll('.chip')];
    for (const chip of chips) {
      const label = chip.getAttribute('aria-label') ?? '';
      // The name replaces the inner text, so it has to say the state itself.
      expect(label).toMatch(
        /healthy|near the limit|limit reached|not confirmed|estimate only|reading is old|unknown/,
      );
    }
  });

  it('puts no flow content inside a button', () => {
    const root = render();
    for (const button of root.querySelectorAll('button')) {
      expect(
        button.querySelector('div, p, section, ul, ol, li, h1, h2, h3, h4, h5, h6, table'),
      ).toBeNull();
    }
  });

  it('marks every decorative glyph and bar as hidden', () => {
    const root = render();
    for (const selector of ['.chip-bar', '.chip-glyph']) {
      for (const node of root.querySelectorAll(selector)) {
        expect(node.getAttribute('aria-hidden')).toBe('true');
      }
    }
  });

  it('gives a family its own line with a named explanation', () => {
    const root = render();
    const family = root.querySelector('.fam-line');
    expect(family?.getAttribute('data-family')).toBe('Gemini Models');
    const label = family?.querySelector('button.fam-label');
    expect(label?.textContent?.trim()).toBe('Gemini Models');
    expect(label?.getAttribute('aria-label')).toContain('Gemini Models');
  });

  it('keeps a provider reason readable instead of hiding it in a tooltip', () => {
    const root = render();
    const notice = root.querySelector('[data-testid="limits-strip-reason"]');
    expect(notice?.textContent?.trim()).toBe('Antigravity: Retry in 4 minutes');
  });

  it('shows no source as n/a with a dashed muted chip', () => {
    const root = render();
    const zed = root.querySelector('[data-provider-id="provider:zed"] .chip');
    expect(zed?.getAttribute('data-state')).toBe('muted');
    expect(zed?.querySelector('.chip-na')?.textContent?.trim()).toBe('n/a');
    expect(zed?.querySelector('.chip-bar')).toBeNull();
    expect(zed?.getAttribute('data-window-key')).toBeNull();
  });

  it('takes the chip state class from the window state', () => {
    const root = render([
      {
        ...providers[0],
        windows: [windowTile('x', 'Weekly', 'weekly', 4, 'limit-reached')],
      } as ProviderLaneLimitModel,
    ]);
    const chip = root.querySelector('.chip');
    // The state inks the chip through `data-state`, not through a class.
    expect(chip?.getAttribute('data-state')).toBe('at-limit');
  });
});
