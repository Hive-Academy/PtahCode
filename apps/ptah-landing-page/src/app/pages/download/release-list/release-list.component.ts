import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { ViewportAnimationConfig, ViewportAnimationDirective } from '@hive-academy/angular-gsap';
import type { ParsedRelease } from '@ptah-web/core';
import { ReleaseCardComponent } from './release-card.component';

/**
 * The release history below the download stage: loading, error with retry,
 * an empty note, and one collapsible card per previous release (the stage's
 * hero card already shows the latest one, so this list skips it).
 */
@Component({
  selector: 'ptah-release-list',
  standalone: true,
  imports: [ViewportAnimationDirective, ReleaseCardComponent],
  template: `
    <section class="dl-section" id="releases" aria-labelledby="releases-title">
      <div class="dl-shell">
        <header class="dl-head">
          <p class="dl-eyebrow"><span class="cue-line" aria-hidden="true"></span><span>Releases</span><span class="cue-line" aria-hidden="true"></span></p>
          <h2 class="dl-title" id="releases-title">Downloads</h2>
          <p class="dl-subline">
            Previous versions stay available here, with direct installer downloads once release details
            load.
          </p>
        </header>

        @if (loading()) {
          <div class="rl-state" role="status">
            <span class="rl-spinner" aria-hidden="true"></span>
            <p>Loading releases...</p>
          </div>
        } @else if (error()) {
          <div class="dl-card rl-error" role="alert">
            <p>{{ error() }}</p>
            <button type="button" class="dl-button" (click)="retry.emit()">Try Again</button>
          </div>
        } @else {
          @for (release of olderReleases(); track release.tagName; let i = $index) {
            <ptah-release-card
              viewportAnimation
              [viewportConfig]="revealConfig(i)"
              [release]="release"
              [expanded]="isExpanded(release.tagName)"
              (toggled)="toggleRelease(release.tagName)"
            />
          } @empty {
            <p class="rl-empty">No earlier releases yet — check back after the next update ships.</p>
          }
        }
      </div>
    </section>
  `,
  styleUrls: ['../download-section.css', './release-list.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ReleaseListComponent {
  public readonly releases = input.required<readonly ParsedRelease[]>();
  public readonly loading = input.required<boolean>();
  public readonly error = input<string | null>(null);
  public readonly retry = output<void>();

  /** The download stage's hero card already shows the newest release. */
  protected readonly olderReleases = computed(() => this.releases().slice(1));

  /** Which versions are expanded. */
  private readonly expandedSet = signal<ReadonlySet<string>>(new Set());

  protected toggleRelease(tagName: string): void {
    this.expandedSet.update((current) => {
      const next = new Set(current);
      if (next.has(tagName)) next.delete(tagName);
      else next.add(tagName);
      return next;
    });
  }

  protected isExpanded(tagName: string): boolean {
    return this.expandedSet().has(tagName);
  }

  protected revealConfig(index: number): ViewportAnimationConfig {
    return { animation: 'slideUp', duration: 0.5, delay: 0.1 * index, threshold: 0.1, ease: 'power2.out' };
  }
}
