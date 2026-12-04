import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
  signal,
} from '@angular/core';
import {
  NativePopoverComponent,
  PtahButtonDirective,
} from '@ptah-extension/ui';
import { cliModelDisplay } from './cli-matrix-rows';
import { CliModelEffortPopoverComponent } from './cli-model-effort-popover.component';
import type { LaneTableRow } from './lanes-table.component';

/** Model text. Instance: null = not loaded, '' = the tier mappings decide. */
export function laneModelDisplay(row: LaneTableRow): {
  label: string;
  title: string;
} {
  if (row.kind === 'system') {
    if (!row.model.value) {
      return { label: 'CLI default', title: 'CLI default' };
    }
    return cliModelDisplay(row.model.value);
  }
  if (row.selectedModel === null) return { label: '—', title: 'Not loaded' };
  const label = row.selectedModel || 'Provider default';
  return { label, title: label };
}

/**
 * Splits a model id after the one hyphen that makes its longer part shortest. The row renders the parts as two
 * no-wrap spans with one `<wbr>` between them, so a compact row shows the id on at most two lines with any line
 * breaker ("claude-" / "sonnet-4-6"). Returns null for an id with white space or with no inner hyphen; such a label
 * keeps the normal line breaks.
 */
export function splitModelId(id: string): readonly [string, string] | null {
  if (/\s/.test(id)) return null;
  let best: readonly [string, string] | null = null;
  for (
    let i = id.indexOf('-');
    i > 0 && i < id.length - 1;
    i = id.indexOf('-', i + 1)
  ) {
    const parts = [id.slice(0, i + 1), id.slice(i + 1)] as const;
    const longest = Math.max(parts[0].length, parts[1].length);
    if (!best || longest < Math.max(best[0].length, best[1].length)) {
      best = parts;
    }
  }
  return best;
}

export type LanePopoverPlacement = 'bottom-start' | 'bottom-end';

/**
 * Panel widths in rem: `CliModelEffortPopoverComponent` is 17rem wide (24rem for an instance model) inside the
 * `ptah-native-popover` panel's 2 x 0.5rem padding.
 */
const PANEL_REM = 18;
const INSTANCE_MODEL_PANEL_REM = 25;
/**
 * `CONNECTED_OVERLAY_POLICY.viewportMargin` (8px). On the start side the CDK subtracts it twice: once in the
 * narrowed viewport its fit test uses and again for the flexible bounding box, so a panel that fits by less than
 * that is squeezed and scrolls sideways.
 */
const VIEWPORT_MARGIN_PX = 8;

/**
 * `bottom-start` while the panel fits after the trigger's left edge, otherwise `bottom-end` (the panel grows
 * leftwards from the trigger's right edge) when that side has more room. The popover's `bottom-start` positions have
 * no end-aligned fallback, so a trigger near the right edge of the window opened a clipped, scrolling panel.
 */
export function lanePopoverPlacement(
  trigger: HTMLElement,
  panelRem: number,
): LanePopoverPlacement {
  const doc = trigger.ownerDocument;
  const view = doc.defaultView;
  if (!view) return 'bottom-start';
  const rootPx =
    Number.parseFloat(view.getComputedStyle(doc.documentElement).fontSize) ||
    16;
  const viewportWidth = Math.min(
    view.innerWidth,
    doc.documentElement.clientWidth || view.innerWidth,
  );
  const rect = trigger.getBoundingClientRect();
  const after = viewportWidth - rect.left;
  const needed = panelRem * rootPx + 2 * VIEWPORT_MARGIN_PX;
  return after >= needed || after >= rect.right ? 'bottom-start' : 'bottom-end';
}

/**
 * Model and effort triggers shared by the table row, expanded detail, and instance editor.
 * The parent coordinates the open field and the cell reports trigger clicks.
 */
