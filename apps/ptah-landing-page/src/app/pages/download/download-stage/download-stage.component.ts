import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import type { ParsedRelease } from '@ptah-web/core';
import { LightfallComponent } from '../lightfall/lightfall.component';
import { LightfallOptions } from '../lightfall/lightfall-options';
import { ALL_RELEASES_URL, MICROSOFT_STORE_URL } from '../platforms';
import { ReleaseCardComponent } from '../release-list/release-card.component';

/**
 * A narrow beam falls from above and splashes onto the latest-release card's
 * top edge, the way the NGXUI Lightfall demo lands on one surface instead of
 * pouring through the whole stage. Lower fog, wisps and brightness than the
 * defaults keep it an accent, not a glare.
 */
const LIGHT: Partial<LightfallOptions> = {
  horizontalSizing: 0.22,
  verticalSizing: 1.1,
  fogIntensity: 0.18,
  wispDensity: 0.5,
  wispIntensity: 1.4,
  decay: 1.3,
  falloffStart: 1,
  mouseTiltStrength: 0.08,
  mouseSmoothTime: 0.35,
};

/**
 * The one-screen download stage: the temple scene and gold symbols, the
 * centred copy, and the Lightfall beam landing on the top edge of the latest
 * release's card.
 */
@Component({
  selector: 'ptah-download-stage',
  standalone: true,
  imports: [LightfallComponent, ReleaseCardComponent],
  template: `
    <section class="dl-stage" aria-labelledby="download-title">
      <img class="dl-temple" src="/assets/backgrounds/temple-bg.webp" alt="" aria-hidden="true" fetchpriority="high" />
      <div class="dl-scrim" aria-hidden="true"></div>
      <div class="dl-symbols" aria-hidden="true">
        <img src="/assets/textures/ankh-sphere.webp" alt="" class="dl-symbol is-ankh" />
        <img src="/assets/textures/scarab.webp" alt="" class="dl-symbol is-scarab" />
        <img src="/assets/textures/eye_of_horus.webp" alt="" class="dl-symbol is-eye" />
        <img src="/assets/textures/sun_disk_ra.webp" alt="" class="dl-symbol is-sun" />
      </div>

      <div class="dl-stack">
        <div class="dl-copy">
          <p class="dl-eyebrow">
            <img class="dl-mark" src="/assets/icons/ptah-icon-96.webp" alt="" width="28" height="28" />
            <span>PtahCode Desktop</span>
          </p>
          <h1 id="download-title">Download PtahCode</h1>
          <p class="dl-lead">
            Desktop app for Windows, macOS, or Linux. Auto-updates keep you on the latest version.
          </p>
        </div>

        <div class="dl-landing">
          <ptah-lightfall class="dl-light" [options]="light" />

          @if (loading()) {
            <div class="dl-landing-state" role="status">
              <span class="dl-landing-spinner" aria-hidden="true"></span>
              <p>Loading the latest release...</p>
              <!-- Real destinations before the API request settles, or without JavaScript: a prerendered page has no other way in. -->
              <div class="dl-landing-links">
                <a [href]="storeUrl" target="_blank" rel="noopener noreferrer">Get it from the Microsoft Store</a>
                <a class="dl-notes" [href]="allReleasesUrl" target="_blank" rel="noopener noreferrer">
                  <span aria-hidden="true">↘</span> All releases on GitHub
                </a>
              </div>
            </div>
          } @else if (latest(); as release) {
            <ptah-release-card
              class="dl-cards"
              [release]="release"
              [isLatest]="true"
              [expanded]="true"
              [collapsible]="false"
              [hero]="true"
            />
            @if (error()) {
              <p class="dl-landing-stale">
                Showing a cached version — the last refresh failed.
                <a [href]="allReleasesUrl" target="_blank" rel="noopener noreferrer">Check GitHub for the current release</a>
              </p>
            }
          } @else {
            <div class="dl-landing-state">
              <p>{{ error() ?? 'No release details are available right now.' }}</p>
              <div class="dl-landing-links">
                <a [href]="storeUrl" target="_blank" rel="noopener noreferrer">Get it from the Microsoft Store</a>
                <a class="dl-notes" [href]="allReleasesUrl" target="_blank" rel="noopener noreferrer">
                  <span aria-hidden="true">↘</span> All releases on GitHub
                </a>
              </div>
            </div>
          }
        </div>
      </div>
    </section>
  `,
  styleUrls: ['./download-stage.component.css', './download-stage-landing.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DownloadStageComponent {
  /** The newest release, once the release list loads. */
  public readonly latest = input<ParsedRelease | null>(null);
  public readonly loading = input(false);
  public readonly error = input<string | null>(null);

  protected readonly light = LIGHT;
  protected readonly allReleasesUrl = ALL_RELEASES_URL;
  protected readonly storeUrl = MICROSOFT_STORE_URL;
}
