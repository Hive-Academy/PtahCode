import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  ClaudeRpcService,
  ProvidersSettingsStateService,
  VSCodeService,
} from '@ptah-extension/core';
import { rpcError, rpcSuccess } from '@ptah-extension/core/testing';
import {
  DEFAULT_BENCHMARK_SOURCES,
  type BenchmarkSourceSummary,
  type SourceRegistry,
} from '@ptah-extension/shared';
import {
  MAX_LOCAL_SOURCES,
  MAX_SOURCE_DOCUMENT_BYTES,
  MAX_SOURCE_ROWS,
} from '@ptah-extension/shared/schemas';
import { SettingsSaveFeedbackService } from '../feedback/settings-save-feedback.service';
import { BenchmarkSourcesComponent } from './benchmark-sources.component';
import { DecisionMatrixDashboardStore } from './decision-matrix-dashboard.store';

const row = {
  board: 'Docs board',
  revision: '1',
  reference: 'https://example.org/private',
  row: 'a',
  licenseId: 'MIT',
  asOf: '2024-02-29',
  fetchedAt: '2024-03-01',
  modelId: 'private-model',
  effort: 'unspecified',
  taskKind: 'docs',
  rank: 1,
  population: 2,
  tags: ['writing'],
};
const sample = {
  schemaVersion: 1,
  name: 'Local eval',
  rows: [row, { ...row, row: 'b', asOf: '2024-02-28' }],
};
const local = {
  id: 'local',
  kind: 'local',
  enabled: false,
  weight: 2,
  document: sample,
};
const packaged = DEFAULT_BENCHMARK_SOURCES.sources[0];

