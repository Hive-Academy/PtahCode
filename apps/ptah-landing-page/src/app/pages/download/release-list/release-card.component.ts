import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import type { ParsedRelease } from '@ptah-web/core';
import { ChevronDown, ChevronUp, ExternalLink, LucideAngularModule } from 'lucide-angular';
import { PLATFORMS, formatReleaseDate } from '../platforms';
import { ReleasePlatformComponent } from './release-platform.component';

/** Every release card lists its platforms in this order (macOS, Windows, Linux). */
const COLUMNS = [PLATFORMS.macos, PLATFORMS.windows, PLATFORMS.linux];

/**
 * One release as an app-style card: a header (version, "Latest" badge, date)
 * and its three platform columns. Collapsible for the release history, where
 * only one release is open at a time; non-collapsible and always expanded
 * for the download stage's hero card, which has no chevron to toggle.
 */
@Component({
  selector: 'ptah-release-card',
  standalone: true,
  imports: [LucideAngularModule, ReleasePlatformComponent],
  template: `
    <article class="dl-card rl-release" [class.is-latest]="isLatest()" [class.is-hero]="hero()">
      @if (collapsible()) {
        <button
          type="button"
          class="rl-toggle"
          (click)="toggled.emit()"
          [attr.aria-expanded]="expanded()"
        >
          <span class="rl-label">Version</span>
          <span class="rl-version">{{ release().version }}</span>
          @if (isLatest()) {
            <span class="rl-badge">Latest</span>
          }
          <span class="rl-date">{{ formatDate(release().publishedAt) }}</span>
          <lucide-angular
            [img]="expanded() ? ChevronUpIcon : ChevronDownIcon"
            [size]="20"
            class="rl-chevron"
            aria-hidden="true"
          />
        </button>
      } @else {
        <div class="rl-toggle rl-toggle-static">
          <span class="rl-label">Version</span>
          <span class="rl-version">{{ release().version }}</span>
          @if (isLatest()) {
            <span class="rl-badge">Latest</span>
          }
          <span class="rl-date">{{ formatDate(release().publishedAt) }}</span>
        </div>
      }

      @if (expanded()) {
        <div class="rl-body">
          <div class="rl-columns">
            @for (platform of columns; track platform.id) {
              <ptah-release-platform [platform]="platform" [assets]="release()[platform.id]" />
            }
          </div>
          <div class="rl-foot">
            <a [href]="release().releaseUrl" target="_blank" rel="noopener noreferrer" class="rl-notes">
              View release notes
              <lucide-angular [img]="ExternalLinkIcon" [size]="12" class="rl-notes-icon" aria-hidden="true" />
            </a>
          </div>
        </div>
      }
    </article>
  `,
  styleUrls: ['../download-section.css', './release-card.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ReleaseCardComponent {
  public readonly release = input.required<ParsedRelease>();
  public readonly isLatest = input(false);
  public readonly expanded = input(false);
  /** False for the hero card: no chevron, no click target, always expanded. */
  public readonly collapsible = input(true);
  public readonly toggled = output<void>();
  /** The download stage's compact, narrower card variant. */
  public readonly hero = input(false);

  protected readonly ChevronDownIcon = ChevronDown;
  protected readonly ChevronUpIcon = ChevronUp;
  protected readonly ExternalLinkIcon = ExternalLink;
  protected readonly columns = COLUMNS;
  protected readonly formatDate = formatReleaseDate;
}
