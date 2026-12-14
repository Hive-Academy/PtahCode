import { CONNECTION_DISPLAY_NAMES } from '@ptah-extension/shared';
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, Injector, OnInit, afterNextRender, computed, inject, signal, viewChild } from '@angular/core';
import { Eye, EyeOff, LucideAngularModule } from 'lucide-angular';
import { ClaudeRpcService, ProvidersSettingsStateService } from '@ptah-extension/core';
import { PtahButtonDirective, PtahFieldComponent, PtahIconButtonDirective, PtahInputDirective } from '@ptah-extension/ui';
import { SettingsSaveFeedbackService, type SettingsGenericWriteResult } from '../../feedback/settings-save-feedback.service';
import { KEY_UNREADABLE_TEXT } from '../provider-connection-card.state';

// Gemini API keeps its existing native secret-store slot across the drawer move.
const GEMINI_KEY_SLOT = 'antigravity';

type KeyStatus =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error' }
  | { readonly kind: 'unreadable' }
  | { readonly kind: 'none' }
  | { readonly kind: 'stored'; readonly hint: string | null };

const STATUS_FAILED = 'Could not read the saved Gemini API key.';
const SAVE_FAILED = 'Could not save the Gemini API key. Nothing was saved. Your entry is still in the field; try again.';
const DELETE_FAILED = 'Could not remove the Gemini API key.';

