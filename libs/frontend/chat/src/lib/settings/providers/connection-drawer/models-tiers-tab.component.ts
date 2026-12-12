import { ChangeDetectionStrategy, Component, computed, effect, inject, input, untracked } from '@angular/core';
import { credentialLabels, ProvidersSettingsStateService, type ProvidersConnection } from '@ptah-extension/core';
import { PROVIDER_MODELS_LOADER, type ProviderModelsLoader, ProviderModelPickerComponent, type ProviderModelSelection, PtahButtonDirective } from '@ptah-extension/ui';
import { CONNECTION_DISPLAY_NAMES, modelListErrorText, modelListNoticeText, isNativeApiProviderId, toCatalogueProviderId, type ProviderModelTier } from '@ptah-extension/shared';
import { SettingsSaveFeedbackService } from '../../feedback/settings-save-feedback.service';
import { SettingsToastComponent } from '../../feedback/settings-toast.component';
import { nativeModelsNote } from './connection-kind';

/** Keep the shared picker and catalogue request intact, but point to this drawer's own tab. */
function drawerModelsLoader(): ProviderModelsLoader {
  const loader = inject(PROVIDER_MODELS_LOADER, { skipSelf: true });
  return {
    async listModels(id) {
      const result = await loader.listModels(id);
      const reason = result.failureReason;
      if (!isNativeApiProviderId(id) || !reason) return result;

      const name = CONNECTION_DISPLAY_NAMES[id];
      const inDrawer = (text: string) => text.replace('in Settings', 'on the Credentials tab');
      if (result.error) return { ...result, error: inDrawer(modelListErrorText(reason, name)) };
      if (result.notice) return { ...result, notice: inDrawer(modelListNoticeText(reason, name, result.savedAt ?? NaN)) };
      return result;
    },
  };
}

interface TierRow {
  readonly tier: ProviderModelTier;
  readonly label: string;
  readonly hint: string;
}

const TIER_ROWS: readonly TierRow[] = [
  { tier: 'sonnet', label: 'Sonnet tier', hint: 'General work and coding' },
  { tier: 'opus', label: 'Opus tier', hint: 'Deep reasoning' },
  { tier: 'haiku', label: 'Haiku tier', hint: 'Fast subagents and triage' },
];

/**
 * Main-agent tiers apply to every connection except native Claude auth, which keeps the SDK's own model
 * defaults (the wizard's `tiersApply`, and `connectProvider` writes no tiers for them).
 */
export function tiersApply(connection: Pick<ProvidersConnection, 'id' | 'authMode'>): boolean {
  return connection.id !== 'anthropic' && connection.authMode !== 'cli';
}

/**
 * Drawer tab "Models & Tiers" (plan :659-665, prototype drawer Tab 3). One searchable picker per tier
 * (#34, with the tool-use summary #38 and the "Not listed? Enter a model ID" entry #35), saved on
 * selection through `SettingsSaveFeedbackService` with Undo (D2). Every `write`/`undo` is a
 * `ProvidersSettingsStateService.setMainAgentTier` call (Batch 17 review constraint): an empty model
 * clears the tier back to the provider default. An API connection that shares a model catalogue with its CLI
 * sibling reads and writes the catalogue's tiers (`toCatalogueProviderId`); labels and the picker keep the
 * connection's own identity.
 *
 * The page toast sits outside the drawer's focus trap, so the same toast (with Undo) also renders
 * inline here (`<ptah-settings-toast [inline]>`), where a keyboard user can reach it.
 */