describe('BenchmarkSourcesComponent', () => {
  let fixture: ComponentFixture<BenchmarkSourcesComponent>;
  let feedback: SettingsSaveFeedbackService;
  let stored: unknown;
  let refusal: boolean;
  let readFails: boolean;
  let failReadBack: boolean;
  let timeout: boolean;
  let concurrentWrite: unknown;
  let timeoutResult: boolean;
  const summaries = signal<readonly BenchmarkSourceSummary[] | undefined>(
    undefined,
  );
  const refresh = jest.fn();
  const call = jest.fn(
    async (method: string, params: { key: string; value?: SourceRegistry }) => {
      if (params.key !== 'agentOrchestration.benchmarkSources')
        throw new Error('Unexpected key');
      if (method === 'settings:get')
        return readFails
          ? rpcError('offline')
          : rpcSuccess({ success: true, value: stored });
      if (method !== 'settings:set') throw new Error('Unexpected method');
      if (refusal)
        return rpcSuccess({
          success: false,
          error:
            'Invalid agentOrchestration.benchmarkSources.sources[2].document.rows (row 2).rank',
        });
      if (concurrentWrite) {
        stored = concurrentWrite;
        return rpcSuccess({
          success: false,
          error: 'Benchmark sources changed',
        });
      }
      stored = params.value;
      if (failReadBack) readFails = true;
      if (timeoutResult) return rpcError('RPC timeout: settings:set');
      if (timeout) throw new Error('No reply');
      return rpcSuccess({ success: true });
    },
  );

  const root = (): HTMLElement => fixture.nativeElement as HTMLElement;
  function input(type: string): HTMLInputElement {
    const element = root().querySelector<HTMLInputElement>(
      'input[type=' + type + ']',
    );
    if (!element) throw new Error('Missing ' + type);
    return element;
  }
  function click(label: string): void {
    const button = Array.from(root().querySelectorAll('button')).find(
      (el) => el.textContent?.trim() === label,
    );
    if (!button) throw new Error('Missing ' + label);
    button.click();
  }
  async function settle() {
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
  }
  async function pick(text: string, size = text.length) {
    const file = { size, text: jest.fn(async () => text) };
    Object.defineProperty(input('file'), 'files', {
      value: [file],
      configurable: true,
    });
    input('file').dispatchEvent(new Event('change'));
    await settle();
    return file;
  }

  beforeEach(() => {
    stored = undefined;
    concurrentWrite = undefined;
    failReadBack = false;
    refusal = readFails = timeout = timeoutResult = false;
    refresh.mockClear();
    call.mockClear();
    summaries.set(undefined);
    TestBed.configureTestingModule({
      imports: [BenchmarkSourcesComponent],
      providers: [
        SettingsSaveFeedbackService,
        { provide: ClaudeRpcService, useValue: { call } },
        {
          provide: ProvidersSettingsStateService,
          useValue: { commit: signal({ status: 'idle' }) },
        },
        {
          provide: DecisionMatrixDashboardStore,
          useValue: {
            sourceSummaries: summaries,
            ratings: signal({}),
            refresh,
          },
        },
      ],
    });
    feedback = TestBed.inject(SettingsSaveFeedbackService);
    fixture = TestBed.createComponent(BenchmarkSourcesComponent);
  });

  it('keeps packaged controls available without summaries and responds to snapshot status', async () => {
    await settle();
    expect(root().textContent).toContain('Status unavailable');
    expect(root().textContent).not.toContain('Remove');
    summaries.set([
      {
        ...packaged,
        kind: 'packaged',
        id: 'ptah',
        name: 'Ptah',
        rowCount: 4,
        coverage: { modelCount: 3, taskKinds: ['docs'] },
        stale: true,
        unmatchedCount: 2,
        overrideActive: true,
        asOfMin: '2023-01-01',
        asOfMax: '2024-01-01',
      },
    ]);
    fixture.detectChanges();
    for (const text of [
      '3 models',
      'docs',
      '2023-01-01 to 2024-01-01',
      'Stale',
      'Unmatched: 2',
      'override is active',
    ])
      expect(root().textContent).toContain(text);
  });

  it('previews locally then confirms an add and Undo by read-back', async () => {
    await settle();
    click('Import JSON');
    await pick(JSON.stringify(sample));
    expect(document.activeElement?.id).toBe('benchmark-preview');
    for (const text of [
      'Local eval',
      'Docs board',
      '2024-02-28 to 2024-02-29',
      'Add source',
    ])
      expect(root().textContent).toContain(text);
    expect(root().textContent).not.toContain('private');
    expect(call).toHaveBeenCalledTimes(1);
    click('Add source');
    await settle();
    expect(call.mock.calls.map(([method]) => method)).toEqual([
      'settings:get',
      'settings:get',
      'settings:set',
      'settings:get',
    ]);
    expect(root().textContent).toContain('1 of ' + MAX_LOCAL_SOURCES);
    expect(document.activeElement?.id).toMatch(/^toggle-/);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(feedback.toast()?.canUndo).toBe(true);
    await feedback.undo();
    await settle();
    expect(stored).toEqual(DEFAULT_BENCHMARK_SOURCES);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('reports row numbers and fields without exposing invalid data or parser excerpts', async () => {
    await settle();
    await pick(
      JSON.stringify({
        ...sample,
        rows: [row, { ...row, rank: 'private-value' }],
      }),
    );
    const error = root().querySelector('[role=alert]');
    expect(error?.textContent).toContain('Row 2');
    expect(error?.textContent).toContain('rank');
    expect(root().textContent).not.toContain('private');
    await pick('private-invalid-json');
    expect(root().textContent).toContain('valid JSON');
    expect(root().textContent).not.toContain('private');
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('rejects oversized files before reading and enforces row limits', async () => {
    await settle();
    const file = await pick('', MAX_SOURCE_DOCUMENT_BYTES + 1);
    expect(file.text).not.toHaveBeenCalled();
    expect(root().textContent).toContain('too large');
    await pick(
      JSON.stringify({
        ...sample,
        rows: Array(MAX_SOURCE_ROWS + 1).fill(null),
      }),
    );
    expect(root().textContent).toContain(MAX_SOURCE_ROWS + ' rows');
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('shows the safe row field when a clock change invalidates a save', async () => {
    stored = { version: 1, sources: [packaged, local] };
    await settle();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.parse(row.asOf));
    try {
      input('checkbox').click();
      await settle();
      expect(root().textContent).toContain('Row 1, invalid field "fetchedAt".');
      expect(root().textContent).not.toContain('1 MiB');
      expect(call).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
    }
  });

  it('preserves sources added before save and edited before Undo', async () => {
    await settle();
    const base = { version: 1, sources: [packaged, local] };
    stored = base;
    input('checkbox').click();
    await settle();
    const disabled = { ...packaged, enabled: false };
    expect(call).toHaveBeenCalledWith(
      'settings:set',
      expect.objectContaining({ benchmarkBase: base }),
      expect.anything(),
    );
    expect(stored).toEqual({ version: 1, sources: [disabled, local] });
    const edited = { ...local, weight: 3 };
    stored = { version: 1, sources: [disabled, edited] };
    await feedback.undo();
    await settle();
    expect(stored).toEqual({ version: 1, sources: [packaged, edited] });
  });

  it('reloads after a concurrent write between read and set', async () => {
    await settle();
    concurrentWrite = { version: 1, sources: [packaged, local] };
    input('checkbox').click();
    await settle();
    expect(root().textContent).toContain('Local eval');
    expect(input('checkbox').checked).toBe(true);
    expect(feedback.toast()?.canUndo).toBe(false);
  });

  it('rejects a stale edit to the same source without writing', async () => {
    await settle();
    stored = { version: 1, sources: [{ ...packaged, weight: 2 }] };
    input('checkbox').click();
    await settle();
    expect(input('number').value).toBe('2');
    expect(input('checkbox').checked).toBe(true);
    expect(call.mock.calls.map(([method]) => method)).toEqual([
      'settings:get',
      'settings:get',
    ]);
    expect(feedback.toast()?.canUndo).toBe(false);
  });

  it('does not offer Undo for an explicitly refused matching write', async () => {
    await settle();
    concurrentWrite = {
      version: 1,
      sources: [{ ...packaged, enabled: false }],
    };
    input('checkbox').click();
    await settle();
    expect(input('checkbox').checked).toBe(false);
    expect(feedback.toast()?.canUndo).toBe(false);
  });

  it('confirms a resolved RPC timeout by read-back and offers Undo', async () => {
    await settle();
    timeoutResult = true;
    input('checkbox').click();
    await settle();
    expect(input('checkbox').checked).toBe(false);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(feedback.toast()?.canUndo).toBe(true);
  });

  it('keeps the previous display and refuses Undo on rejection', async () => {
    await settle();
    refusal = true;
    input('checkbox').click();
    await settle();
    expect(input('checkbox').checked).toBe(true);
    expect(call).toHaveBeenCalledTimes(4);
    expect(feedback.toast()).toMatchObject({
      tone: 'alert',
      canUndo: false,
      message: expect.stringContaining('unchanged'),
    });
    expect(feedback.toast()?.message).toContain('Row 2');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('distinguishes failed read-back and reloads before further edits', async () => {
    await settle();
    failReadBack = true;
    input('checkbox').click();
    await settle();
    expect(root().textContent).toContain('Could not confirm');
    expect(input('checkbox').checked).toBe(true);
    expect(refresh).not.toHaveBeenCalled();
    readFails = false;
    click('Reload sources');
    await settle();
    expect(root().textContent).toContain('All sources are disabled');
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('validates weight, reverts with Escape and accepts a matching read after timeout', async () => {
    await settle();
    const field = input('number');
    field.value = '0';
    field.dispatchEvent(new Event('blur'));
    fixture.detectChanges();
    expect(field.getAttribute('aria-invalid')).toBe('true');
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(field.value).toBe('1');
    field.value = '1.0';
    field.dispatchEvent(new Event('blur'));
    expect(call).toHaveBeenCalledTimes(1);
    timeout = true;
    field.value = '1.5';
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await settle();
    expect(field.value).toBe('1.5');
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('keeps Weight in place and restores focus after cancelling removal', async () => {
    stored = { version: 1, sources: [packaged, local] };
    await settle();
    const weight = root().querySelector('#benchmark-weight-local');
    click('Remove');
    await settle();
    const confirm = root().querySelector('.source-row > ptah-inline-confirm');
    expect(confirm).not.toBeNull();
    expect(root().querySelector('#benchmark-weight-local')).toBe(weight);
    expect(root().querySelector('#reimport-local, #remove-local')).toBeNull();
    expect(document.activeElement?.textContent?.trim()).toBe('Cancel');
    click('Cancel');
    await settle();
    expect(document.activeElement?.id).toBe('remove-local');
    expect(root().querySelector('#reimport-local')).not.toBeNull();
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('preserves controls on reimport then requires confirmation for removal', async () => {
    stored = { version: 1, sources: [packaged, local] };
    await settle();
    click('Reimport');
    const updated = { ...sample, name: 'Updated' };
    await pick(JSON.stringify(updated));
    click('Replace source');
    await settle();
    expect(stored).toEqual({
      version: 1,
      sources: [packaged, { ...local, document: updated }],
    });
    click('Remove');
    fixture.detectChanges();
    expect(root().textContent).toContain('Remove Updated?');
    click('Remove');
    await settle();
    expect(stored).toEqual(DEFAULT_BENCHMARK_SOURCES);
    expect(document.activeElement?.id).toBe('toggle-ptah');
  });

  it('blocks a ninth local source but keeps reimport available', async () => {
    const locals = Array.from({ length: MAX_LOCAL_SOURCES }, (_, i) => ({
      ...local,
      id: 'local-' + i,
    }));
    stored = { version: 1, sources: [packaged, ...locals] };
    await settle();
    expect(
      root().querySelector<HTMLButtonElement>('#benchmark-import')?.disabled,
    ).toBe(true);
    expect(root().textContent).toContain('limit reached');
    click('Reimport');
    await pick(JSON.stringify({ ...sample, name: 'Replacement' }));
    expect(root().textContent).toContain('Replace source');
    root()
      .querySelector('#benchmark-preview')
      ?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    await settle();
    expect(document.activeElement?.id).toBe('reimport-local-0');
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('rejects an otherwise valid import that exceeds the total registry budget', async () => {
    const rows = [];
    const large = {
      ...row,
      reference: 'https://example.org/' + 'a'.repeat(450),
    };
    const size = Math.floor(
      (MAX_SOURCE_DOCUMENT_BYTES - 1024) / (JSON.stringify(large).length + 1),
    );
    for (let i = 0; i < size; i++) rows.push(large);
    const doc = { ...sample, rows };
    const locals = Array.from({ length: 4 }, (_, i) => ({
      ...local,
      id: 'large-' + i,
      document: doc,
    }));
    stored = { version: 1, sources: [packaged, ...locals] };
    await settle();
    await pick(JSON.stringify(doc));
    expect(root().textContent).toContain('total limit');
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('does not replace the previous list or discard the preview after a refused add', async () => {
    await settle();
    refusal = true;
    await pick(JSON.stringify(sample));
    click('Add source');
    await settle();
    expect(root().textContent).toContain('Add source');
    expect(root().textContent).toContain('No local sources imported yet');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('offers retry instead of overwriting a malformed registry', async () => {
    stored = { version: 1, sources: [] };
    await settle();
    expect(root().textContent).toContain('could not be read');
    stored = DEFAULT_BENCHMARK_SOURCES;
    click('Retry');
    await settle();
    expect(input('checkbox').checked).toBe(true);
    expect(call.mock.calls.map(([method]) => method)).toEqual([
      'settings:get',
      'settings:get',
    ]);
  });

  it('shows one notice on a paired phone, with no read, no import and no error', async () => {
    fixture?.destroy();
    call.mockClear();
    jest
      .spyOn(TestBed.inject(VSCodeService), 'isAvailableRemotely')
      .mockImplementation((method) => method !== 'settings:set');
    fixture = TestBed.createComponent(BenchmarkSourcesComponent);
    await settle();

    expect(call).not.toHaveBeenCalled();
    expect(
      root().querySelectorAll('[data-testid="benchmark-sources-desktop-only"]'),
    ).toHaveLength(1);
    expect(root().querySelector('#benchmark-import')).toBeNull();
    // The picker stays in the DOM for the source rows; it is hidden and nothing opens it here.
    expect(
      root().querySelector<HTMLInputElement>('input[type=file]')?.hidden,
    ).toBe(true);
    expect(root().textContent).not.toContain('Import JSON');
    expect(root().textContent).not.toContain('Retry');
    expect(root().querySelector('ptah-alert[tone="error"]')).toBeNull();
  });

  it('shows no notice on the desktop', async () => {
    await settle();
    expect(
      root().querySelector('[data-testid="benchmark-sources-desktop-only"]'),
    ).toBeNull();
    expect(root().textContent).toContain('Import JSON');
  });
});
