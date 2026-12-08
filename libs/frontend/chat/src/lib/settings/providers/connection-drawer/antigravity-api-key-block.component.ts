import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { Eye, EyeOff, LucideAngularModule } from 'lucide-angular';
import { ClaudeRpcService } from '@ptah-extension/core';
import { PtahButtonDirective, PtahFieldComponent, PtahIconButtonDirective, PtahInputDirective } from '@ptah-extension/ui';
import { SettingsSaveFeedbackService, type SettingsGenericWriteResult } from '../../feedback/settings-save-feedback.service';
import { KEY_UNREADABLE_TEXT } from '../provider-connection-card.state';

/**
 * The secret-store slot the host reads the Antigravity key from (`getProviderKey('antigravity')`). Not the
 * registry id `antigravity-cli`.
 */
export const ANTIGRAVITY_API_KEY_PROVIDER_ID = 'antigravity';

type KeyStatus =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error' }
  | { readonly kind: 'unreadable' }
  | { readonly kind: 'none' }
  | { readonly kind: 'stored'; readonly hint: string | null };

const STATUS_FAILED = 'Could not read the stored Gemini API key.';
const SAVE_FAILED = 'Could not save the Gemini API key.';
const DELETE_FAILED = 'Could not remove the Gemini API key.';

/**
 * Optional Gemini API key for Antigravity (#1582). The host passes it to `agy` as its Gemini API key
 * sign-in; the Antigravity account sign-in itself is not changed. Talks to the generic `auth:*` key RPCs
 * with the fixed id `antigravity`; it is not a registry connection.
 */
@Component({
  selector: 'ptah-antigravity-api-key-block',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideAngularModule, PtahButtonDirective, PtahFieldComponent, PtahIconButtonDirective, PtahInputDirective],
  template: `
    <section class="space-y-[var(--ptah-gap-controls)] rounded border border-base-300 bg-base-200 p-[var(--ptah-card-padding-sm)] text-sm" aria-labelledby="antigravity-api-key-heading"
      data-testid="antigravity-api-key-block">
      <p id="antigravity-api-key-heading" class="font-semibold text-base-content">Gemini API key</p>
      <p class="text-xs text-base-content-muted" data-testid="antigravity-api-key-description">
        Optional. Use a Gemini API key instead of your Antigravity sign-in. Google bills the key's usage to its API account.
      </p>
      @switch (status().kind) {
        @case ('loading') {
          <p role="status" class="text-xs text-base-content-muted" data-testid="antigravity-api-key-status">Checking for a stored key...</p>
        }
        @case ('error') {
          <p role="alert" class="text-xs text-base-content" data-testid="antigravity-api-key-status">{{ STATUS_FAILED }}</p>
          <button type="button" ptahButton size="xs" (click)="loadStatus()" data-testid="antigravity-api-key-retry">Retry</button>
        }
        @case ('unreadable') {
          <p role="alert" class="text-xs text-base-content" data-testid="antigravity-api-key-status">{{ KEY_UNREADABLE_TEXT }}</p>
          <button type="button" ptahButton size="xs" (click)="loadStatus()" data-testid="antigravity-api-key-retry">Retry</button>
        }
        @case ('none') {
          <p class="flex items-center gap-[var(--ptah-gap-label)] text-xs text-base-content" data-testid="antigravity-api-key-status">
            <span class="h-2 w-2 shrink-0 rounded-full bg-base-300" aria-hidden="true"></span>
            No API key saved. Antigravity uses its own sign-in.
          </p>
        }
        @case ('stored') {
          <p class="flex items-center gap-[var(--ptah-gap-label)] text-xs text-base-content" data-testid="antigravity-api-key-status">
            <span class="h-2 w-2 shrink-0 rounded-full bg-success" aria-hidden="true"></span>
            API key saved
            @if (hint(); as keyHint) { <span class="select-none font-mono">{{ keyHint }}</span> }
          </p>
          <p class="text-xs text-base-content" data-testid="antigravity-api-key-billing">Billing: API key · pay-as-you-go.</p>
        }
      }

      @if (editing()) {
        <div class="relative">
          <ptah-field label="Gemini API key" hint="Stored encrypted on this device.">
            <input ptahInput id="antigravity-api-key-input" [type]="keyVisible() ? 'text' : 'password'" tone="mono" class="w-full pr-[calc(var(--ptah-control-h-xs)+var(--ptah-gap-heading))]"
              autocomplete="off" spellcheck="false" placeholder="Paste the API key" [value]="keyDraft()" (input)="onKeyInput($event)"
              (keydown.enter)="save()" data-testid="antigravity-api-key-input" />
          </ptah-field>
          <span class="absolute right-1 top-1">
            <button type="button" ptahIconButton size="xs" [label]="keyVisible() ? 'Hide API key' : 'Show API key'"
              [attr.aria-pressed]="keyVisible()" (click)="keyVisible.set(!keyVisible())" data-testid="antigravity-api-key-visibility">
              <lucide-angular [img]="keyVisible() ? EyeOffIcon : EyeIcon" class="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </span>
        </div>
        <div class="flex flex-wrap gap-[var(--ptah-gap-controls)]">
          <button type="button" ptahButton variant="primary" [disabled]="!keyDraft().trim() || saving()" (click)="save()"
            data-testid="antigravity-api-key-save">Save key</button>
          @if (replacing()) {
            <button type="button" ptahButton variant="ghost" (click)="cancelReplace()" data-testid="antigravity-api-key-cancel">Cancel</button>
          }
        </div>
      } @else if (confirmingDelete()) {
        <div role="group" aria-label="Confirm remove Gemini API key" class="space-y-[var(--ptah-gap-controls)] rounded border border-base-300 p-[var(--ptah-card-padding-sm)]"
          data-testid="antigravity-api-key-delete-confirm">
          <p class="text-xs text-base-content">Remove the stored Gemini API key? Antigravity then uses its own sign-in.</p>
          <div class="flex gap-[var(--ptah-gap-controls)]">
            <button type="button" ptahButton variant="ghost" tone="danger" size="sm" [disabled]="saving()"
              (click)="remove()" data-testid="antigravity-api-key-delete-confirm-button">Remove key</button>
            <button type="button" ptahButton variant="ghost" (click)="confirmingDelete.set(false)">Cancel</button>
          </div>
        </div>
      } @else if (status().kind === 'stored' || status().kind === 'unreadable') {
        <div class="flex flex-wrap gap-[var(--ptah-gap-controls)]">
          <button type="button" ptahButton [disabled]="saving()" (click)="startReplace()" data-testid="antigravity-api-key-replace">Replace key</button>
          <button type="button" ptahButton variant="ghost" tone="danger" size="sm" [disabled]="saving()"
            (click)="confirmingDelete.set(true)" data-testid="antigravity-api-key-delete">Remove key</button>
        </div>
      }
    </section>
  `,
})
export class AntigravityApiKeyBlockComponent implements OnInit {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly feedback = inject(SettingsSaveFeedbackService);

