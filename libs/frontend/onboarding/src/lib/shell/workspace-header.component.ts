import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
} from '@angular/core';
import {
  SetupFieldDirective,
  PtahButtonDirective,
  PtahSurfaceDirective,
} from '@ptah-extension/ui';
import { RouterLink } from '@angular/router';
import { OnboardingWorkspaceStore } from './onboarding-workspace.store';

@Component({
  selector: 'ptah-workspace-header',
  standalone: true,
  imports: [RouterLink, SetupFieldDirective, PtahButtonDirective, PtahSurfaceDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      ptahSurface
      padding="sm"
      class="text-sm"
      aria-label="Workspace folder"
      data-testid="workspace-header"
    >
      @if (!compact() || !canSwitch() || !store.isElectron) {
        <p class="font-medium">
          Current folder:
          {{ store.active()?.name ?? store.activePath() ?? 'No folder open' }}
        </p>
      }
      @if (store.isElectron) {
        @if (canSwitch()) {
          <div class="mt-2 flex flex-wrap items-center gap-2">
            <label for="onboarding-workspace-select" class="sr-only"
              >Switch open folder</label
            >
            <select
              id="onboarding-workspace-select"
              [ptahSetupField]="'workspace'"
              [disabled]="!store.canSwitch()"
              (change)="switchTo($event)"
            >
              @for (
                folder of store.folders();
                track folder.path;
                let index = $index
              ) {
                <option
                  [value]="index"
                  [selected]="index === store.activeIndex()"
                >
                  {{ folder.name }}
                </option>
              }
            </select>
            <button
              ptahButton
              type="button"
              [disabled]="!store.canSwitch()"
              (click)="store.openFolder()"
            >
              Open folder…
            </button>
            <button
              ptahButton
              type="button"
              [disabled]="!store.canSwitch()"
              (click)="store.createFolder()"
            >
              New folder…
            </button>
          </div>
          @if (store.folderError()) {
            <p class="mt-2 text-error" role="alert">
              {{ store.folderError() }}
            </p>
          }
        } @else {
          <p class="mt-1 text-base-content-muted">
            @if (store.hasProjectStep) {
              <a class="link" routerLink="/onboarding/ready/project"
                >Change folder</a
              >
            } @else {
              Return to Home to switch folder.
            }
          </p>
        }
      }
    </section>
  `,
})
export class WorkspaceHeaderComponent {
  /** Shows the folder name once: the switch list names it, so the label is dropped. */
  readonly compact = input(false);
  readonly canSwitch = input(false);
  protected readonly store = inject(OnboardingWorkspaceStore);
  protected switchTo(event: Event): void {
    const value = Number((event.target as HTMLSelectElement).value);
    if (this.canSwitch() && Number.isInteger(value)) this.store.switchTo(value);
  }
}
