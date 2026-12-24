import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  input,
  output,
} from '@angular/core';
import { BrandMarkComponent } from '@ptah-extension/ui';
import {
  ArrowRight,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  LucideAngularModule,
} from 'lucide-angular';

export type ProjectChoice = 'folder' | 'clone' | 'create';

@Component({
  selector: 'ptah-project-choice-row',
  standalone: true,
  imports: [BrandMarkComponent, LucideAngularModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button
      type="button"
      class="choice"
      data-glass-surface="tile"
      [attr.aria-disabled]="busy() ? 'true' : null"
      [class.main]="primary()"
      (click)="choose()"
    >
      <span class="icon" data-glass-surface="tile"
        ><lucide-angular [img]="content().icon" aria-hidden="true" />
        @if (choice() !== 'folder') {
          <ptah-brand-mark brandSlug="github" label="GitHub" size="sm" />
        }
      </span>
      <span class="copy"
        ><strong>{{ content().title }}</strong
        ><span>{{ content().hint }}</span></span
      >
      <lucide-angular [img]="arrow" aria-hidden="true" />
    </button>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .choice {
      display: flex;
      align-items: center;
      gap: var(--ptah-space-3);
      width: 100%;
      height: 100%;
      padding: var(--ptah-space-3);
      text-align: start;
      color: inherit;
      border: 1px solid oklch(var(--b3));
      border-radius: var(--glass-radius-inner);
    }
    .choice:not([aria-disabled='true']) {
      cursor: pointer;
    }
    .choice:focus-visible {
      outline: 2px solid var(--g-ptah-focus);
      outline-offset: 2px;
    }
    .choice[aria-disabled='true'] {
      opacity: 0.6;
    }
    .main {
      border-color: oklch(var(--p));
    }
    .icon {
      display: flex;
      align-items: center;
      gap: var(--ptah-space-1);
      padding: var(--ptah-space-2);
      border-radius: var(--ptah-radius-control);
    }
    .copy {
      display: grid;
      flex: 1;
      min-width: 0;
      gap: var(--ptah-space-1);
      overflow-wrap: anywhere;
    }
    strong {
      font-size: var(--ptah-text-body-size);
      line-height: var(--ptah-text-body-leading);
      font-weight: 600;
    }
    .copy > span {
      font-size: var(--ptah-text-label-size);
      line-height: var(--ptah-text-label-leading);
      color: oklch(var(--bcm));
    }
    lucide-angular {
      width: var(--ptah-space-4);
      height: var(--ptah-space-4);
      flex: none;
    }
  `,
})
export class ProjectChoiceRowComponent {
  public readonly choice = input.required<ProjectChoice>();
  public readonly busy = input(false);
  public readonly primary = input(false);
  public readonly chosen = output<ProjectChoice>();
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly arrow = ArrowRight;
  protected readonly content = computed(
    () =>
      ({
        folder: {
          title: 'Open a folder',
          hint: 'Code already on this computer',
          icon: FolderOpen,
        },
        clone: {
          title: 'Clone from GitHub',
          hint: 'Copy a repository here',
          icon: FolderGit2,
        },
        create: {
          title: 'Create a repository',
          hint: 'Start a new one on GitHub',
          icon: FolderPlus,
        },
      })[this.choice()],
  );

  /** Returns the focus to this choice, for example after its panel closes. */
  public focus(): void {
    this.host.nativeElement.querySelector<HTMLButtonElement>('button')?.focus();
  }

  /** A busy row keeps the focus, so the click needs this guard. */
  protected choose(): void {
    if (!this.busy()) this.chosen.emit(this.choice());
  }
}