@Component({
  selector: 'ptah-lane-model-effort-cell',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    NativePopoverComponent,
    PtahButtonDirective,
    CliModelEffortPopoverComponent,
  ],
  // The host takes the place of the former `span.lane-model-value`, so the table styles
  // and the DOM depth stay the same.
  host: {
    class: 'lane-model-value inline-flex min-w-0 gap-ptah-inline text-xs',
    '[class.items-center]': "place() !== 'edit'",
    '[class.items-start]': "place() === 'edit'",
  },
  template: `
    @let row = this.row();
    @let model = this.model();
    @if (row.kind === 'instance' && row.selectedModel === null) {
      <span [title]="model.title">{{ model.label }}</span>
    } @else {
      <ptah-native-popover
        [isOpen]="openField() === 'model'"
        [keepInViewport]="true"
        [class.inline-flex]="place() === 'edit'"
        [class.min-w-0]="place() === 'edit'"
        [class]="place() === 'edit' ? '[&>.popover-trigger]:min-w-0 [&>.popover-trigger]:max-w-full' : ''"
        [placement]="placement()"
        [hasBackdrop]="true"
        backdropClass="transparent"
        (closed)="closed.emit()"
      >
        <button
          trigger
          type="button"
          ptahButton
          variant="ghost"
          [size]="place() === 'edit' ? 'sm' : 'xs'"
          [density]="place() === 'edit' ? 'default' : 'compact'"
          class="min-w-0 lane-model-trigger"
          [class.max-w-full]="place() === 'edit'"
          [class.font-mono]="hasModelId()"
          noPadding
          data-popover-kind="model"
          [disabled]="!interactive() || !canWrite()"
          [attr.data-busy]="busy() ? '' : null"
          [attr.aria-disabled]="busy() ? 'true' : null"
          [attr.aria-busy]="busy() ? 'true' : null"
          [attr.aria-label]="'Model default for ' + row.name"
          [attr.aria-expanded]="openField() === 'model'"
          [title]="model.title"
          (click)="toggle('model', $event)"
        >
          @if (place() !== 'edit' ? modelParts() : null; as parts) {
            <span class="lane-model-id"
              ><span class="lane-model-part">{{ parts[0] }}</span
              ><wbr /><span class="lane-model-part">{{ parts[1] }}</span></span
            >
          } @else if (place() === 'edit') {
            <span class="min-w-0 truncate" [title]="model.title" data-testid="cli-instance-edit-model-text">{{ model.label }}</span>
          } @else {
            {{ model.label }}
          }
        </button>
        @if (openField() === 'model') {
          <ptah-cli-model-effort-popover
            content
            class="block max-w-full [&>div]:max-w-full"
            [row]="row"
            field="model"
            (closed)="closed.emit()"
          />
        }
      </ptah-native-popover>
    }
    @if (
      hasEffort() &&
      (place() !== 'cell' ||
        (row.kind === 'system' ? row.effort?.value : row.effort))
    ) {
      @if (place() === 'cell') {
        <span aria-hidden="true">·</span>
      }
      <ptah-native-popover
        [isOpen]="openField() === 'effort'"
        [keepInViewport]="true"
        [class.inline-flex]="place() === 'edit'"
        [class.shrink-0]="place() === 'edit'"
        [placement]="placement()"
        [hasBackdrop]="true"
        backdropClass="transparent"
        (closed)="closed.emit()"
      >
        <button
          trigger
          type="button"
          ptahButton
          [variant]="place() === 'cell' ? 'ghost' : 'outline'"
          [size]="place() === 'edit' ? 'sm' : 'xs'"
          [density]="place() === 'edit' ? 'default' : 'compact'"
          data-popover-kind="effort"
          [disabled]="!interactive() || !canWrite()"
          [attr.data-busy]="busy() ? '' : null"
          [attr.aria-disabled]="busy() ? 'true' : null"
          [attr.aria-busy]="busy() ? 'true' : null"
          [attr.aria-label]="'Effort default for ' + row.name"
          [attr.aria-expanded]="openField() === 'effort'"
          [title]="effort()"
          (click)="toggle('effort', $event)"
        >
          {{ place() !== 'cell' ? 'Effort: ' : '' }}{{ effort() }}
        </button>
        @if (openField() === 'effort') {
          <ptah-cli-model-effort-popover
            content
            class="block max-w-full [&>div]:max-w-full"
            [row]="row"
            field="effort"
            (closed)="closed.emit()"
          />
        }
      </ptah-native-popover>
    }
    @if (place() !== 'edit') {
      <span class="sr-only" data-testid="lanes-effort-na"></span>
    }
  `,
})
export class LaneModelEffortCellComponent {
  readonly row = input.required<LaneTableRow>();
  readonly place = input.required<'cell' | 'detail' | 'edit'>();
  /** The field whose popover is open at this place, from the table's one-popover state. */
  readonly openField = input<'model' | 'effort' | null>(null);
  readonly interactive = input(true);
  readonly canWrite = input(true);
  readonly busy = input(false);
  readonly toggled = output<'model' | 'effort'>();
  readonly closed = output<void>();

  protected readonly model = computed(() => laneModelDisplay(this.row()));
  protected readonly effort = computed(() => {
    const row = this.row();
    return (
      (row.kind === 'system' ? row.effort?.value : row.effort) || 'default'
    );
  });
  /**
   * The lane has an effort setting: instances always, a system lane when its CLI has one
   * (`effort` is null otherwise). An unset effort keeps the trigger ("default"), because
   * the trigger is the only way to choose an effort. An instance whose model is not
   * loaded yet (`selectedModel` null) shows no trigger.
   */
  protected readonly hasEffort = computed(() => {
    const row = this.row();
    if (row.kind === 'instance') return row.selectedModel !== null;
    return row.effort != null;
  });
  protected readonly hasModelId = computed(() => {
    const row = this.row();
    return !!(row.kind === 'system' ? row.model.value : row.selectedModel);
  });
  /** A model id as at most two unbreakable parts (see `splitModelId`). */
  protected readonly modelParts = computed(() =>
    this.hasModelId() ? splitModelId(this.model().label) : null,
  );
  /** Side the open popover grows to, measured from the trigger on each open. */
  protected readonly placement = signal<LanePopoverPlacement>('bottom-start');

  protected toggle(field: 'model' | 'effort', event: Event): void {
    const trigger = event.currentTarget;
    if (trigger instanceof HTMLElement) {
      const row = this.row();
      const panelRem =
        field === 'model' && row.kind === 'instance'
          ? INSTANCE_MODEL_PANEL_REM
          : PANEL_REM;
      this.placement.set(lanePopoverPlacement(trigger, panelRem));
    }
    this.toggled.emit(field);
  }
}
