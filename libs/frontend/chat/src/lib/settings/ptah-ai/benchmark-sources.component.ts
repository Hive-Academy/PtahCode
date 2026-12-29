import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  signal,
  type OnInit,
} from '@angular/core';
import {
  LucideAngularModule,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-angular';
import { ClaudeRpcService, VSCodeService } from '@ptah-extension/core';
import {
  DEFAULT_BENCHMARK_SOURCES,
  type SourceDocument,
  type SourceEntry,
  type SourceRegistry,
} from '@ptah-extension/shared';
import {
  MAX_LOCAL_SOURCES,
  MAX_SOURCE_DOCUMENT_BYTES,
  MAX_SOURCE_REGISTRY_BYTES,
  MAX_SOURCE_ROWS,
  parseSourceDocument,
  SourceDocumentSchema,
  SourceEntrySchema,
  SourceRegistrySchema,
} from '@ptah-extension/shared/schemas';
import {
  PtahAlertComponent,
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahIconButtonDirective,
  PtahInlineConfirmComponent,
  PtahInputDirective,
  PtahSkeletonComponent,
  PtahToggleDirective,
} from '@ptah-extension/ui';
import { SettingsBusyDisabledDirective } from '../feedback/busy-disabled.directive';
import {
  SettingsSaveFeedbackService,
  type SettingsGenericWriteResult,
} from '../feedback/settings-save-feedback.service';
import { DesktopOnlyNoticeComponent } from '../shared/desktop-only-notice.component';
import { DecisionMatrixDashboardStore } from './decision-matrix-dashboard.store';

const key = 'agentOrchestration.benchmarkSources';
const timeout = 5_000;
const weightSchema = SourceEntrySchema.options[0].shape.weight;
const oversized =
  'File is too large. Choose a JSON file up to ' +
  MAX_SOURCE_DOCUMENT_BYTES / 1024 +
  ' KiB.';
const unreadable = 'Could not read this file as valid JSON.';
const totalLimit =
  'This change would exceed the ' +
  MAX_SOURCE_REGISTRY_BYTES / 1024 / 1024 +
  ' MiB total limit for benchmark sources. Remove or shrink a source and try again.';
type Local = Extract<SourceEntry, { kind: 'local' }>;
type Selection = { target: Local | null; document: SourceDocument; id: string };

function dates(first?: string | null, last?: string | null): string {
  if (!first || !last) return 'None';
  return first === last ? first : first + ' to ' + last;
}

function coverage({ rows }: SourceDocument) {
  const boards = [...new Set(rows.map((row) => row.board))];
  const times = rows
    .map((row) => row.asOf)
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  return {
    range: dates(times[0], times.at(-1)),
    boardCount: boards.length,
    boards:
      boards.slice(0, 5).join(', ') +
      (boards.length > 5 ? ' and ' + (boards.length - 5) + ' more' : ''),
    models: new Set(rows.map((row) => row.modelId)).size,
    tasks: [...new Set(rows.map((row) => row.taskKind))].join(', '),
  };
}

// Only strict schema paths are suitable for display. Never interpolate issue messages or keys.
function issueText(path: readonly PropertyKey[]): string {
  const index = path.indexOf('rows');
  const row = path[index + 1];
  if (index >= 0 && typeof row === 'number') {
    const field = path[index + 2];
    return (
      'Row ' +
      (row + 1) +
      (field
        ? ', invalid field "' + String(field) + '".'
        : ' is invalid or conflicts with another row.')
    );
  }
  return 'Invalid ' + String(path.at(-1) ?? 'document') + '.';
}

function readDocument(text: string): SourceDocument | string[] {
  try {
    return parseSourceDocument(text);
  } catch {
    // The shared parser reports only the first path. Collect up to five for the preview.
    if (new TextEncoder().encode(text).length > MAX_SOURCE_DOCUMENT_BYTES)
      return [oversized];
    try {
      const result = SourceDocumentSchema.safeParse(JSON.parse(text));
      if (!result.success) {
        const issues = result.error.issues;
        const messages = issues
          .slice(0, 5)
          .map((issue) =>
            issue.path[0] === 'rows' && issue.path.length === 1
              ? 'Expected an array of up to ' + MAX_SOURCE_ROWS + ' rows.'
              : issueText(issue.path),
          );
        if (issues.length > 5)
          messages.push('and ' + (issues.length - 5) + ' more errors.');
        return messages;
      }
    } catch {
      return [unreadable];
    }
    return [unreadable];
  }
}

function validateRegistry(candidate: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(candidate)).length;
  if (bytes > MAX_SOURCE_REGISTRY_BYTES) return { error: totalLimit };
  const parsed = SourceRegistrySchema.safeParse(candidate);
  if (!parsed.success) return { error: issueText(parsed.error.issues[0].path) };
  return { data: parsed.data, bytes };
}

