import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import { PtahBadgeDirective } from '@ptah-extension/ui';
import {
  AppWindow,
  File,
  FileCode,
  FileImage,
  FileText,
  FileType,
  LayoutDashboard,
  LucideAngularModule,
  type LucideIconData,
} from 'lucide-angular';
import type { DisplayDockSelection } from '@ptah-extension/chat';

/** What a rail Display card stands for (spec §4 Display). */
export type RailDisplayItemKind = 'surface' | 'artifact' | 'file';

/** The card icon, by item kind and, for files, by `DisplayFileKind`. */
export type RailDisplayCardIcon =
  | 'display'
  | 'artifact'
  | 'markdown'
  | 'image'
  | 'pdf'
  | 'html'
  | 'file';

/** One card of the rail Display index: a pure view model, no source segment. */
export interface RailDisplayCardVm {
  /** The panel strip key: `surface.key`, `artifact:<id>` or `file.key`. */
  readonly key: string;
  readonly kind: RailDisplayItemKind;
  readonly title: string;
  /** Sentence-case kind label, plus a relative time for artifacts. */
  readonly meta: string;
  readonly icon: RailDisplayCardIcon;
  /** The key is missing from the page's per-tab seen set. */
  readonly isNew: boolean;
  readonly selection: DisplayDockSelection;
}

const ICONS: Readonly<Record<RailDisplayCardIcon, LucideIconData>> = {
  display: LayoutDashboard,
  artifact: AppWindow,
  markdown: FileText,
  image: FileImage,
  pdf: FileType,
  html: FileCode,
  file: File,
};

/**
 * One rail Display card: the whole card is a button that opens the item.
 * The selected card carries the Work list's 2 px bar and `aria-current`;
 * the decorative `base-300` border carries no state (spec §6).
 */
@Component({
  selector: 'ptah-command-rail-display-card',
  standalone: true,
  imports: [LucideAngularModule, PtahBadgeDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host { display: block; }
    .rail-display-card {
      border-radius: var(--glass-radius-inner, 14px);
    }
    .rail-display-card[aria-current='true']::before {
      content: '';
      position: absolute;
      inset: 10px auto 10px -1px;
      width: 2px;
      border-radius: 2px;
      background: oklch(var(--bc));
    }
    @media (forced-colors: active) {
      .rail-display-card { border-color: CanvasText; }
      .rail-display-card[aria-current='true']::before { background: CanvasText; }
    }
  `,
  template: `
    @let item = card();
    <button
      type="button"
      class="rail-display-card relative grid w-full grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 border border-base-300 bg-base-200 p-3 text-left text-base-content hover:bg-base-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-base-content"
      data-glass-surface="tile"
      data-testid="rail-display-card"
      [attr.data-kind]="item.kind"
      [attr.aria-current]="selected() ? 'true' : null"
      (click)="activate.emit()"
    >
      <lucide-angular
        [img]="icon()"
        class="size-4 text-base-content-muted"
        aria-hidden="true"
        [attr.data-icon]="item.icon"
      />
      <span
        class="truncate text-ptah-label font-semibold"
        data-testid="rail-display-card-title"
        [attr.title]="item.title"
        >{{ item.title }}</span
      >
      @if (item.isNew) {
        <span ptahBadge appearance="outline" data-testid="rail-display-card-new"
          >New</span
        >
      } @else {
        <span></span>
      }
      <!-- Out of the grid flow; keeps title and meta apart in the accessible name. -->
      <span class="sr-only">, </span>
      <span
        class="col-start-2 col-end-4 text-ptah-caption text-base-content-muted"
        data-testid="rail-display-card-meta"
        >{{ item.meta }}</span
      >
    </button>
  `,
})
export class CommandRailDisplayCardComponent {
  public readonly card = input.required<RailDisplayCardVm>();
  public readonly selected = input(false);
  public readonly activate = output<void>();

  protected readonly icon = computed(() => ICONS[this.card().icon]);
}
