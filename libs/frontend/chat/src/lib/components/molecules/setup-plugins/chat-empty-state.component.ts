import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  output,
} from '@angular/core';
import { PtahStatePanelComponent } from '@ptah-extension/ui';
import { Radio } from 'lucide-angular';
import { SESSION_EMBED_CHROME } from '../../../tokens/session-embed-chrome.token';
import { ChatEmptyStateViewComponent } from './chat-empty-state-screen.component';

/**
 * Eager shell only: vitals and their data sources belong to the deferred view.
 * The Command Center rail (`chrome="rail"`) gets a one-sentence state panel instead
 * of the chat hero, so it never loads the view or binds its vitals (DQ-01).
 */
@Component({
  selector: 'ptah-chat-empty-state',
  standalone: true,
  imports: [ChatEmptyStateViewComponent, PtahStatePanelComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (railChrome) {
      <section
        class="px-3 py-6"
        aria-label="No live output"
        data-testid="rail-empty-state"
      >
        <ptah-state-panel
          state="empty"
          density="compact"
          [icon]="liveIcon"
          body="Start a command to see live agent output."
        />
      </section>
    } @else {
      @defer (on immediate) {
        <ptah-chat-empty-state-view
          [tabId]="tabId()"
          [showReadiness]="showReadiness()"
          (promptSelected)="promptSelected.emit($event)"
          (resumeRequested)="resumeRequested.emit($event)"
        />
      }
    }
  `,
})
export class ChatEmptyStateComponent {
  protected readonly railChrome =
    inject(SESSION_EMBED_CHROME, { optional: true }) === 'rail';
  protected readonly liveIcon = Radio;
  readonly tabId = input<string | null>(null);
  readonly showReadiness = input(false);
  readonly promptSelected = output<string>();
  readonly resumeRequested = output<string>();
}