function buildPreview(
  { target, document, id }: Selection,
  sources: readonly SourceEntry[],
) {
  const entry: Local = {
    kind: 'local',
    id,
    enabled: true,
    weight: 1,
    document,
  };
  const next = target
    ? sources.map((source) =>
        source.id === id ? { ...source, document } : source,
      )
    : [...sources, entry];
  const parsed = validateRegistry({ version: 1, sources: next });
  if (!parsed.data) return { errors: [parsed.error] };
  return {
    data: {
      target,
      document,
      id,
      registry: parsed.data,
      used: Math.ceil(parsed.bytes / 1024),
      ...coverage(document),
    },
  };
}

@Component({
  selector: 'ptah-benchmark-sources',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DesktopOnlyNoticeComponent,
    LucideAngularModule,
    PtahAlertComponent,
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahIconButtonDirective,
    PtahInlineConfirmComponent,
    PtahInputDirective,
    PtahSkeletonComponent,
    PtahToggleDirective,
    SettingsBusyDisabledDirective,
  ],
  templateUrl: './benchmark-sources.component.html',
  styleUrl: './benchmark-sources.component.css',
})
export class BenchmarkSourcesComponent implements OnInit {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly feedback = inject(SettingsSaveFeedbackService);
  private readonly store = inject(DecisionMatrixDashboardStore);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly vscode = inject(VSCodeService);
  /** A paired phone can neither read nor write the stored sources. */
  protected readonly canChange = computed(() =>
    this.vscode.isAvailableRemotely('settings:set'),
  );
  private readonly registry = signal<SourceRegistry | null>(null);
  private readonly selection = signal<Selection | null>(null);
  private readonly fileErrors = signal<string[]>([]);
  protected readonly reading = signal(false);
  private pickerTarget: Local | null = null;
  private target: Local | null = null;
  private readonly pending = signal<SourceRegistry | 'refused' | null>(null);

  protected readonly icons = { Upload, RefreshCw, Trash2, X };
  protected readonly limit = MAX_LOCAL_SOURCES;
  protected readonly maxKiB = MAX_SOURCE_REGISTRY_BYTES / 1024;
  protected readonly min = weightSchema.minValue;
  protected readonly max = weightSchema.maxValue;
  protected readonly applying = signal(false);
  protected readonly loading = signal(true);
  protected readonly confirmId = signal<string | null>(null);
  protected readonly invalid = signal(new Set<string>());
  protected readonly live = signal('');
  protected readonly unconfirmed = computed(() => !!this.pending());
  protected readonly busy = computed(
    () => this.loading() || this.reading() || this.feedback.saving(),
  );
  protected readonly locked = computed(() => this.busy() || this.unconfirmed());
  protected readonly ready = computed(() => !!this.registry());
  protected readonly count = computed(
    () => (this.registry()?.sources.length ?? 1) - 1,
  );
  protected readonly override = computed(() =>
    this.store.sourceSummaries()?.some((s) => s.overrideActive),
  );
  protected readonly total = computed(() =>
    this.registry()?.sources.reduce(
      (n, s) => n + (s.enabled ? s.weight : 0),
      0,
    ),
  );
  protected readonly rows = computed(() => {
    const summaries = this.store.sourceSummaries();
    return (
      this.registry()?.sources.map((entry) => {
        const summary = summaries?.find(
          (s) => s.id === entry.id && s.kind === entry.kind,
        );
        const local = entry.kind === 'local' ? coverage(entry.document) : null;
        return {
          entry,
          summary,
          local,
          name: entry.kind === 'local' ? entry.document.name : 'Ptah',
          share: entry.enabled
            ? Math.round((100 * entry.weight) / (this.total() || 1))
            : null,
          size:
            summary?.rowCount ??
            (entry.kind === 'local' ? entry.document.rows.length : null),
          models: summary?.coverage.modelCount ?? local?.models,
          tasks: summary?.coverage.taskKinds.join(', ') ?? local?.tasks,
          range: summary
            ? dates(summary.asOfMin, summary.asOfMax)
            : local?.range,
          loading: this.store.ratings() === 'loading',
        };
      }) ?? []
    );
  });
  private readonly candidate = computed(() => {
    const selection = this.selection();
    return selection && buildPreview(selection, this.registry()?.sources ?? []);
  });
  protected readonly preview = computed(() => this.candidate()?.data);
  protected readonly errors = computed(
    () => this.candidate()?.errors ?? this.fileErrors(),
  );

