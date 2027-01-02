/**
 * EffortSelectorComponent - main chat's reasoning-effort pill.
 *
 * The tab container for `ComposerEffortPickerComponent`: it resolves the
 * effective effort of the tab (canvas tile or active main-panel tab) from
 * `EffortStateService` and `TabManagerService`, renders the shared picker and
 * stores a pick as the tab's override.
 */

import {
  Component,
  computed,
  output,
  inject,
  ChangeDetectionStrategy,
} from '@angular/core';
import { type EffortLevel } from '@ptah-extension/shared';
import { EffortStateService } from '@ptah-extension/core';
import {
  BotTabStateStore,
  TabManagerService,
  resolveTabEffort,
} from '@ptah-extension/chat-state';
import { SESSION_CONTEXT } from '../../../tokens/session-context.token';
import { BOT_MANAGED_SETTING_REASON } from '../bot-tab-banner/bot-tab-labels';
import {
  COMPOSER_EFFORT_OPTIONS,
  ComposerEffortPickerComponent,
  type ComposerEffortOption,
} from '../composer-controls/composer-effort-picker.component';

@Component({
  selector: 'ptah-effort-selector',
  imports: [ComposerEffortPickerComponent],
  template: `
    @if (effortAvailable()) {
      <ptah-composer-effort-picker
        [selectedId]="effectiveEffort()"
        [disabledReason]="managedReason()"
        (selected)="selectEffort($event)"
      />
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EffortSelectorComponent {
  private readonly effortState = inject(EffortStateService);
  private readonly tabManager = inject(TabManagerService);
  private readonly botTabState = inject(BotTabStateStore);
  private readonly _sessionContext = inject(SESSION_CONTEXT, {
    optional: true,
  });

  /**
   * The tab this selector controls: the canvas tile's tab when present,
   * otherwise the active main-panel tab.
   */
  private readonly contextTab = computed(() => {
    const contextTabId = this._sessionContext?.();
    return contextTabId
      ? this.tabManager.tabs().find((t) => t.id === contextTabId)
      : this.tabManager.activeTab();
  });

  /** Set for a bot tab: its effort comes from the bot, not from this picker. */
  protected readonly managedReason = computed(() =>
    this.contextTab()?.bot ? BOT_MANAGED_SETTING_REASON : null,
  );

  readonly effortAvailable = computed(() => {
    const tab = this.contextTab();
    if (tab?.providerId !== 'ptah-pi') return true;
    const stats = tab.sessionStats;
    return (
      !!stats &&
      stats.sessionId === tab.claudeSessionId &&
      'piSetEffort' in stats &&
      stats.piSetEffort === true
    );
  });

  /**
   * Effective effort for this context. It follows the same rule as the send
   * path (`resolveTabEffort`): tab override, then the effort of the session,
   * then the global selection.
   * Three-state semantics on TabState:
   *   undefined = not set (follow session or global), null = explicitly SDK default, EffortLevel = override
   * A bot tab shows the effort of the bot's active run, never the global one.
   */
  readonly effectiveEffort = computed((): EffortLevel | '' => {
    const tab = this.contextTab();
    if (tab?.bot) {
      const effort =
        this.botTabState.snapshotForTab(tab)?.activeRun?.config?.effort;
      return (
        COMPOSER_EFFORT_OPTIONS.find((option) => option.value === effort)
          ?.value ?? ''
      );
    }
    return resolveTabEffort(tab, this.effortState.currentEffort()).effort ?? '';
  });

  readonly effortChanged = output<EffortLevel | undefined>();

  /**
   * Select effort level for the session of this tab only. The choice is stored
   * on the tab. The send path applies it to the next turn of that session, so
   * other tabs and the global selection stay as they are.
   */
  selectEffort(option: Pick<ComposerEffortOption, 'value'>): void {
    if (!this.effortAvailable()) return;
    const effortValue = option.value === '' ? undefined : option.value;

    this.effortChanged.emit(effortValue);

    const tabId = this.contextTab()?.id;
    if (tabId) {
      this.tabManager.setOverrideEffort(tabId, effortValue ?? null);
    }
  }
}
