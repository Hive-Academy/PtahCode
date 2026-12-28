import { TestBed } from '@angular/core/testing';
import type { InspectorLimitProvider } from './inspector-limit-presentation';
import { InspectorLimitsDialsComponent } from './inspector-limits-dials.component';
import type { PlanLimitTileModel } from './stats-limit-view-model.types';

function provider(id: string, groups: readonly (string | null)[], tiles = 0): InspectorLimitProvider {
  const cells = groups.map((group) => ({
    id: `${id}:${group}`,
    windowKey: 'weekly',
    state: 'healthy',
    percent: 10,
    percentText: '10',
    shortLabel: '7d',
    tooltip: '',
    ariaLabel: `${id} weekly`,
  }));
  return {
    id, label: id, providerId: id, account: null, reason: null, hasFamilies: false, cells,
    families: groups.map((group, index) => ({ group, tooltip: '', cells: [cells[index]] })),
    extraTiles: Array.from({ length: tiles }, (_, index) => ({
      id: `local-usage:${id}:${index}`, label: 'Requests', value: '927 requests', caption: '', detailLines: [],
    }) as unknown as PlanLimitTileModel),
    usage: null, ownerDetails: [],
  } as unknown as InspectorLimitProvider;
}

function render(...providers: InspectorLimitProvider[]): { wide: string[]; aligned: string[] } {
  const fixture = TestBed.createComponent(InspectorLimitsDialsComponent);
  fixture.componentRef.setInput('providers', providers);
  fixture.detectChanges();
  const ids = (selector: string): string[] =>
    [...(fixture.nativeElement as HTMLElement).querySelectorAll('.provider')]
      .filter((element) => element.querySelector(selector))
      .map((element) => element.getAttribute('data-provider-id') ?? '');
  return { wide: ids('.cell[data-wide]'), aligned: ids('.fam-space') };
}

it('gives a full row only to a card with more than one family or tile', () => {
  const { wide } = render(
    provider('claude', [null]),
    provider('antigravity', ['Gemini', 'Claude and GPT']),
    provider('ollama', [null], 1),
    provider('codex-api', [], 1),
  );
  expect(wide).toEqual(['antigravity', 'ollama']);
});

it('aligns a card with its row partner and skips the full-row cards between them', () => {
  const { aligned } = render(
    provider('named', ['Gemini']),
    provider('wide', ['One', 'Two']),
    provider('plain', [null]),
  );
  expect(aligned).toEqual(['plain']);
});
