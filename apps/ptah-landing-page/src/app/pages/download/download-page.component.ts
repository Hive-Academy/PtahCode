import {
  ChangeDetectionStrategy,
  Component,
  afterNextRender,
  computed,
  inject,
} from '@angular/core';
import { GitHubReleaseService, SeoService } from '@ptah-web/core';
import { FooterComponent, NavigationComponent } from '@ptah-web/ui';
import { DownloadStageComponent } from './download-stage/download-stage.component';
import { ReleaseListComponent } from './release-list/release-list.component';

/**
 * The /download route in two sections: the one-screen Lightfall stage, whose
 * beam lands on the latest release's card, and the release history from the
 * GitHub release API.
 */
@Component({
  selector: 'ptah-download-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NavigationComponent, FooterComponent, DownloadStageComponent, ReleaseListComponent],
  template: `
    <div class="min-h-screen bg-base-100 text-base-content">
      <ptah-navigation />
      <main>
        <ptah-download-stage [latest]="latest()" [loading]="loading()" [error]="error()" />
        <ptah-release-list
          [releases]="releases()"
          [loading]="loading()"
          [error]="error()"
          (retry)="retry()"
        />
      </main>
      <ptah-footer />
    </div>
  `,
  styles: [
    `
      :host {
        display: block;
        background: #08090c;
      }
    `,
  ],
})
export class DownloadPageComponent {
  private readonly releaseService = inject(GitHubReleaseService);

  protected readonly releases = this.releaseService.releases;
  protected readonly loading = this.releaseService.loading;
  protected readonly error = this.releaseService.error;
  protected readonly latest = computed(() => this.releases()[0] ?? null);

  public constructor() {
    inject(SeoService).setPage({
      title: 'Download PtahCode — AI Coding Agent for Windows, macOS & Linux',
      description:
        'Download PtahCode for Windows, macOS, or Linux. Persistent memory, sub-agent orchestration, scheduled agents. Free and open source, no credit card.',
      url: 'https://ptah.live/download',
      ogTitle: 'Download PtahCode — Windows, macOS & Linux',
      ogDescription:
        "The desktop AI coding agent that remembers your codebase and works while you're away. Free and open source, no credit card.",
    });

    afterNextRender(() => this.releaseService.fetchReleases(3));
  }

  protected retry(): void {
    this.releaseService.fetchReleases(3);
  }
}