@Component({
  selector: 'ptah-gemini-api-key-block',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideAngularModule, PtahButtonDirective, PtahFieldComponent, PtahIconButtonDirective, PtahInputDirective],
  template: `
    <section class="space-y-[var(--ptah-gap-controls)] rounded border border-base-300 bg-base-200 p-[var(--ptah-card-padding-sm)] text-sm" aria-labelledby="gemini-api-key-heading"
      data-testid="gemini-api-key-block">
      <p id="gemini-api-key-heading" class="font-semibold text-base-content">Gemini API key</p>
      <p class="text-xs text-base-content-muted" data-testid="gemini-api-key-description">
        <span [attr.data-testid]="status().kind === 'stored' ? 'gemini-api-key-billing' : null">
          Pay-as-you-go: Google bills this key's usage to its API account.
        </span>
      </p>
      @switch (status().kind) {
        @case ('loading') {
          <p role="status" class="text-xs text-base-content-muted" data-testid="gemini-api-key-status">Checking for a saved key...</p>
        }
        @case ('error') {
          <p role="alert" class="text-xs text-base-content" data-testid="gemini-api-key-status">{{ STATUS_FAILED }}</p>
          <button type="button" ptahButton size="xs" [disabled]="saving() || replacing() || confirmingDelete()" (click)="loadStatus()" data-testid="gemini-api-key-retry">Retry</button>
        }
        @case ('unreadable') {
          <p role="alert" class="text-xs text-base-content" data-testid="gemini-api-key-status">{{ KEY_UNREADABLE_TEXT }}</p>
          <button type="button" ptahButton size="xs" [disabled]="saving() || replacing() || confirmingDelete()" (click)="loadStatus()" data-testid="gemini-api-key-retry">Retry</button>
        }
        @case ('none') {
          <p role="status" class="flex items-center gap-[var(--ptah-gap-label)] text-xs text-base-content" data-testid="gemini-api-key-status">
            <span class="h-2 w-2 shrink-0 rounded-full bg-base-300" aria-hidden="true"></span>
            No key saved. {{ names['gemini-api'] }} needs a key to run.
          </p>
        }
        @case ('stored') {
          @if (hint(); as keyHint) {
            <p role="status" class="flex items-center gap-[var(--ptah-gap-label)] text-xs text-base-content" data-testid="gemini-api-key-status">
              <span class="h-2 w-2 shrink-0 rounded-full bg-success" aria-hidden="true"></span>
              <span class="select-none font-mono">{{ keyHint }}</span>
            </p>
          }
        }
      }

      @if (writeError(); as message) {
        <p class="text-xs text-base-content" role="alert">{{ message }}</p>
      }
      @if (editing()) {
        <div class="relative">
          <ptah-field label="Gemini API key" hint="Saved encrypted on this machine.">
            <input #keyInput ptahInput [readOnly]="saving()" id="gemini-api-key-input" [type]="keyVisible() ? 'text' : 'password'" tone="mono" class="w-full pr-[calc(var(--ptah-control-h-sm)+var(--ptah-gap-heading))]"
              autocomplete="off" spellcheck="false" placeholder="Paste the API key" [value]="keyDraft()" (input)="onKeyInput($event)"
              (keydown.enter)="$event.preventDefault(); save()" data-testid="gemini-api-key-input" />
          </ptah-field>
          <span class="absolute right-1 top-1">
            <button type="button" ptahIconButton size="sm" [label]="keyVisible() ? 'Hide API key' : 'Show API key'"
              [attr.aria-pressed]="keyVisible()" (click)="keyVisible.set(!keyVisible())" data-testid="gemini-api-key-visibility">
              <lucide-angular [img]="keyVisible() ? EyeOffIcon : EyeIcon" class="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </span>
        </div>
        <div class="flex flex-wrap gap-[var(--ptah-gap-controls)]">
          <button type="button" ptahButton variant="primary" [disabled]="!keyDraft().trim()" [busy]="saving()" (click)="save()"
            data-testid="gemini-api-key-save">Save key</button>
          @if (replacing()) {
            <button type="button" ptahButton variant="ghost" [disabled]="saving()" (click)="cancelReplace()" data-testid="gemini-api-key-cancel">Cancel</button>
          }
        </div>
      } @else if (confirmingDelete()) {
        <div role="group" aria-label="Confirm remove Gemini API key" class="space-y-[var(--ptah-gap-controls)] rounded border border-base-300 p-[var(--ptah-card-padding-sm)]"
          data-testid="gemini-api-key-delete-confirm">
          <p class="text-xs text-base-content">Remove the Gemini API key?</p>
          <p class="text-xs text-base-content">{{ names['gemini-api'] }} stops working. {{ names['antigravity-cli'] }} keeps using your CLI sign-in.</p>
          <div class="flex gap-[var(--ptah-gap-controls)]">
            <button type="button" ptahButton variant="ghost" tone="danger" size="sm" [busy]="saving()"
              #confirmButton (click)="remove()" data-testid="gemini-api-key-delete-confirm-button">Remove key</button>
            <button type="button" ptahButton variant="ghost" [disabled]="saving()" (click)="cancelDelete()">Cancel</button>
          </div>
        </div>
      } @else if (status().kind === 'stored' || status().kind === 'unreadable') {
        <div class="flex flex-wrap gap-[var(--ptah-gap-controls)]">
          <button type="button" ptahButton [disabled]="saving()" #replaceButton (click)="startReplace()" data-testid="gemini-api-key-replace">Replace key</button>
          <button type="button" ptahButton variant="ghost" tone="danger" size="sm" [disabled]="saving()"
            #removeButton (click)="startDelete()" data-testid="gemini-api-key-delete">Remove key</button>
        </div>
      }
    </section>
  `,
})
export class GeminiApiKeyBlockComponent implements OnInit {
  protected readonly names = CONNECTION_DISPLAY_NAMES;
  private readonly rpc = inject(ClaudeRpcService);
  private readonly feedback = inject(SettingsSaveFeedbackService);

  private readonly state = inject(ProvidersSettingsStateService);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly keyInput = viewChild<ElementRef<HTMLInputElement>>('keyInput');
  private readonly replaceButton = viewChild<ElementRef<HTMLButtonElement>>('replaceButton');
  private readonly removeButton = viewChild<ElementRef<HTMLButtonElement>>('removeButton');
  private readonly confirmButton = viewChild<ElementRef<HTMLButtonElement>>('confirmButton');