  ngOnInit(): void {
    void this.reload();
  }

  protected async reload(): Promise<void> {
    if (!this.canChange()) {
      this.loading.set(false);
      return;
    }
    this.loading.set(true);
    const stored = await this.read();
    if (stored) {
      const pending = this.pending();
      this.registry.set(stored);
      this.pending.set(null);
      this.confirmId.set(null);
      if (pending) this.focus('toggle-ptah');
      this.clearImport();
      if (
        pending &&
        pending !== 'refused' &&
        JSON.stringify(pending) === JSON.stringify(stored)
      )
        this.store.refresh();
    } else if (this.pending()) {
      this.live.set(
        'Benchmark sources could not be read. Try reloading again.',
      );
    }
    this.loading.set(false);
  }

  protected choose(input: HTMLInputElement, target: Local | null = null): void {
    this.pickerTarget = target;
    input.value = '';
    input.click();
  }

  protected async selectFile(file?: File): Promise<void> {
    if (!file || this.locked()) return;
    this.reading.set(true);
    this.target = this.pickerTarget;
    this.confirmId.set(null);
    this.clearImport();
    try {
      const document =
        file.size > MAX_SOURCE_DOCUMENT_BYTES
          ? [oversized]
          : readDocument(await file.text());
      if (Array.isArray(document)) this.fileErrors.set(document);
      else {
        this.selection.set({
          target: this.target,
          document,
          id:
            this.target?.id ??
            crypto.getRandomValues(new Uint32Array(4)).join('-'),
        });
        if (this.preview())
          this.live.set(
            'Import preview ready. ' + document.rows.length + ' rows.',
          );
      }
    } catch {
      this.fileErrors.set([unreadable]);
    } finally {
      this.reading.set(false);
      this.focus('benchmark-preview');
    }
  }

  protected retry(input: HTMLInputElement): void {
    this.choose(input, this.target);
  }

  protected dismiss(): void {
    if (this.busy()) return;
    this.clearImport();
    this.live.set('Import dismissed.');
    this.focus(this.target ? 'reimport-' + this.target.id : 'benchmark-import');
  }

  private clearImport(): void {
    this.selection.set(null);
    this.fileErrors.set([]);
    this.live.set('');
  }

  private focus(id: string): void {
    afterNextRender(
      () =>
        this.host.nativeElement
          .querySelector<HTMLElement>('[id="' + id + '"]')
          ?.focus(),
      { injector: this.injector },
    );
  }

  protected toggle(entry: SourceEntry, input: HTMLInputElement): void {
    input.checked = entry.enabled;
    this.update({ ...entry, enabled: !entry.enabled });
  }

  protected resetWeight(entry: SourceEntry, input: HTMLInputElement): void {
    input.value = String(entry.weight);
    this.invalid.update((ids) => {
      const next = new Set(ids);
      next.delete(entry.id);
      return next;
    });
  }

  protected commitWeight(entry: SourceEntry, input: HTMLInputElement): void {
    const weight = input.valueAsNumber;
    if (!weightSchema.safeParse(weight).success) {
      this.invalid.update((ids) => new Set(ids).add(entry.id));
      return;
    }
    this.resetWeight(entry, input);
    if (weight !== entry.weight) this.update({ ...entry, weight });
  }

  private update(entry: SourceEntry): void {
    const current = this.registry();
    if (!current) return;
    void this.save(entry.id, {
      ...current,
      sources: current.sources.map((s) => (s.id === entry.id ? entry : s)),
    });
  }

  protected cancelRemove(id: string): void {
    this.confirmId.set(null);
    this.focus('remove-' + id);
  }

  protected async remove(entry: Local): Promise<void> {
    const current = this.registry();
    if (!current) return;
    const index = current.sources.findIndex((s) => s.id === entry.id);
    const sources = current.sources.filter((s) => s.id !== entry.id);
    if (await this.save(entry.id, { ...current, sources })) {
      this.focus('toggle-' + (sources[index] ?? sources[index - 1]).id);
    }
  }

