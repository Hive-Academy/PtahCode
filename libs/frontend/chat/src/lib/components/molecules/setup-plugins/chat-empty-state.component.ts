import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
} from '@angular/core';
import {
  BotTabStateStore,
  TabManagerService,
} from '@ptah-extension/chat-state';
import { PtahStatePanelComponent } from '@ptah-extension/ui';
import { Bot, Radio } from 'lucide-angular';
import { SESSION_EMBED_CHROME } from '../../../tokens/session-embed-chrome.token';
import {
  botDisplayName,
  botUnavailableText,
} from '../bot-tab-banner/bot-tab-labels';
import { ChatEmptyStateViewComponent } from './chat-empty-state-screen.component';

/**
 * Eager shell only: vitals and their data sources belong to the deferred view.
 * The Command Center rail (`chrome="rail"`) gets a one-sentence state panel instead
 * of the chat hero, so it never loads the view or binds its vitals (DQ-01).
 * A bot tab gets the bot's own panel: the hero belongs to the orchestrator.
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
    } @else if (botPanel(); as panel) {
      <section
        class="px-3"
        [attr.aria-label]="'New conversation with ' + panel.name"
        data-testid="bot-empty-state"
      >
        <ptah-state-panel
          state="empty"
          [icon]="botIcon"
          [title]="panel.name"
          [body]="panel.body"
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
  protected readonly botIcon = Bot;
  private readonly tabs = inject(TabManagerService);
  private readonly botState = inject(BotTabStateStore);
  readonly tabId = input<string | null>(null);
  readonly showReadiness = input(false);
  readonly promptSelected = output<string>();
  readonly resumeRequested = output<string>();

  protected readonly botPanel = computed(() => {
    const id = this.tabId();
    const tab = id && this.tabs.findTabByIdAcrossWorkspaces(id)?.tab;
    if (!tab) return null;
    const name = botDisplayName(tab, this.botState.snapshotForTab(tab));
    if (name === null) return null;
    const unavailable = this.botState.unavailability(tab);
    return {
      name,
      body: unavailable
        ? botUnavailableText(unavailable)
        : 'Type a message to start. Rules and memory of this bot apply.',
    };
  });
}