@Component({
  selector: 'ptah-connection-models-tab',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: PROVIDER_MODELS_LOADER, useFactory: drawerModelsLoader }],
  imports: [ProviderModelPickerComponent, SettingsToastComponent, PtahButtonDirective],
  template: `
    <div class="space-y-4 text-sm" data-testid="connection-models">
      @if (!applies()) {
        <p class="rounded border border-base-300 bg-base-200 p-3 text-xs text-base-content" data-testid="models-native-note">
          {{ nativeNote() }}
        </p>
      } @else {
        <div class="flex items-center justify-between gap-3">
          <span class="font-semibold text-base-content">Tier model mapping</span>
          <span class="text-xs text-base-content-muted">Saved on selection</span>
        </div>
        @if (sharedModelsNote(); as note) {
          <p class="text-xs text-base-content-muted" data-testid="models-shared-note">{{ note }}</p>
        }
        @switch (tiers().status) {
          @case ('error') {
            <div role="alert" class="space-y-2 rounded border border-base-300 p-3 text-xs" data-testid="models-error">
              <p class="text-base-content">Could not load the tier mapping for this connection.</p>
              <button type="button" ptahButton size="xs" (click)="load()">Retry</button>
            </div>
          }
          @default {
            @if (!tiers().data) {
              <div class="space-y-2" aria-busy="true" data-testid="models-skeleton">
                <span class="skeleton block h-10 w-full"></span>
                <span class="skeleton block h-10 w-full"></span>
                <span class="skeleton block h-10 w-full"></span>
              </div>
            } @else {
              <ul class="space-y-2 rounded border border-base-300 bg-base-200/50 p-3">
                @for (row of rows; track row.tier) {
                  <li class="space-y-1.5 border-b border-base-300 pb-2 last:border-b-0 last:pb-0" [attr.data-tier]="row.tier">
                    <div class="flex items-start justify-between gap-3">
                      <div class="min-w-0">
                        <p class="font-semibold text-base-content">{{ row.label }} <span class="font-normal text-base-content-muted">· {{ row.hint }}</span></p>
                        <p class="text-xs text-base-content-muted" [attr.data-testid]="'models-current-' + row.tier">
                          Mapped to: <span class="font-mono text-base-content">{{ current(row.tier) || 'Provider default' }}</span>
                        </p>
                      </div>
                      @if (current(row.tier)) {
                        <button type="button" ptahButton variant="ghost" size="xs" class="shrink-0" [busy]="feedback.saving()" [disabled]="contextUnavailable()"
                          [attr.aria-label]="'Reset ' + row.label + ' to the provider default'" (click)="save(row, '')"
                          [attr.data-testid]="'models-default-' + row.tier">Default</button>
                      }
                    </div>
                    <ptah-provider-model-picker [label]="row.label + ' model'" [fixedProvider]="connection().id" [provider]="connection().id"
                      [model]="current(row.tier)" [defaultTier]="row.tier" [searchable]="true" [disabled]="busy()"
                      (selectionChange)="onSelect(row, $event)" [attr.data-testid]="'models-picker-' + row.tier" />
                  </li>
                }
              </ul>
            }
          }
        }
      }
      <ptah-settings-toast [inline]="true" />
    </div>
  `,
})
export class ModelsTiersTabComponent {
  private readonly state = inject(ProvidersSettingsStateService);
  protected readonly feedback = inject(SettingsSaveFeedbackService);
  readonly connection = input.required<ProvidersConnection>();

  protected readonly rows = TIER_ROWS;
  protected readonly applies = computed(() => tiersApply(this.connection()));
  protected readonly nativeNote = computed(() => nativeModelsNote(this.connection()));
  protected readonly tiers = this.state.tiers;
  /** A save runs (D3), or the settings sources a save is reviewed against are not loaded yet. */
  protected readonly busy = computed(() => this.feedback.saving() || this.state.reviewContext() === null);
  protected readonly contextUnavailable = computed(() => this.state.reviewContext() === null);
  private readonly connectionId = computed(() => this.connection().id);
  /** F5.3: set for an API connection that takes its models from a CLI sibling's catalogue. */
  protected readonly sharedModelsNote = computed(() => {
    const id = this.connectionId();
    if (!isNativeApiProviderId(id)) return null;
    const catalogueId = toCatalogueProviderId(id);
    const sibling = catalogueId === id ? null : credentialLabels(catalogueId)?.name;
    return sibling ? `Same models as ${sibling}. Usage and limits are tracked separately.` : null;
  });

  constructor() {
    // The main-agent tiers of THIS connection; `refreshTiers` blanks another provider's mapping first.
    effect(() => {
      this.connectionId();
      if (this.applies()) untracked(() => this.load());
    });
  }

  protected load(): void {
    void this.state.refreshTiers({ providerId: toCatalogueProviderId(this.connection().id), scope: 'mainAgent' });
  }

  protected current(tier: ProviderModelTier): string {
    return this.tiers().data?.[tier] ?? '';
  }

  protected onSelect(row: TierRow, selection: ProviderModelSelection): void {
    if (selection.model === this.current(row.tier)) return;
    void this.save(row, selection.model);
  }

  /** Saves on selection; Undo writes the value the tier had before, through the same state method. */
  protected async save(row: TierRow, model: string): Promise<void> {
    const providerId = toCatalogueProviderId(this.connection().id);
    const previous = this.current(row.tier);
    const context = this.state.reviewContext();
    if (!context) return;
    await this.feedback.save({
      label: `${this.connection().name} ${row.label.toLowerCase()} model`,
      scope: 'global',
      write: () => this.state.setMainAgentTier(providerId, row.tier, model, context),
      undo: () => this.state.setMainAgentTier(providerId, row.tier, previous, context),
    });
  }
}
