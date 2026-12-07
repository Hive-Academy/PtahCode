import { TestBed } from '@angular/core/testing';
import {
  CommandNodeStatsComponent,
  type CommandNodeStatsVm,
} from './command-node-stats.component';

describe('CommandNodeStatsComponent', () => {
  async function render(vm: CommandNodeStatsVm): Promise<HTMLElement> {
    TestBed.configureTestingModule({ imports: [CommandNodeStatsComponent] });
    const fixture = TestBed.createComponent(CommandNodeStatsComponent);
    fixture.componentRef.setInput('vm', vm);
    fixture.detectChanges();
    // The description rows read their projected value after the first render.
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('renders a label/value list under "This node" and marks estimates', async () => {
    const host = await render({
      kind: 'subagent',
      rows: [
        { label: 'Tokens', value: '48.2k', provisional: true },
        { label: 'Tool uses', value: '9' },
        { label: 'Last tool', value: '<b>Read</b>' },
      ],
    });
    const heading = host.querySelector('ptah-section-header h3');
    expect(heading?.textContent?.trim()).toBe('This node');
    expect(host.querySelector('ptah-description-list')).not.toBeNull();
    expect(
      host.querySelector('section')?.getAttribute('aria-labelledby'),
    ).toBe(heading?.id);
    const terms = [...host.querySelectorAll('dt')].map((dt) =>
      dt.textContent?.trim(),
    );
    expect(terms).toEqual(['Tokens', 'Tool uses', 'Last tool']);
    const values = host.querySelectorAll(
      'dd:not([data-ptah-description-actions])',
    );
    expect(host.textContent).not.toContain('not set');
    expect(values[0].textContent).toContain('~48.2k');
    expect(values[0].querySelector('.sr-only')?.textContent).toContain(
      'estimated',
    );
    expect(values[1].textContent?.trim()).toBe('9');
    expect(values[1].parentElement?.className).toContain('[&>dd:first-of-type]:tabular-nums');
    expect(values[1].querySelector('.sr-only')).toBeNull();
    expect(values[2].textContent).toContain('<b>Read</b>');
    expect(values[2].querySelector('b')).toBeNull();
    // Each row keeps a hover tooltip carrying its full displayed value.
    const rows = [...host.querySelectorAll('[data-test="stats-row"]')];
    expect(rows.map((row) => row.getAttribute('title'))).toEqual([
      '~48.2k',
      '9',
      '<b>Read</b>',
    ]);
  });

  it('keeps values stable across repeated node switches, never "Not set" (VR-03)', () => {
    TestBed.configureTestingModule({ imports: [CommandNodeStatsComponent] });
    const fixture = TestBed.createComponent(CommandNodeStatsComponent);
    const host = fixture.nativeElement as HTMLElement;
    const nodes: CommandNodeStatsVm[] = [
      { kind: 'lane', rows: [{ label: 'Ran', value: '3m 20s' }] },
      { kind: 'session', rows: [{ label: 'Tokens', value: '48.2k' }, { label: 'Cost', value: '$0.42' }] },
      { kind: 'lane', rows: [{ label: 'Ran', value: '1m 5s' }, { label: 'Cost', value: '$0.10' }] },
      { kind: 'subagent', rows: [{ label: 'Elapsed', value: '12s' }, { label: 'Tokens', value: '9.1k', provisional: true }, { label: 'Tool uses', value: '4' }] },
      { kind: 'lane', rows: [{ label: 'Ran', value: '3m 20s' }] },
    ];
    for (let round = 0; round < 2; round++) {
      for (const vm of nodes) {
        fixture.componentRef.setInput('vm', vm);
        // One render pass only: a value that waits for a second pass would show "Not set" here.
        fixture.detectChanges();
        const rows = [...host.querySelectorAll('[data-test="stats-row"]')];
        expect(rows.map((row) => row.querySelector('dt')?.textContent?.trim())).toEqual(vm.rows.map((r) => r.label));
        rows.forEach((row, i) => {
          const dd = row.querySelector('dd') as HTMLElement;
          expect(dd.hasAttribute('data-ptah-description-empty')).toBe(false);
          expect(dd.textContent).toContain(vm.rows[i].provisional ? `~${vm.rows[i].value}` : vm.rows[i].value);
        });
        expect(host.textContent).not.toContain('Not set');
      }
    }
    fixture.destroy();
  });

  it('says data is missing when a known node has no figures', async () => {
    const host = await render({ kind: 'lane', rows: [] });
    expect(host.querySelector('dl')).toBeNull();
    expect(
      host.querySelector('[data-test="stats-missing"]')?.textContent?.trim(),
    ).toBe('No session data for this agent.');
    expect(
      host.querySelector('ptah-state-panel[data-test="stats-missing"] [data-testid="state-panel-icon"]'),
    ).not.toBeNull();
    expect(host.querySelector('ptah-section-header')).not.toBeNull();
  });

  it('shows the first-turn hint for the empty kind', async () => {
    const host = await render({
      kind: 'empty',
      rows: [{ label: 'Tokens', value: '1' }],
    });
    expect(host.querySelector('h3')).toBeNull();
    expect(host.querySelector('dl')).toBeNull();
    expect(host.textContent?.trim()).toBe('Stats appear after the first turn.');
    const empty = host.querySelector('[data-test="stats-empty"]');
    expect(empty?.tagName.toLowerCase()).toBe('ptah-state-panel');
    expect(empty?.querySelector('[data-testid="state-panel-icon"]')).not.toBeNull();
    expect(empty?.querySelector('[data-density="compact"]')).not.toBeNull();
  });
});
