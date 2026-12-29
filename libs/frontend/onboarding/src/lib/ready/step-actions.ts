import {
  Directive,
  Injectable,
  TemplateRef,
  ViewContainerRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';

export type StepActionPlace = 'secondary' | 'primary';

interface StepAction {
  readonly place: StepActionPlace;
  readonly template: TemplateRef<unknown>;
}

/** The actions of the panels on a step page. The footer of the step shows them. */
// A step page provides it. Without a page, a panel must show its actions inline.
// eslint-disable-next-line @angular-eslint/use-injectable-provided-in
@Injectable()
export class StepActionsSlot {
  private readonly actions = signal<readonly StepAction[]>([]);
  public readonly secondary = computed(() => this.templates('secondary'));
  public readonly primary = computed(() => this.templates('primary'));

  public add(action: StepAction): () => void {
    this.actions.update((actions) => [...actions, action]);
    return () =>
      this.actions.update((actions) =>
        actions.filter((entry) => entry !== action),
      );
  }

  private templates(place: StepActionPlace): readonly TemplateRef<unknown>[] {
    return this.actions()
      .filter((action) => action.place === place)
      .map((action) => action.template);
  }
}

/**
 * Buttons of a panel that belong in the footer of the step. Without a footer,
 * or with `inline`, they stay at their place in the panel.
 */
@Directive({ selector: '[ptahStepAction]', standalone: true })
export class StepActionDirective {
  public readonly place = input.required<StepActionPlace>({
    alias: 'ptahStepAction',
  });
  public readonly inline = input(false, { alias: 'ptahStepActionInline' });

  public constructor() {
    const template = inject<TemplateRef<unknown>>(TemplateRef);
    const container = inject(ViewContainerRef);
    const slot = inject(StepActionsSlot, { optional: true });
    effect((onCleanup) => {
      const place = this.place();
      const inFooter = slot !== null && !this.inline();
      untracked(() => {
        if (inFooter) onCleanup(slot.add({ place, template }));
        else {
          container.createEmbeddedView(template);
          onCleanup(() => container.clear());
        }
      });
    });
  }
}

/** Finds a control in the panel, or in the step footer that shows the panel actions. */
export function findStepControl(
  panel: HTMLElement,
  selector: string,
): HTMLElement | null {
  return (
    panel.querySelector<HTMLElement>(selector) ??
    panel
      .closest('ptah-ready-step-frame')
      ?.querySelector<HTMLElement>(`footer ${selector}`) ??
    null
  );
}
