import { OverlayContainer } from '@angular/cdk/overlay';
import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { VSCodeService } from '@ptah-extension/core';
import {
  ADVANCED_SETTINGS,
  ADVANCED_SETTING_GROUPS,
  type AdvancedSettingGroupId,
} from '@ptah-extension/shared';
import { AdvancedSettingsGroupComponent } from './advanced-settings-group.component';
import {
  SettingsSaveFeedbackService,
  type SettingsGenericSaveRequest,
} from '../feedback/settings-save-feedback.service';

function overlay(): HTMLElement {
  return TestBed.inject(OverlayContainer).getContainerElement();
}

const mockRpcCall = jest.fn();
jest.mock('@ptah-extension/core', () => {
  const actual = jest.requireActual<Record<string, unknown>>(
    '@ptah-extension/core',
  );
  return {
    ...actual,
    rpcCall: (...args: unknown[]) => mockRpcCall(...args),
  };
});

type RpcReply = { success: boolean; data?: unknown; error?: string };

const DEFAULTS: Record<string, unknown> = Object.fromEntries(
  ADVANCED_SETTINGS.map((setting) => [
    setting.key,
    setting.default ?? undefined,
  ]),
);

const keysOf = (groupId: AdvancedSettingGroupId): string[] =>
  ADVANCED_SETTINGS.filter((setting) => setting.group === groupId).map(
    (setting) => setting.key,
  );