  protected async apply(): Promise<void> {
    const preview = this.preview();
    if (!preview) return;
    this.applying.set(true);
    try {
      if (await this.save(preview.id, preview.registry)) {
        this.clearImport();
        this.focus('toggle-' + preview.id);
      }
    } finally {
      this.applying.set(false);
    }
  }

  private async save(id: string, next: SourceRegistry): Promise<boolean> {
    const previous = this.registry();
    if (!previous || this.locked()) return false;
    const parsed = validateRegistry(next);
    if (!parsed.data) {
      this.fileErrors.set([parsed.error]);
      return false;
    }
    if (JSON.stringify(previous) === JSON.stringify(parsed.data)) {
      this.live.set('Benchmark sources are unchanged.');
      return true;
    }
    const result = await this.feedback.saveGeneric({
      label: 'benchmark sources',
      write: () => this.write(id, previous, parsed.data),
      undo: () => this.write(id, parsed.data, previous),
    });
    return result === 'saved';
  }

  private async write(
    id: string,
    previous: SourceRegistry,
    desired: SourceRegistry,
  ): Promise<SettingsGenericWriteResult> {
    // Save and Undo each change one source. Preserve other windows' edits.
    const base = await this.read();
    if (!base)
      return { ok: false, message: 'Could not read benchmark sources.' };
    const matches = (source: SourceEntry) => source.id === id;
    const before = previous.sources.find(matches);
    const index = base.sources.findIndex(matches);
    if (JSON.stringify(base.sources[index]) !== JSON.stringify(before)) {
      this.registry.set(base);
      this.confirmId.set(null);
      this.clearImport();
      this.store.refresh();
      return {
        ok: false,
        message: 'This source changed. Review the saved sources and try again.',
      };
    }
    const sources = [...base.sources];
    const entry = desired.sources.find(matches);
    if (!entry) sources.splice(index, 1);
    else if (index >= 0) sources[index] = entry;
    else sources.splice(desired.sources.findIndex(matches), 0, entry);

    const parsed = validateRegistry({ ...base, sources });
    if (!parsed.data) return { ok: false, message: parsed.error };
    const next = parsed.data;
    const answer = await this.set(next, base);
    const stored = await this.read();
    if (!stored) {
      this.pending.set(answer.refused ? 'refused' : next);
      return {
        ok: false,
        message: 'Could not confirm whether benchmark sources were saved.',
      };
    }
    const unchanged =
      JSON.stringify(stored) === JSON.stringify(this.registry());
    this.registry.set(stored);
    if (answer.refused || JSON.stringify(stored) !== JSON.stringify(next)) {
      const state = unchanged
        ? 'The saved sources are unchanged.'
        : 'Showing the saved sources.';
      if (!unchanged) {
        this.confirmId.set(null);
        this.clearImport();
        this.store.refresh();
      }
      return {
        ok: false,
        message: 'Could not save benchmark sources. ' + state + answer.detail,
      };
    }
    this.confirmId.set(null);
    if (
      this.selection()?.target &&
      !stored.sources.some((s) => s.id === this.selection()?.id)
    )
      this.clearImport();
    this.store.refresh();
    return { ok: true };
  }

  private async set(value: SourceRegistry, benchmarkBase: SourceRegistry) {
    try {
      const response = await this.rpc.call(
        'settings:set',
        { key, value, benchmarkBase },
        { timeout },
      );
      if (!response.isSuccess())
        return {
          refused: response.error !== 'RPC timeout: settings:set',
          detail: '',
        };
      if (response.data.success === true) return { refused: false, detail: '' };
      const path = response.data.error?.match(
        /\(row (\d+)\)(?:\.(rank|population|reference|asOf|fetchedAt|board|modelId|taskKind|tags|effort|row|licenseId|revision))?$/,
      );
      if (path)
        return {
          refused: true,
          detail:
            ' Row ' + path[1] + (path[2] ? ', field ' + path[2] : '') + '.',
        };
      return { refused: true, detail: '' };
    } catch {
      // degradation-audit: reported - transport failure is confirmed by read-back or shown as a save error
      return { refused: false, detail: '' };
    }
  }

  private async read(): Promise<SourceRegistry | null> {
    try {
      const result = await this.rpc.call('settings:get', { key }, { timeout });
      if (!result.isSuccess() || result.data.success !== true) return null;
      const parsed = SourceRegistrySchema.safeParse(
        result.data.value ?? DEFAULT_BENCHMARK_SOURCES,
      );
      return parsed.success ? parsed.data : null;
    } catch {
      // degradation-audit: reported - null shows the load error state with Retry
      return null;
    }
  }
}
