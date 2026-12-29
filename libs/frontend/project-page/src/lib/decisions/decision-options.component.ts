import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterRenderEffect,
  computed,
  inject,
  input,
  output,
  viewChildren,
} from '@angular/core';
import type {
  ProjectDecision,
  ProjectDecisionOption,
} from '@ptah-extension/shared';
import { ViewDepthService } from '../depth/view-depth.service';
import { optionMeaning, optionTitle } from './decision-text';

export interface DecisionSelectionReset {
  selectedId: string | null;
}

/**
 * The options of one decision as a radio group: label, "Ptah suggests this" as an icon and words,
 * what it costs now and what it costs to change later (both estimates). Shared by the inline
 * row and the costly-decision dialog. It only reports a pick; the caller
 * decides what a pick means.
 */
@Component({
  selector: 'ptah-decision-options',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <fieldset class="m-0 grid min-w-0 gap-2 border-0 p-0">
      <legend class="sr-only">{{ legend() }}</legend>
      @for (option of decision().options; track option.id) {
        <label
          class="grid cursor-pointer grid-cols-[auto_1fr] gap-x-2 gap-y-1 rounded-lg border border-base-300 bg-base-100 p-3 has-[:checked]:border-primary has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary"
        >
          <!--
          Ring and dot use base-content tokens, not the pale primary: the
          primary ring measured 1.40:1 on the light card (WCAG 1.4.11 needs
          3:1). base-content-muted is 6.03:1 light and 6.06:1 dark on
          base-100; the checked dot (base-content) is 15.9:1 and 14.9:1.
        -->
          <input
            #radio
            type="radio"
            class="radio radio-sm mt-0.5 border-base-content-muted"
            [name]="name()"
            [value]="option.id"
            (change)="picked.emit(option.id)"
          />
          <span class="np-item-title [overflow-wrap:anywhere]">
            {{ title(option) }}
            @if (option.recommended) {
              <span
                class="np-meta ml-1 inline-flex items-center gap-1 font-semibold"
              >
                <svg
                  viewBox="0 0 24 24"
                  class="size-3.5 shrink-0"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <path
                    d="M12 2.5l2.9 6.3 6.9.8-5.1 4.7 1.4 6.8L12 17.6 5.9 21.1l1.4-6.8L2.2 9.6l6.9-.8z"
                  />
                </svg>
                Ptah suggests this
              </span>
            }
          </span>
          <span class="np-body col-start-2 text-base-content-muted">{{
            meaning(option)
          }}</span>
          <span class="np-meta col-start-2 text-base-content-muted">
            <b class="text-base-content">Cost now (estimate):</b>
            {{ option.costNow }}
          </span>
          <span class="np-meta col-start-2 text-base-content-muted">
            <b class="text-base-content">Cost later (estimate):</b>
            {{ option.costLater }}
          </span>
        </label>
      }
    </fieldset>
  `,
})
export class DecisionOptionsComponent {
  public readonly decision = input.required<ProjectDecision>();
  /** Shared `name` of the radios; unique per group on the page. */
  public readonly name = input.required<string>();
  public readonly selectedId = input<string | null>(null);
  /** Each refusal supplies the stored answer, even when its value is unchanged. */
  public readonly selectionReset = input<DecisionSelectionReset | null>(null);
  /** Accessible group name, not shown. */
  public readonly legend = input('Options');
  public readonly picked = output<string>();

  private readonly depth = inject(ViewDepthService).depth;
  private readonly simple = computed(() => this.depth() === 'simple');

  private readonly radios = viewChildren<ElementRef<HTMLInputElement>>('radio');

  public constructor() {
    afterRenderEffect({
      write: () => {
        const reset = this.selectionReset();
        const selectedId = reset ? reset.selectedId : this.selectedId();
        // A native click can change the group even when the stored answer stays the same.
        for (const { nativeElement } of this.radios()) {
          nativeElement.checked = nativeElement.value === selectedId;
        }
      },
    });
  }

  protected title(option: ProjectDecisionOption): string {
    return optionTitle(option, this.simple());
  }

  protected meaning(option: ProjectDecisionOption): string {
    return optionMeaning(option, this.simple());
  }
}