describe('AdvancedSettingsGroupComponent', () => {
  let fixture: ComponentFixture<AdvancedSettingsGroupComponent>;
  let stored: Record<string, unknown>;
  let readFails: boolean;
  let writeReply: () => Promise<RpcReply>;
  /** A `saveGeneric` stand-in that runs the write and keeps what the page toast would say, and its Undo. */
  let toast: string | null = null;
  let lastUndo: SettingsGenericSaveRequest['undo'] = null;
  const toastMessage = () => toast;
  const feedback = {
    saving: signal(false),
    saveGeneric: jest.fn(async (request: SettingsGenericSaveRequest) => {
      const result = await request.write();
      toast = result.ok ? `Saved ${request.label}.` : result.message;
      lastUndo = result.ok ? request.undo : null;
      return result.ok ? 'saved' : 'failed';
    }),
  };

  const host = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const byTestId = <T extends HTMLElement = HTMLElement>(
    id: string,
  ): T | null => host().querySelector<T>(`[data-testid="${id}"]`);
  const field = (key: string): HTMLInputElement =>
    byTestId<HTMLInputElement>(`advanced-setting-${key}`) as HTMLInputElement;
  const reads = (): Array<{ key: string; timeout: unknown }> =>
    mockRpcCall.mock.calls
      .filter((call) => call[1] === 'settings:get')
      .map((call) => ({
        key: (call[2] as { key: string }).key,
        timeout: call[3],
      }));
  const writes = (): Array<{ key: string; value: unknown }> =>
    mockRpcCall.mock.calls
      .filter((call) => call[1] === 'settings:set')
      .map((call) => call[2] as { key: string; value: unknown });
  const settle = async (): Promise<void> => {
    // Zoneless stability does not track the mocked RPC promise chain.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await fixture.whenStable();
    fixture.detectChanges();
  };

  async function create(groupId: AdvancedSettingGroupId): Promise<void> {
    fixture = TestBed.createComponent(AdvancedSettingsGroupComponent);
    fixture.componentRef.setInput('groupId', groupId);
    fixture.detectChanges();
    await settle();
  }

  /** Types into a number field, then commits it (blur / Enter fire `change`). */
  async function enter(key: string, text: string): Promise<void> {
    const input = field(key);
    input.value = text;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    input.dispatchEvent(new Event('change'));
    await settle();
  }

  it('uses the wide section only on the Context rendering path; fields float in both modes (#1417)', async () => {
    await create('context-budgets');
    expect(host().querySelector('ptah-form-section')).toBeNull();
    fixture.componentRef.setInput('headingStyle', 'section');
    fixture.detectChanges();
    expect(host().querySelector('ptah-form-section[wide]')).not.toBeNull();
    for (const field of host().querySelectorAll('ptah-field')) {
      expect(
        field
          .querySelector('[data-appearance]')
          ?.getAttribute('data-appearance'),
      ).toBe('floating');
    }
    fixture.componentRef.setInput('headingStyle', 'caps');
    fixture.detectChanges();
    expect(host().querySelector('ptah-form-section')).toBeNull();
    for (const field of host().querySelectorAll('ptah-field')) {
      expect(
        field
          .querySelector('[data-appearance]')
          ?.getAttribute('data-appearance'),
      ).toBe('floating');
    }
  });

  beforeEach(() => {
    toast = null;
    lastUndo = null;
    feedback.saveGeneric.mockClear();
    jest.clearAllMocks();
    stored = { ...DEFAULTS };
    readFails = false;
    writeReply = async () => ({ success: true, data: { success: true } });
    mockRpcCall.mockImplementation(
      async (
        _vscode: unknown,
        method: string,
        params: { key: string; value?: unknown },
      ): Promise<RpcReply> => {
        if (method === 'settings:get') {
          return readFails
            ? { success: false, error: 'unreadable' }
            : {
                success: true,
                data: { success: true, value: stored[params.key] },
              };
        }
        const reply = await writeReply();
        if (reply.success && (reply.data as { success?: boolean })?.success) {
          stored[params.key] = params.value;
        }
        return reply;
      },
    );
    TestBed.configureTestingModule({
      imports: [AdvancedSettingsGroupComponent],
      providers: [
        {
          provide: VSCodeService,
          useValue: { isAvailableRemotely: () => true },
        },
        { provide: SettingsSaveFeedbackService, useValue: feedback },
      ],
    });
  });

  afterEach(() => fixture?.destroy());

  it('can undo a threshold back to unset', async () => {
    await create('context-budgets');
    const key = 'compaction.threshold';
    await enter(key, '800000');
    const undo = lastUndo;
    expect(undo).not.toBeNull();
    if (undo) await undo();
    await settle();
    expect(field(key).value).toBe('');
    expect(writes()).toEqual([
      { key, value: 800000 },
      { key, value: null },
    ]);
  });

  it('shows the model default, saves a threshold, clears it and supports Undo', async () => {
    await create('context-budgets');
    const key = 'compaction.threshold';
    expect(field(key).value).toBe('');
    expect(field(key).placeholder).toBe('Model default');
    expect(
      field(key).closest('ptah-field')?.querySelector('.ptah-field__footer')
        ?.textContent,
    ).toContain('Model default or 100,000 to 1,000,000 tokens');
    await enter(key, '800000');
    expect(writes()).toEqual([{ key, value: 800000 }]);
    await enter(key, '');
    expect(writes()).toEqual([
      { key, value: 800000 },
      { key, value: null },
    ]);
    expect(field(key).getAttribute('aria-invalid')).not.toBe('true');
    const undo = lastUndo;
    expect(undo).not.toBeNull();
    if (undo) await undo();
    await settle();
    expect(field(key).value).toBe('800000');
  });

  it('omits its own plane when the parent Fine-tuning section supplies one', async () => {
    await create('memory-upkeep');
    fixture.componentRef.setInput('contentSurface', false);
    fixture.detectChanges();
    expect(
      (fixture.nativeElement as HTMLElement)
        .querySelector('section')
        ?.hasAttribute('data-glass-surface'),
    ).toBe(false);
  });

  describe('headingStyle', () => {
    const group = ADVANCED_SETTING_GROUPS.find(
      (candidate) => candidate.id === 'memory-upkeep',
    );
    const header = (): HTMLElement =>
      host().querySelector('[section-header]') as HTMLElement;
    const heading = (): HTMLElement =>
      header().querySelector('h3') as HTMLElement;
    const classesOf = (element: Element): string[] =>
      (element.getAttribute('class') ?? '').split(/\s+/);

    async function createWith(style?: 'caps' | 'section'): Promise<void> {
      fixture = TestBed.createComponent(AdvancedSettingsGroupComponent);
      fixture.componentRef.setInput('groupId', 'memory-upkeep');
      if (style) fixture.componentRef.setInput('headingStyle', style);
      fixture.detectChanges();
      await settle();
    }

    it('defaults to the small uppercase label with no divider', async () => {
      await createWith();
      expect(classesOf(heading())).toEqual(
        expect.arrayContaining([
          'text-xs',
          'font-bold',
          'uppercase',
          'tracking-wider',
        ]),
      );
      expect(classesOf(heading())).not.toContain('text-base');
      expect(classesOf(header())).not.toContain('border-b');
    });

    it('keeps the section heading hook and accessible region name', async () => {
      await createWith('section');
      const section = host().querySelector('section');
      const headingId = section?.getAttribute('aria-labelledby');
      expect(headingId).toBeTruthy();
      expect(
        host().querySelector(`[id="${headingId}"]`)?.textContent,
      ).toContain(group?.title);
      expect(byTestId('settings-section-memory-upkeep')).not.toBeNull();
    });

    it("'section' uses the shared section title and description", async () => {
      await createWith('section');
      expect(host().querySelector('ptah-form-section[wide]')).not.toBeNull();
      expect(
        host().querySelector('ptah-form-section h3')?.textContent,
      ).toContain(group?.title);
      expect(host().querySelector('ptah-form-section')?.textContent).toContain(
        group?.description,
      );
    });

    it("'section' keeps the agent-limits note of the context-budgets group", async () => {
      fixture = TestBed.createComponent(AdvancedSettingsGroupComponent);
      fixture.componentRef.setInput('groupId', 'context-budgets');
      fixture.componentRef.setInput('headingStyle', 'section');
      fixture.detectChanges();
      await settle();
      expect(
        host().querySelector('ptah-form-section [aside]')?.textContent,
      ).toContain('Agent limits apply even when compaction is off.');
    });

    it('reads only the group keys, in parallel with a 5 s timeout, and shows the saved values', async () => {
      await create('memory-upkeep');
      expect(
        (fixture.nativeElement as HTMLElement)
          .querySelector('section')
          ?.getAttribute('data-glass-surface'),
      ).toBe('content');
      const groupKeys = keysOf('memory-upkeep');
      expect(
        reads()
          .map((read) => read.key)
          .sort(),
      ).toEqual([...groupKeys].sort());
      expect(reads().every((read) => read.timeout === 5_000)).toBe(true);
      for (const key of groupKeys) {
        expect(field(key)).not.toBeNull();
      }
      // A key of another group gets no control.
      expect(byTestId('advanced-setting-cron.maxConcurrentJobs')).toBeNull();
      expect(field('memory.retention.processedDays').value).toBe('7');
      expect(field('memory.symbolInjectionEnabled').checked).toBe(true);
      expect(writes()).toEqual([]);
    });

    it('labels the section by its heading and gives it the group test id', async () => {
      await create('memory-upkeep');
      const section = byTestId('settings-section-memory-upkeep');
      const headingId = section?.getAttribute('aria-labelledby') ?? '';
      expect(
        host().querySelector(`[id="${headingId}"]`)?.textContent,
      ).toContain('Memory upkeep');
    });

    it.each(ADVANCED_SETTING_GROUPS.map((group) => group.id))(
      'renders one labelled control per descriptor for %s',
      async (groupId) => {
        await create(groupId);
        for (const key of keysOf(groupId)) {
          const input = field(key);
          expect(input).not.toBeNull();
          expect(byTestId(`advanced-setting-${key}-field`)).not.toBeNull();
          const help = input
            .getAttribute('aria-describedby')
            ?.split(' ')
            .includes(`advanced-setting-${key}-help`);
          expect(help).toBe(true);
          if (input.type === 'checkbox') {
            expect(input.getAttribute('aria-label')).toBeTruthy();
          } else {
            expect(
              host().querySelector(`label[for="advanced-setting-${key}"]`),
            ).not.toBeNull();
          }
        }
      },
    );

    it('shows a load error with Retry when a read fails, and Retry reads again', async () => {
      readFails = true;
      await create('scheduled-jobs');
      expect(
        byTestId('advanced-group-scheduled-jobs-load-error'),
      ).not.toBeNull();
      expect(field('cron.maxConcurrentJobs')).toBeNull();

      readFails = false;
      byTestId<HTMLButtonElement>(
        'advanced-group-scheduled-jobs-retry',
      )?.click();
      await settle();
      expect(byTestId('advanced-group-scheduled-jobs-load-error')).toBeNull();
      expect(field('cron.maxConcurrentJobs').value).toBe(
        String(DEFAULTS['cron.maxConcurrentJobs']),
      );
    });

    it('shows Retry after 5 s when a read never settles (host never ready), and leaves no timer behind', async () => {
      jest.useFakeTimers();
      try {
        mockRpcCall.mockImplementation(
          () => new Promise<RpcReply>(() => undefined),
        );
        fixture = TestBed.createComponent(AdvancedSettingsGroupComponent);
        fixture.componentRef.setInput('groupId', 'scheduled-jobs');
        fixture.detectChanges();
        expect(
          byTestId('advanced-group-scheduled-jobs-loading'),
        ).not.toBeNull();

        await jest.advanceTimersByTimeAsync(4_999);
        fixture.detectChanges();
        expect(byTestId('advanced-group-scheduled-jobs-retry')).toBeNull();

        await jest.advanceTimersByTimeAsync(1);
        fixture.detectChanges();
        expect(byTestId('advanced-group-scheduled-jobs-loading')).toBeNull();
        expect(byTestId('advanced-group-scheduled-jobs-retry')).not.toBeNull();
        // Retry starts a new deadline; destroying the group clears it, so it never fires afterwards.
        byTestId<HTMLButtonElement>(
          'advanced-group-scheduled-jobs-retry',
        )?.click();
        const group = fixture.componentInstance;
        expect(group['load']()).toBe('loading');
        fixture.destroy();
        await jest.advanceTimersByTimeAsync(5_000);
        expect(group['load']()).toBe('loading');
      } finally {
        jest.useRealTimers();
      }
    });

    it('a rejected read also reaches the Retry state', async () => {
      mockRpcCall.mockRejectedValueOnce(new Error('gone'));
      await create('scheduled-jobs');
      expect(byTestId('advanced-group-scheduled-jobs-retry')).not.toBeNull();
    });

    it('flags a hand-edited stored value the shared validator refuses', async () => {
      stored['memory.retention.stuckDays'] = 2;
      stored['memory.symbolInjectionEnabled'] = 'yes';
      await create('memory-upkeep');
      expect(
        byTestId('advanced-setting-memory.retention.stuckDays-stored')
          ?.textContent,
      ).toContain(
        'The saved value is not valid. Save a new value to replace it. Default: 14 days.',
      );
      expect(
        field('memory.retention.stuckDays').getAttribute('aria-describedby'),
      ).toContain('advanced-setting-memory.retention.stuckDays-stored');
      expect(
        byTestId('advanced-setting-memory.symbolInjectionEnabled-stored')
          ?.textContent,
      ).toContain('Default: on.');
      expect(
        byTestId('advanced-setting-memory.retention.batchSize-stored'),
      ).toBeNull();
    });
  });

  describe('help text', () => {
    it('keeps only the range inline and opens the full explanation on request', async () => {
      await create('memory-upkeep');
      const help = byTestId(
        'advanced-setting-memory.retention.processedDays-field',
      );
      expect(help?.textContent).toContain('1 to 365 days');
      expect(
        help?.querySelector('.ptah-field__footer')?.textContent,
      ).not.toContain('Applies on the next cleanup run.');
      const setting = ADVANCED_SETTINGS.find(
        (item) => item.key === 'memory.retention.processedDays',
      );
      const trigger = help?.querySelector<HTMLButtonElement>('button');
      expect(trigger?.getAttribute('aria-label')).toBe(
        'More about ' + setting?.label,
      );
      expect(
        help?.querySelector(
          '[id="advanced-setting-memory.retention.processedDays-help"]',
        )?.textContent,
      ).toContain(setting?.help);
      expect(help?.querySelector('button[aria-label^="About "]')).toBeNull();
      trigger?.click();
      fixture.detectChanges();
      await settle();
      expect(overlay().querySelector('[content]')?.textContent).toContain(
        setting?.help,
      );
      expect(overlay().querySelector('[content]')?.textContent).toContain(
        'Applies on the next cleanup run.',
      );
      expect(
        field('memory.retention.processedDays').getAttribute(
          'aria-describedby',
        ),
      ).toContain('advanced-setting-memory.retention.processedDays-help');
    });

    it('marks a restart key with the restart note and badge', async () => {
      await create('scheduled-jobs');
      const restart = byTestId('advanced-setting-cron.maxConcurrentJobs-field');
      expect(
        restart?.querySelector('.ptah-field__footer')?.textContent,
      ).not.toContain('Restart Ptah to apply.');
      restart?.querySelector<HTMLButtonElement>('button')?.click();
      fixture.detectChanges();
      await settle();
      expect(overlay().querySelector('[content]')?.textContent).toContain(
        'Restart Ptah to apply.',
      );
      expect(
        restart?.querySelector('[data-restart-badge]')?.textContent?.trim(),
      ).toBe('Restart');
      await create('memory-upkeep');
      expect(host().querySelector('[data-restart-badge]')).toBeNull();
    });

    it('names the next Codex agent for codex keys and right away for live keys', async () => {
      await create('codex-agents');
      expect(host().textContent).toContain('Agent behavior');
      expect(
        byTestId('advanced-setting-agentOrchestration.codexWebSearch-field')
          ?.textContent,
      ).toContain('Applies to the next Codex agent you start.');
      await create('background-queries');
      const background = byTestId(
        'advanced-setting-internalQuery.maxConcurrent-field',
      );
      background?.querySelector<HTMLButtonElement>('button')?.click();
      fixture.detectChanges();
      await settle();
      expect(overlay().querySelector('[content]')?.textContent).toContain(
        'Applies right away.',
      );
    });
  });

  describe('number fields', () => {
    it('a valid commit writes the exact key and number, then says Saved', async () => {
      await create('memory-upkeep');
      await enter('memory.retention.processedDays', '30');
      expect(writes()).toEqual([
        { key: 'memory.retention.processedDays', value: 30 },
      ]);
      expect(toastMessage()).toContain('Saved Keep processed records for.');
      expect(field('memory.retention.processedDays').value).toBe('30');
      expect(byTestId('advanced-group-memory-upkeep-status')).toBeNull();
    });

    it('the toast Undo writes the previous read-back value back', async () => {
      await create('memory-upkeep');
      const previous = stored['memory.retention.processedDays'];
      await enter('memory.retention.processedDays', '30');
      expect(lastUndo).not.toBeNull();
      await lastUndo?.();
      await settle();
      expect(writes()).toEqual([
        { key: 'memory.retention.processedDays', value: 30 },
        { key: 'memory.retention.processedDays', value: previous },
      ]);
    });

    it('accepts grouped digits', async () => {
      await create('memory-upkeep');
      await enter('memory.retention.batchSize', '1,000');
      expect(writes()).toEqual([
        { key: 'memory.retention.batchSize', value: 1_000 },
      ]);
    });

    it.each([
      ['7.5', 'Use a whole number from 1 to 365 days.'],
      ['0', 'Use a whole number from 1 to 365 days.'],
      ['366', 'Use a whole number from 1 to 365 days.'],
      ['abc', 'Enter a number.'],
      ['', 'Enter a value.'],
    ])('refuses %p inline and sends nothing', async (text, message) => {
      await create('memory-upkeep');
      await enter('memory.retention.processedDays', text);
      const input = field('memory.retention.processedDays');
      expect(
        byTestId('advanced-setting-memory.retention.processedDays-error')
          ?.textContent,
      ).toContain(message);
      expect(input.getAttribute('aria-invalid')).toBe('true');
      expect(input.getAttribute('aria-describedby')).toContain(
        'advanced-setting-memory.retention.processedDays-error',
      );
      expect(input.value).toBe(text);
      expect(writes()).toEqual([]);
    });

    it('styles and announces a client error, with aria-invalid', async () => {
      await create('memory-upkeep');
      const input = field('memory.retention.processedDays');
      expect(input.getAttribute('aria-invalid')).toBeNull();
      await enter('memory.retention.processedDays', '0');
      const error = byTestId(
        'advanced-setting-memory.retention.processedDays-error',
      );
      expect(error?.getAttribute('role')).toBe('alert');
      expect(error?.classList).toContain('text-error');
      expect(input.getAttribute('aria-invalid')).toBe('true');
    });

    it('a surviving numeric setting accepts an integer and shows its unit suffix', async () => {
      await create('context-budgets');
      const input = field('compaction.toolOutputBudgetTokens');
      expect(input.getAttribute('inputmode')).toBe('numeric');
      expect(
        input
          .closest('[data-ptah-field]')
          ?.querySelector('[ptahFieldTrailing]')
          ?.textContent?.trim(),
      ).toBe('tokens');
      expect(
        field('agentBudget.handoffContextTokens').getAttribute('inputmode'),
      ).toBe('numeric');
      for (const key of [
        'agentBudget.warnRatio',
        'agentBudget.stopWeightedTokens',
        'agentBudget.handoffContextTokens',
        'agentBudget.maxDurationMin',
      ]) {
        expect(byTestId(`advanced-setting-${key}`)).not.toBeNull();
      }
      expect(
        byTestId('advanced-setting-compaction.subagentHandoffTokens'),
      ).toBeNull();
      expect(
        byTestId('advanced-setting-compaction.subagentStopWeightedTokens'),
      ).toBeNull();
      await enter('compaction.toolOutputBudgetTokens', '3000');
      expect(writes()).toEqual([
        { key: 'compaction.toolOutputBudgetTokens', value: 3000 },
      ]);
    });

    it('an unchanged value is not written', async () => {
      await create('memory-upkeep');
      await enter('memory.retention.processedDays', '7');
      expect(writes()).toEqual([]);
    });

    it('a 0 = off value is written for a key whose minimum is 0', async () => {
      await create('scheduled-jobs');
      await enter('cron.catchupWindowMs', '0');
      expect(writes()).toEqual([{ key: 'cron.catchupWindowMs', value: 0 }]);
    });
  });

  it("'section' with its own glass card has no stacked block padding; without the card it keeps the padding", async () => {
    const FLUSH = '[[data-glass=on]_&]:py-0';
    fixture = TestBed.createComponent(AdvancedSettingsGroupComponent);
    fixture.componentRef.setInput('groupId', 'context-budgets');
    fixture.componentRef.setInput('headingStyle', 'section');
    fixture.detectChanges();
    await settle();
    const formSection = (): Element | null =>
      host().querySelector('ptah-form-section');
    const inner = (): Element | null =>
      host().querySelector('ptah-form-section > section');
    expect(
      host().querySelector('section')?.getAttribute('data-glass-surface'),
    ).toBe('content');
    expect(inner()?.classList.contains(FLUSH)).toBe(true);
    fixture.componentRef.setInput('contentSurface', false);
    fixture.detectChanges();
    expect(inner()?.classList.contains(FLUSH)).toBe(false);
    // The host classes of the form section stay.
    expect(formSection()?.classList.contains('block')).toBe(true);
  });

  describe('rowLayout', () => {
    const controls = (): HTMLElement[] =>
      Array.from(
        host().querySelectorAll<HTMLElement>(
          'ptah-setting-row [data-ptah-setting-control]',
        ),
      );
    const rows = (): HTMLElement[] =>
      Array.from(host().querySelectorAll<HTMLElement>('ptah-setting-row'));
    const TRIM = ['first:[&>div]:pt-0', 'last:[&>div]:pb-0'];

    it("default renders today's rows: no right-edge alignment and no trimmed padding", async () => {
      await create('codex-agents');
      expect(rows().length).toBeGreaterThan(0);
      expect(
        controls().some((control) => control.classList.contains('justify-end')),
      ).toBe(false);
      expect(
        rows().some((row) => TRIM.some((name) => row.classList.contains(name))),
      ).toBe(false);
    });

    it("'aligned' puts each switch at the right edge and trims the row padding", async () => {
      fixture = TestBed.createComponent(AdvancedSettingsGroupComponent);
      fixture.componentRef.setInput('groupId', 'codex-agents');
      fixture.componentRef.setInput('rowLayout', 'aligned');
      fixture.detectChanges();
      await settle();
      expect(rows().length).toBeGreaterThan(0);
      expect(
        controls().every((control) =>
          control.classList.contains('justify-end'),
        ),
      ).toBe(true);
      expect(
        rows().every((row) =>
          TRIM.every((name) => row.classList.contains(name)),
        ),
      ).toBe(true);
    });
  });

  describe('toggles', () => {
    it('writes a boolean and shows the read-back value', async () => {
      await create('codex-agents');
      const box = field('agentOrchestration.codexWebSearch');
      box.checked = false;
      box.dispatchEvent(new Event('change'));
      await settle();
      expect(writes()).toEqual([
        { key: 'agentOrchestration.codexWebSearch', value: false },
      ]);
      expect(box.checked).toBe(false);
      expect(toastMessage()).toContain('Saved Codex web search.');
    });

    it('the text beside the toggle follows the read-back value', async () => {
      await create('codex-agents');
      const state = (): string | undefined =>
        byTestId(
          'advanced-setting-agentOrchestration.codexWebSearch-state',
        )?.textContent?.trim();
      expect(state()).toBe('Enabled');
      const box = field('agentOrchestration.codexWebSearch');
      box.checked = false;
      box.dispatchEvent(new Event('change'));
      await settle();
      expect(state()).toBe('Disabled');
    });

    it('the text stays at the saved value when the write fails', async () => {
      writeReply = async () => {
        throw new Error('gone');
      };
      await create('workspace-harness');
      const box = field('harness.manageGitignore');
      box.checked = false;
      box.dispatchEvent(new Event('change'));
      await settle();
      expect(
        byTestId(
          'advanced-setting-harness.manageGitignore-state',
        )?.textContent?.trim(),
      ).toBe('Enabled');
    });

    it('a transport failure leaves the box at the saved value', async () => {
      writeReply = async () => {
        throw new Error('gone');
      };
      await create('workspace-harness');
      const box = field('harness.manageGitignore');
      box.checked = false;
      box.dispatchEvent(new Event('change'));
      await settle();
      expect(box.checked).toBe(true);
      expect(toastMessage()).toContain(
        'Could not save Manage .gitignore. The saved setting is unchanged.',
      );
    });
  });

  describe('failed write', () => {
    it('never shows host error text: the field and status show the fixed message, the saved value and typed text stay', async () => {
      const SENTINEL =
        'SENTINEL-SECRET-7f3a at /home/someone/.ptah/settings.json';
      writeReply = async () => ({
        success: true,
        data: { success: false, error: SENTINEL },
      });
      await create('scheduled-jobs');
      await enter('cron.maxConcurrentJobs', '8');
      const label = ADVANCED_SETTINGS.find(
        (setting) => setting.key === 'cron.maxConcurrentJobs',
      )?.label;
      const fixed = `Could not save ${label}. The saved setting is unchanged.`;
      expect(host().textContent).not.toContain('SENTINEL-SECRET-7f3a');
      expect(host().innerHTML).not.toContain('SENTINEL-SECRET-7f3a');
      expect(
        byTestId('advanced-setting-cron.maxConcurrentJobs-error')?.textContent,
      ).toContain(fixed);
      expect(toastMessage()).toContain(fixed);
      expect(field('cron.maxConcurrentJobs').value).toBe('8');
      expect(stored['cron.maxConcurrentJobs']).toBe(
        DEFAULTS['cron.maxConcurrentJobs'],
      );
    });

    it('bounds each write with a 5 s timeout', async () => {
      await create('scheduled-jobs');
      await enter('cron.maxConcurrentJobs', '8');
      const timeouts = mockRpcCall.mock.calls
        .filter((call) => call[1] === 'settings:set')
        .map((call) => call[3]);
      expect(timeouts).toEqual([5_000]);
    });

    it('a timed-out write frees the group and says the save is unconfirmed', async () => {
      writeReply = async () => ({
        success: false,
        error: 'RPC timeout: settings:set',
      });
      await create('scheduled-jobs');
      await enter('cron.maxConcurrentJobs', '8');
      const label = ADVANCED_SETTINGS.find(
        (setting) => setting.key === 'cron.maxConcurrentJobs',
      )?.label;
      expect(
        byTestId('advanced-setting-cron.maxConcurrentJobs-error')?.textContent,
      ).toContain(
        `Could not confirm saving ${label}. Reopen settings to see the saved value.`,
      );
      expect(
        field('cron.maxConcurrentJobs').getAttribute('aria-disabled'),
      ).toBeNull();

      // Not busy: the next edit is written.
      writeReply = async () => ({ success: true, data: { success: true } });
      await enter('cron.maxConcurrentJobs', '9');
      expect(writes()).toEqual([
        { key: 'cron.maxConcurrentJobs', value: 8 },
        { key: 'cron.maxConcurrentJobs', value: 9 },
      ]);
      expect(
        byTestId('advanced-setting-cron.maxConcurrentJobs-error'),
      ).toBeNull();
    });

    it('keeps every control busy while a write is in flight', async () => {
      let release: (reply: RpcReply) => void = () => undefined;
      writeReply = () =>
        new Promise<RpcReply>((resolve) => {
          release = resolve;
        });
      await create('memory-upkeep');
      const input = field('memory.retention.processedDays');
      input.value = '30';
      input.dispatchEvent(new Event('input'));
      input.dispatchEvent(new Event('change'));
      fixture.detectChanges();
      for (const key of keysOf('memory-upkeep')) {
        expect(field(key).getAttribute('aria-disabled')).toBe('true');
      }
      release({ success: true, data: { success: true } });
      await settle();
      expect(
        field('memory.retention.stuckDays').getAttribute('aria-disabled'),
      ).toBeNull();
    });
  });

  describe('on a paired phone', () => {
    beforeEach(() => {
      jest
        .spyOn(TestBed.inject(VSCodeService), 'isAvailableRemotely')
        .mockImplementation((method) => method !== 'settings:set');
    });

    it.each<AdvancedSettingGroupId>([
      'context-budgets',
      'background-queries',
      'memory-upkeep',
      'scheduled-jobs',
      'workspace-harness',
    ])('shows one notice for %s and sends no read', async (groupId) => {
      await create(groupId);
      expect(mockRpcCall).not.toHaveBeenCalled();
      expect(
        host().querySelectorAll('[data-desktop-only-notice]'),
      ).toHaveLength(1);
      expect(host().textContent).toContain(
        'See and change this in the desktop app.',
      );
      expect(host().querySelector('input, ptah-alert')).toBeNull();
      expect(host().textContent).not.toContain('Retry');
    });

    it('reads the canvas limit, disables it, and writes nothing', async () => {
      const [key] = keysOf('canvas');
      stored[key] = 7;
      await create('canvas');

      expect(reads().map((read) => read.key)).toEqual([key]);
      expect(field(key).value).toBe('7');
      expect(field(key).disabled).toBe(true);
      const notice = host().querySelector('[data-desktop-only-notice]');
      expect(field(key).getAttribute('aria-describedby')?.split(' ')).toContain(
        notice?.id,
      );
      await enter(key, '9');
      expect(writes()).toEqual([]);
    });
  });

  it('shows no desktop-only notice on the desktop and keeps the canvas limit enabled', async () => {
    // A phone may read one key, so the canvas group must hold only that key.
    expect(keysOf('canvas')).toEqual(['canvas.maxRunningSessions']);
    await create('canvas');
    expect(host().querySelector('[data-desktop-only-notice]')).toBeNull();
    expect(field('canvas.maxRunningSessions').disabled).toBe(false);
  });
});
