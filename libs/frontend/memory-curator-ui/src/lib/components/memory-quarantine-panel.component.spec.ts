import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import type { QuarantinedMemoryWire } from '@ptah-extension/shared';
import { AppStateManager } from '@ptah-extension/core';
import { MemoryRpcService } from '../services/memory-rpc.service';
import { MemoryStateService } from '../services/memory-state.service';
import { MemoryQuarantinePanelComponent } from './memory-quarantine-panel.component';

function row(id: string): QuarantinedMemoryWire {
  return {
    id,
    workspaceRoot: '/ws',
    subject: `Subject ${id}`,
    kind: 'fact',
    tier: 'recall',
    reason: 'rule:r4-commitlint-scope',
    quarantinedAt: Date.UTC(2026, 11, 20),
    excerpt: `Excerpt of ${id}`,
  };
}

describe('MemoryQuarantinePanelComponent', () => {
  let listQuarantined: jest.Mock;
  let restoreQuarantined: jest.Mock;
  let lastFixture: ComponentFixture<MemoryQuarantinePanelComponent>;

  async function setup(items: QuarantinedMemoryWire[]) {
    listQuarantined = jest
      .fn()
      .mockResolvedValue({ items, total: items.length });
    restoreQuarantined = jest.fn().mockResolvedValue({ restored: 1 });
    TestBed.configureTestingModule({
      imports: [MemoryQuarantinePanelComponent],
      providers: [
        {
          provide: MemoryRpcService,
          useValue: { listQuarantined, restoreQuarantined },
        },
        {
          provide: MemoryStateService,
          useValue: {
            scopeFilter: signal('workspace'),
            refresh: jest.fn().mockResolvedValue(undefined),
            loadStats: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: AppStateManager,
          useValue: { workspaceInfo: signal({ path: '/ws' }) },
        },
      ],
    });
    const fixture = TestBed.createComponent(MemoryQuarantinePanelComponent);
    // Attached, so focus can be observed.
    document.body.appendChild(fixture.nativeElement);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    lastFixture = fixture;
    return fixture.nativeElement as HTMLElement & { _f?: unknown };
  }

  afterEach(() => {
    document.body.replaceChildren();
  });

  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      TestBed.tick();
    }
  }

  it('shows the empty state when nothing is quarantined', async () => {
    const root = await setup([]);
    expect(root.textContent).toContain('Nothing is quarantined');
    expect(
      root.querySelectorAll('[data-testid="memory-quarantine-row"]'),
    ).toHaveLength(0);
  });

  it('lists each row with subject, reason and excerpt', async () => {
    const root = await setup([row('a'), row('b')]);
    const rows = root.querySelectorAll('[data-testid="memory-quarantine-row"]');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('Subject a');
    expect(rows[0].textContent).toContain('rule:r4-commitlint-scope');
    expect(rows[0].textContent).toContain('Excerpt of a');
    expect(
      root.querySelector('[data-testid="memory-quarantine-count"]')
        ?.textContent,
    ).toContain('2');
  });

  it('restores one row from its own button', async () => {
    const root = await setup([row('a'), row('b')]);
    (
      root.querySelectorAll(
        '[data-testid="memory-quarantine-restore"]',
      )[1] as HTMLButtonElement
    ).click();
    expect(restoreQuarantined).toHaveBeenCalledWith({
      workspaceRoot: '/ws',
      ids: ['b'],
    });
  });

  it('keeps Restore selected off until a row is ticked', async () => {
    const root = await setup([row('a')]);
    const bulk = root.querySelector(
      '[data-testid="memory-quarantine-restore-selected"]',
    ) as HTMLButtonElement;
    expect(bulk.disabled).toBe(true);
  });

  it('moves focus to the heading when the restored row leaves the list, also when nothing was restored', async () => {
    const root = await setup([row('a')]);
    const button = root.querySelector(
      '[data-testid="memory-quarantine-restore"]',
    ) as HTMLButtonElement;
    button.focus();
    expect(document.activeElement).toBe(button);
    // The host restored nothing, but the row is gone from the re-read list.
    restoreQuarantined.mockResolvedValue({ restored: 0 });
    listQuarantined.mockResolvedValue({ items: [], total: 0 });
    button.click();
    await settle();
    expect(document.activeElement).toBe(
      root.querySelector('#memory-quarantine-heading'),
    );
  });

  it('leaves focus alone while the clicked button is still on the page', async () => {
    const root = await setup([row('a')]);
    const button = root.querySelector(
      '[data-testid="memory-quarantine-restore"]',
    ) as HTMLButtonElement;
    button.focus();
    restoreQuarantined.mockResolvedValue({ restored: 0 });
    button.click();
    await settle();
    expect(document.activeElement).toBe(
      root.querySelector('[data-testid="memory-quarantine-restore"]'),
    );
  });

  it('moves focus to the next row when the restored row leaves the list', async () => {
    const root = await setup([row('a'), row('b'), row('c')]);
    const buttons = () =>
      root.querySelectorAll<HTMLButtonElement>(
        '[data-testid="memory-quarantine-restore"]',
      );
    buttons()[1].focus();
    restoreQuarantined.mockResolvedValue({ restored: 1 });
    listQuarantined.mockResolvedValue({
      items: [row('a'), row('c')],
      total: 2,
    });
    buttons()[1].click();
    await settle();
    expect(buttons()).toHaveLength(2);
    expect(document.activeElement).toBe(buttons()[1]);
    expect(
      (document.activeElement as HTMLElement)
        .closest('[data-row-id]')
        ?.getAttribute('data-row-id'),
    ).toBe('c');
  });

  it('keeps the clicked Restore button focusable while the restore runs', async () => {
    const root = await setup([row('a')]);
    const button = root.querySelector(
      '[data-testid="memory-quarantine-restore"]',
    ) as HTMLButtonElement;
    let finish: (v: unknown) => void = () => undefined;
    restoreQuarantined.mockImplementation(
      () => new Promise((resolve) => (finish = resolve)),
    );
    button.click();
    await settle();
    // Busy blocks the action but is not a native disabled state, which would
    // drop focus in a browser.
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-busy')).toBe('true');
    finish({ restored: 0 });
    await settle();
  });

  it('does not throw when the panel is gone before the restore ends', async () => {
    await setup([row('a')]);
    let finish: (v: unknown) => void = () => undefined;
    restoreQuarantined.mockImplementation(
      () => new Promise((resolve) => (finish = resolve)),
    );
    const done = lastFixture.componentInstance['onRestoreOne']('a');
    lastFixture.destroy();
    finish({ restored: 1 });
    await expect(done).resolves.toBeUndefined();
  });

  it('moves focus to the nearest row after Restore selected, when its button becomes disabled', async () => {
    const root = await setup([row('a'), row('b'), row('c')]);
    const bulk = root.querySelector(
      '[data-testid="memory-quarantine-restore-selected"]',
    ) as HTMLButtonElement;
    const boxes = root.querySelectorAll<HTMLInputElement>(
      '[data-testid="memory-quarantine-row"] input[type="checkbox"]',
    );
    boxes[0].click();
    lastFixture.detectChanges();
    bulk.focus();
    expect(document.activeElement).toBe(bulk);
    restoreQuarantined.mockResolvedValue({ restored: 1 });
    listQuarantined.mockResolvedValue({
      items: [row('b'), row('c')],
      total: 2,
    });
    bulk.click();
    await settle();
    // No tick is left: the button is disabled and jsdom keeps focus on it, a
    // browser drops it. Either way focus must land on the nearest row.
    expect(bulk.disabled).toBe(true);
    expect(
      (document.activeElement as HTMLElement)
        .closest('[data-row-id]')
        ?.getAttribute('data-row-id'),
    ).toBe('b');
  });
});
