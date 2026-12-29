import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Router } from '@angular/router';
import {
  ArrowRight,
  LayoutTemplate,
  LucideAngularModule,
} from 'lucide-angular';
import { getBlueprint, listBlueprints } from '@ptah-extension/shared/schemas';
import { PtahBadgeDirective, PtahButtonDirective } from '@ptah-extension/ui';

/** Where the blueprint screens live. The start screen links here. */
export const BLUEPRINTS_ROUTE = '/onboarding/new-project/blueprints';

/**
 * The list of blueprints: a card for each, with who it is for, who it is not
 * for, how many parts it has and a Draft label with the reason its numbers are
 * estimates. Opening a card shows the preview; nothing is chosen here.
 */
@Component({
  selector: 'ptah-blueprint-registry',
  standalone: true,
  imports: [LucideAngularModule, PtahBadgeDirective, PtahButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      class="mx-auto max-w-[1120px] space-y-[var(--np-space-section)] p-[var(--ptah-page-gutter)]"
      aria-labelledby="blueprint-registry-title"
      data-testid="blueprint-registry"
    >
      <header class="flex items-center gap-[var(--ptah-gap-heading)]">
        <span
          class="flex size-9 shrink-0 items-center justify-center rounded-xl border border-base-300 text-state-need"
          data-glass-surface="tile"
        >
          <lucide-angular
            [img]="icons.blueprint"
            class="size-5"
            aria-hidden="true"
          />
        </span>
        <div class="np-measure">
          <h1 id="blueprint-registry-title" class="np-title" tabindex="-1">
            Start from a blueprint
          </h1>
          <p class="np-body text-base-content-muted">
            A blueprint is a ready starting plan for a common kind of product.
            You look at it, change it and decide before anything is built. It is
            a proposal, not a decision.
          </p>
        </div>
      </header>
      <p class="np-body np-measure text-base-content-muted">
        A part is one piece of the product, such as sign-in or payments.
      </p>
      <ul
        class="grid list-none gap-[var(--np-space-item)] p-0 md:grid-cols-3"
        role="list"
      >
        @for (card of cards; track card.id) {
          <li class="flex">
            <article
              class="flex w-full flex-col gap-[var(--np-space-item)] rounded-[22px] border border-base-300 p-[var(--np-card-pad)]"
              data-glass-surface="content"
              [attr.aria-labelledby]="'blueprint-card-' + card.id"
              [attr.data-testid]="'blueprint-card-' + card.id"
            >
              <div class="flex flex-wrap items-center gap-2">
                @if (card.status === 'draft') {
                  <span ptahBadge tone="warn" data-testid="draft-badge"
                    >Draft</span
                  >
                }
                <span ptahBadge tone="neutral" appearance="outline"
                  >{{ card.partCount }} parts</span
                >
              </div>
              <h2 [id]="'blueprint-card-' + card.id" class="m-0 np-section">
                {{ card.title }}
              </h2>
              <p class="np-body">{{ card.summary }}</p>
              <div>
                <h3 class="np-item-title">Good for</h3>
                <ul class="m-0 list-disc space-y-1 pl-5 np-body">
                  @for (item of card.forWhom; track item) {
                    <li>{{ item }}</li>
                  }
                </ul>
              </div>
              <div>
                <h3 class="np-item-title">Not for</h3>
                <ul class="m-0 list-disc space-y-1 pl-5 np-body">
                  @for (item of card.notFor; track item.when) {
                    <li>{{ item.when }}</li>
                  }
                </ul>
              </div>
              @if (card.status === 'draft') {
                <p
                  class="np-meta text-base-content-muted"
                  data-testid="estimate-note"
                >
                  {{ card.estimateNote }}
                </p>
              }
              <button
                ptahButton
                variant="primary"
                type="button"
                class="mt-auto self-start"
                [attr.data-testid]="'open-' + card.id"
                [attr.aria-label]="'Look at the blueprint: ' + card.title"
                (click)="open(card.id)"
              >
                Look at this blueprint
                <lucide-angular
                  [img]="icons.next"
                  class="size-4"
                  aria-hidden="true"
                />
              </button>
            </article>
          </li>
        }
      </ul>
      <div>
        <button ptahButton variant="ghost" type="button" (click)="back()">
          Back
        </button>
      </div>
    </section>
  `,
})
export class BlueprintRegistryComponent {
  protected readonly icons = { blueprint: LayoutTemplate, next: ArrowRight };
  private readonly router = inject(Router);

  /** The blueprints ship with the app, so the cards are computed once. */
  protected readonly cards = listBlueprints().map((summary) => {
    const blueprint = getBlueprint(summary.id);
    return {
      ...summary,
      partCount: blueprint?.parts.length ?? 0,
      estimateNote: blueprint?.provenance.estimateNote ?? '',
    };
  });

  protected async open(id: string): Promise<void> {
    await this.router.navigate([BLUEPRINTS_ROUTE, id]);
  }

  protected async back(): Promise<void> {
    await this.router.navigate(['/onboarding/new-project']);
  }
}