  protected readonly writeError = signal<string | null>(null);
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
    this.destroyRef.onDestroy(() => this.clearDraft());
    void this.loadStatus();
  }

  /** `auth:getApiKeyStatus`: the `antigravity` row decides the status; no row means no key. */
  async loadStatus(): Promise<void> {
    this.status.set({ kind: 'loading' });
    try {
      const result = await this.rpc.call('auth:getApiKeyStatus', {});
      if (!result.isSuccess()) { this.status.set({ kind: 'error' }); return; }
      const entry = result.data.providers.find(row => row.provider === GEMINI_KEY_SLOT);
      const hint = entry?.keyHint && /^•••• .{4}$/u.test(entry.keyHint) ? entry.keyHint : null;
      this.status.set(entry?.keyUnreadable ? { kind: 'unreadable' }
        : entry?.hasApiKey ? { kind: 'stored', hint } : { kind: 'none' });
    } catch {
      // degradation-audit: reported - a thrown transport error shows the same fixed status alert.
      this.status.set({ kind: 'error' });
    }
  }

  onKeyInput(event: Event): void {
    this.writeError.set(null);
    this.keyDraft.set((event.target as HTMLInputElement).value);
  }

  startReplace(): void {
    this.clearDraft();
    this.confirmingDelete.set(false);
    this.replacing.set(true);
    this.focusAfterRender(this.keyInput);
  }

  cancelReplace(): void {
    this.replacing.set(false);
    this.clearDraft();
    this.focusAfterRender(this.replaceButton);
  }

  startDelete(): void {
    this.confirmingDelete.set(true);
    this.focusAfterRender(this.confirmButton);
  }

  cancelDelete(): void {
    this.writeError.set(null);
    this.confirmingDelete.set(false);
    this.focusAfterRender(this.removeButton);
  }

  async save(): Promise<void> {
    const apiKey = this.keyDraft().trim();
    if (!this.editing() || !apiKey || this.saving()) return;
    this.writeError.set(null);
    const result = await this.feedback.saveGeneric({
      label: 'Gemini API key', write: () => this.writeKey(apiKey), undo: null,
    });
    if (result === 'saved') {
      this.clearDraft();
      this.replacing.set(false);
      this.status.set({ kind: 'stored', hint: null });
      this.focusAfterRender(this.replaceButton);
      await this.state.refreshConnections();
    } else {
      this.writeError.set(SAVE_FAILED);
      this.focusAfterRender(this.keyInput);
    }
  }

  async remove(): Promise<void> {
    if (!this.confirmingDelete() || this.saving()) return;
    this.writeError.set(null);
    const result = await this.feedback.saveGeneric({
      label: 'removal of the Gemini API key', write: () => this.deleteKey(), undo: null,
    });
    if (result === 'saved') {
      this.confirmingDelete.set(false);
      this.clearDraft();
      this.status.set({ kind: 'none' });
      this.focusAfterRender(this.keyInput);
      await this.state.refreshConnections();
    } else {
      this.writeError.set(DELETE_FAILED);
      this.focusAfterRender(this.confirmButton);
    }
  }

  private focusAfterRender(target: () => ElementRef<HTMLElement> | undefined): void {
    if (this.destroyRef.destroyed) return;
    afterNextRender(() => target()?.nativeElement.focus(), { injector: this.injector });
  }

  private async writeKey(apiKey: string): Promise<SettingsGenericWriteResult> {
    try {
      const result = await this.rpc.call('auth:setApiKey', { provider: GEMINI_KEY_SLOT, apiKey });
      if (!result.isSuccess() || !result.data.success) return { ok: false, message: SAVE_FAILED };
      return { ok: true };
    } catch {
      return { ok: false, message: SAVE_FAILED };
    }
  }

  private async deleteKey(): Promise<SettingsGenericWriteResult> {
    try {
      const result = await this.rpc.call('auth:deleteStoredKey', { providerId: GEMINI_KEY_SLOT });
      if (!result.isSuccess() || !result.data.success) return { ok: false, message: DELETE_FAILED };
      return { ok: true, message: `Gemini API key removed. ${CONNECTION_DISPLAY_NAMES['antigravity-cli']} still uses your CLI sign-in.` };
    } catch {
      return { ok: false, message: DELETE_FAILED };
    }
  }

  private clearDraft(): void {
    this.writeError.set(null);
    this.keyDraft.set('');
    this.keyVisible.set(false);
  }
}
