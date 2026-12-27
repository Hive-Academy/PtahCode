import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  input,
  viewChild,
} from '@angular/core';
import {
  PtahBadgeDirective,
  PtahDisclosureComponent,
  type PtahBadgeTone,
} from '@ptah-extension/ui';
import type { ProjectView } from '../state/apply-outbox';
import { plainTitle, sourceLabel } from './section-labels';

let nextSettledId = 0;

interface SettledRow {
  key: string;
  label: string;
  value: string;
  badge: string;
  tone: PtahBadgeTone;
}

/**
 * "Settled: not asked again". Facts that have a value, user groups, answered
 * questions and decided decisions, each with where it came from. Collapsed
 * by default. A costly decision the user did not confirm shows "Recorded by
 * Ptah", never "Decided by you".
 */
@Component({
  selector: 'ptah-settled-facts',
  standalone: true,
  imports: [PtahBadgeDirective, PtahDisclosureComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section [attr.aria-labelledby]="headingId">
      <h2 [id]="headingId" class="sr-only">Settled facts</h2>
      <ptah-disclosure [label]="label()">
        @if (rows().length === 0) {
          <p class="settled-empty np-body" data-testid="settled-empty">
            Nothing is settled yet.
          </p>
        } @else {
          <ul class="settled" aria-label="Settled facts">
            @for (row of rows(); track row.key) {
              <li
                class="settled-row"
                [attr.data-testid]="'settled-' + row.key"
              >
                <strong>{{ row.label }}:</strong>
                <span>{{ row.value }}</span>
                <span ptahBadge class="chip-contrast" [tone]="row.tone">{{ row.badge }}</span>
              </li>
            }
          </ul>
        }
      </ptah-disclosure>
    </section>
  `,
  styles: `
    /* Info and warn chips: pull the ink toward the text colour so the label keeps 4.5:1. */
    .chip-contrast[data-ptah-badge][data-tone='info'] {
      --_ink: color-mix(in oklch, var(--ptah-state-info) 70%, oklch(var(--bc)));
    }
    .chip-contrast[data-ptah-badge][data-tone='warn'] {
      --_ink: color-mix(in oklch, var(--ptah-state-warn) 70%, oklch(var(--bc)));
    }
    :host {
      display: block;
    }
    .settled-empty {
      margin: 0;
      padding: 0.5rem 0;
      color: oklch(var(--bcm, var(--bc)));
    }
    .settled {
      display: grid;
      margin: 0.25rem 0 0;
      padding: 0;
      list-style: none;
      font-size: var(--np-text-body, 0.8125rem);
      line-height: var(--np-leading-body, 1.55);
    }
    .settled-row {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 0.125rem var(--np-space-group, 0.5rem);
      padding: var(--np-space-group, 0.5rem) 0.25rem;
      border-bottom: 1px solid oklch(var(--bc) / 0.2);
      overflow-wrap: anywhere;
    }
  `,
})
export class SettledFactsComponent {
  public readonly view = input.required<ProjectView>();

  protected readonly headingId = `ptah-settled-heading-${++nextSettledId}`;

  private readonly disclosure = viewChild(PtahDisclosureComponent);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  protected readonly rows = computed((): SettledRow[] => {
    const view = this.view();
    const rows: SettledRow[] = [];
    for (const fact of view.state.facts) {
      if (fact.value === null || fact.value.trim() === '') continue;
      const source = sourceLabel(fact);
      rows.push({
        key: `fact-${fact.id}`,
        label: fact.label,
        value: fact.value,
        badge: source.label,
        tone: source.tone,
      });
    }
    for (const group of view.state.groups) {
      const source = sourceLabel(group);
      rows.push({
        key: `group-${group.id}`,
        label: 'User group',
        value: group.description
          ? `${group.label}: ${group.description}`
          : group.label,
        badge: source.label,
        tone: source.tone,
      });
    }
    for (const { question } of view.questions) {
      if (question.answer === null) continue;
      rows.push({
        key: `question-${question.id}`,
        label: question.label,
        value: question.answer,
        badge: 'Answered in chat',
        tone: 'info',
      });
    }
    for (const item of view.decisions) {
      const { decision } = item;
      if (decision.status !== 'decided') continue;
      const option = decision.options.find((o) => o.id === decision.answer);
      const byUser = item.confirmedOptionId === decision.answer;
      rows.push({
        key: `decision-${decision.id}`,
        label: plainTitle(decision.title),
        value: option?.label ?? 'Answer not found',
        badge: byUser ? 'Decided by you' : 'Recorded by Ptah',
        tone: byUser ? 'ok' : 'warn',
      });
    }
    return rows;
  });

  protected readonly label = computed(
    () => `Settled: not asked again (${this.rows().length})`,
  );

  /** Expands the settled list and focuses the requested row when present. */
  public openSection(rowKey?: string): void {
    this.disclosure()?.open.set(true);
    afterNextRender(
      () => {
        const row = rowKey
          ? this.host.nativeElement.querySelector<HTMLElement>(
              `[data-testid="settled-${rowKey}"]`,
            )
          : null;
        const target =
          row ??
          this.host.nativeElement.closest<HTMLElement>('[data-section]') ??
          this.host.nativeElement.querySelector<HTMLElement>('section');
        if (row && !row.hasAttribute('tabindex')) {
          row.setAttribute('tabindex', '-1');
        }
        target?.scrollIntoView?.({ block: 'start' });
        target?.focus({ preventScroll: true });
      },
      { injector: this.injector },
    );
  }
}
