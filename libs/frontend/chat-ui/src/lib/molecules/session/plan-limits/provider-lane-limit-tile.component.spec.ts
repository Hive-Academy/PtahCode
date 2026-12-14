import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TestBed } from '@angular/core/testing';
import { ProviderLaneLimitTileComponent } from './provider-lane-limit-tile.component';
import type { PlanLimitCardVm } from '@ptah-extension/ui';
import type { PlanLimitTileModel, ProviderLaneLimitModel } from './stats-limit-view-model.types';

function windowTile(label: string, used: number): PlanLimitTileModel {
  return { id: label, kind: 'window', label, captionLead: 'Ollama account', caption: 'Ollama account · 2b78',
    value: `${used}% used`, resetLine: 'resets in 2d', tone: used >= 90 ? 'error' : 'neutral',
    sourceChips: ['Provider API'], detailLines: [], window: {
      windowKey: 'monthly', label, state: used === 80 ? 'near-limit' : 'ok', usedText: `${used}% used`, percent: used,
      resetFacts: [], sourceChips: ['Provider API'],
    } };
}

/** A dense card view model with only the fields a test overrides. */
function cardVm(overrides: Partial<PlanLimitCardVm> = {}): PlanLimitCardVm {
  return {
    id: 'card', providerId: 'codex', title: 'Codex', accountLine: null, accountChip: '#a6b0',
    selected: false, status: null, primary: null, sourceBadge: null, pools: [], usageOnly: null,
    notice: null, updatedText: null, updatedTitle: null, details: [], action: null,
    ...overrides,
  };
}

describe('ProviderLaneLimitTileComponent', () => {
  afterEach(() => TestBed.resetTestingModule());
  it('keeps the card block opaque on hover for reduced transparency or increased contrast', () => {
    const css = readFileSync(join(__dirname, 'provider-lane-limit-tile.component.ts'), 'utf8');
    expect(css).toMatch(
      /@media\s*\(prefers-reduced-transparency:\s*reduce\),\s*\(prefers-contrast:\s*more\)\s*\{\s*\.plan-limit-block,\s*\.plan-limit-block:hover\s*\{\s*background:\s*var\(--surface-2\)/,
    );
    // TASK_2026_2460 C2: the hand-written fallback is retired, so no selector,
    // no style and no class binding may reintroduce it (the prose comment that
    // records the retirement names it in backticks, which is not a selector).
    expect(css).not.toMatch(/\.provider-card\s*[,{:]/);
    expect(css).not.toMatch(/class="[^"]*provider-card/);
    expect(css).not.toContain('plan-window-row');
    expect(css).not.toContain('account-chip');
  });
  it('renders every provider through the shared dense card, with no second anatomy', () => {
    TestBed.configureTestingModule({ imports: [ProviderLaneLimitTileComponent] });
    const fixture = TestBed.createComponent(ProviderLaneLimitTileComponent);
    fixture.componentRef.setInput('provider', {
      id: 'provider:ollama-cloud', label: 'Ollama Cloud', ownerState: 'single',
      windows: [windowTile('5-hour', 41), windowTile('Monthly total', 73)],
      message: '', ownerDetails: [],
      card: cardVm({ id: 'provider:ollama-cloud', providerId: 'ollama-cloud', title: 'Ollama Cloud' }),
    } satisfies ProviderLaneLimitModel);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const card = root.querySelector('ptah-plan-limit-card');
    expect(card).not.toBeNull();
    expect(card?.getAttribute('data-provider-id')).toBe('provider:ollama-cloud');
    expect(root.querySelector('.plan-limit-block')).not.toBeNull();
    expect(root.querySelector('.provider-card')).toBeNull();
    expect(root.querySelectorAll('[data-testid="plan-window-row"]')).toHaveLength(0);
    expect(root.querySelector('select, button')).toBeNull();
  });
  it('renders the card of a provider with no owner snapshot, with its notice', () => {
    TestBed.configureTestingModule({ imports: [ProviderLaneLimitTileComponent] });
    const fixture = TestBed.createComponent(ProviderLaneLimitTileComponent);
    fixture.componentRef.setInput('provider', {
      id: 'provider:codex', label: 'Codex', ownerState: 'untracked', windows: [],
      message: 'Limits not tracked', ownerDetails: [],
      card: cardVm({ accountChip: null, notice: 'Usage not tracked' }),
    } satisfies ProviderLaneLimitModel);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('ptah-plan-limit-card')).not.toBeNull();
    expect(root.querySelector('[data-testid="plan-limit-notice"]')?.textContent).toContain('Usage not tracked');
    expect(root.textContent).not.toContain('No usage source');
    expect(root.querySelector('ptah-meter')).toBeNull();
  });
  it('keeps credits and local usage below the card, without repeating its notice', () => {
    TestBed.configureTestingModule({ imports: [ProviderLaneLimitTileComponent] });
    const fixture = TestBed.createComponent(ProviderLaneLimitTileComponent);
    const extra = (id: string, kind: PlanLimitTileModel['kind'], value: string): PlanLimitTileModel => ({
      id, kind, label: id, captionLead: '', caption: '', value, resetLine: '', tone: 'neutral',
      sourceChips: [], detailLines: [],
    });
    fixture.componentRef.setInput('provider', {
      id: 'session-provider', label: 'Codex', ownerState: 'single', message: '', ownerDetails: [],
      card: cardVm({ selected: true, notice: 'Limit hit - window unknown' }),
      windows: [
        windowTile('5-hour', 50),
        extra('plan-allowance:codex#a:default:credits', 'status', '$12.50 credits'),
        extra('plan-local:codex#a', 'local-usage', '1.2M tokens'),
        extra('plan-evidence:codex#a', 'evidence', 'Limit hit'),
      ],
    } satisfies ProviderLaneLimitModel);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('ptah-plan-limit-card')).not.toBeNull();
    expect(root.querySelector('.plan-limit-block')).not.toBeNull();
    const tiles = [...root.querySelectorAll('[data-testid="plan-extra-tile"]')];
    expect(tiles.map(tile => tile.getAttribute('data-tile-id'))).toEqual([
      'plan-allowance:codex#a:default:credits', 'plan-local:codex#a',
    ]);
    expect(root.textContent).toContain('$12.50 credits');
    expect(root.textContent).toContain('1.2M tokens');
    // The evidence tile is the card's notice; it is not printed a second time.
    expect(tiles.map(tile => tile.getAttribute('data-tile-id'))).not.toContain('plan-evidence:codex#a');
    expect(root.querySelectorAll('[data-testid="plan-window-row"]')).toHaveLength(0);
  });
  it('keeps the extra tiles on the shared type scale', () => {
    const source = readFileSync(join(__dirname, 'provider-lane-limit-tile.component.ts'), 'utf8');
    expect(source).not.toMatch(/text-\[/);
    expect(source).not.toContain('font-medium');
    expect(source).not.toContain('uppercase');
    expect(source).not.toContain('tracking-wide');
  });
});