  protected readonly STATUS_FAILED = STATUS_FAILED;
  protected readonly KEY_UNREADABLE_TEXT = KEY_UNREADABLE_TEXT;
  protected readonly EyeIcon = Eye;
  protected readonly EyeOffIcon = EyeOff;

  readonly status = signal<KeyStatus>({ kind: 'loading' });
  readonly keyDraft = signal('');
  readonly keyVisible = signal(false);
  readonly replacing = signal(false);
  readonly confirmingDelete = signal(false);
  readonly saving = this.feedback.saving;
  readonly hint = computed(() => { const status = this.status(); return status.kind === 'stored' ? status.hint : null; });
  /** The key form shows when no key is stored, or while one is being replaced. */
  readonly editing = computed(() => this.status().kind === 'none' || this.replacing());

  ngOnInit(): void {
    void this.loadStatus();
  }

  /** `auth:getApiKeyStatus`: the `antigravity` row decides the status; no row means no key. */
  async loadStatus(): Promise<void> {
    this.status.set({ kind: 'loading' });
    try {
      const result = await this.rpc.call('auth:getApiKeyStatus', {});
      if (!result.isSuccess()) { this.status.set({ kind: 'error' }); return; }
      const entry = result.data.providers.find(row => row.provider === ANTIGRAVITY_API_KEY_PROVIDER_ID);
      this.status.set(entry?.keyUnreadable ? { kind: 'unreadable' }
        : entry?.hasApiKey ? { kind: 'stored', hint: entry.keyHint ?? null } : { kind: 'none' });
    } catch {
      // degradation-audit: reported - a thrown transport error shows the same fixed status alert.
      this.status.set({ kind: 'error' });
    }
  }

  onKeyInput(event: Event): void {
    this.keyDraft.set((event.target as HTMLInputElement).value);
  }

  startReplace(): void {
    this.confirmingDelete.set(false);
    this.replacing.set(true);
  }

  cancelReplace(): void {
    this.replacing.set(false);
    this.clearDraft();
  }

  async save(): Promise<void> {
    const apiKey = this.keyDraft().trim();
    if (!apiKey || this.saving()) return;
    await this.feedback.saveGeneric({ label: 'Gemini API key', write: () => this.writeKey(apiKey), undo: null });
  }

  async remove(): Promise<void> {
    if (this.saving()) return;
    await this.feedback.saveGeneric({ label: 'removal of the Gemini API key', write: () => this.deleteKey(), undo: null });
  }

  private async writeKey(apiKey: string): Promise<SettingsGenericWriteResult> {
    try {
      const result = await this.rpc.call('auth:setApiKey', { provider: ANTIGRAVITY_API_KEY_PROVIDER_ID, apiKey });
      if (!result.isSuccess() || !result.data.success) return { ok: false, message: SAVE_FAILED };
      this.status.set({ kind: 'stored', hint: null });
      this.replacing.set(false);
      this.clearDraft();
      return { ok: true };
    } catch {
      return { ok: false, message: SAVE_FAILED };
    }
  }

  private async deleteKey(): Promise<SettingsGenericWriteResult> {
    try {
      const result = await this.rpc.call('auth:deleteStoredKey', { providerId: ANTIGRAVITY_API_KEY_PROVIDER_ID });
      if (!result.isSuccess() || !result.data.success) return { ok: false, message: DELETE_FAILED };
      this.confirmingDelete.set(false);
      this.status.set({ kind: 'none' });
      return { ok: true };
    } catch {
      return { ok: false, message: DELETE_FAILED };
    }
  }

  private clearDraft(): void {
    this.keyDraft.set('');
    this.keyVisible.set(false);
  }
}
