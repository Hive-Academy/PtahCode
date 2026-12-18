import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, inject, signal, viewChild } from '@angular/core';
import { Eye, EyeOff, LucideAngularModule } from 'lucide-angular';
import { ClaudeRpcService, ProvidersSettingsStateService } from '@ptah-extension/core';
import { PtahButtonDirective, PtahFieldComponent, PtahIconButtonDirective, PtahInputDirective } from '@ptah-extension/ui';
import { SettingsSaveFeedbackService, type SettingsGenericWriteResult } from '../../feedback/settings-save-feedback.service';
import { KEY_UNREADABLE_TEXT } from '../provider-connection-card.state';

const STALE = 'The saved key changed. Check its status and try again.';

@Component({
  selector: 'ptah-codex-api-key-block',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideAngularModule, PtahButtonDirective, PtahFieldComponent, PtahIconButtonDirective, PtahInputDirective],
  template: `
    <section class="space-y-[var(--ptah-gap-controls)] rounded border border-base-300 bg-base-200 p-[var(--ptah-card-padding-sm)] text-sm"
      aria-labelledby="codex-api-key-heading" data-testid="codex-api-key-block">
      <p id="codex-api-key-heading" class="font-semibold text-base-content">OpenAI API key</p>
      <p class="text-xs text-base-content-muted">
        Ptah stores this key. Only Codex (API) uses it. Your ChatGPT sign-in stays the same.
      </p>
      <p class="text-xs text-base-content-muted" data-testid="codex-api-key-billing">
        OpenAI bills this key for token use. Ptah shows token spend only. There are no plan limits.
      </p>
      @if (key()?.codexHome?.homeAccount === 'apiKey') {
        <div class="space-y-[var(--ptah-gap-label)] rounded border border-base-300 p-[var(--ptah-card-padding-sm)] text-xs"
          data-testid="codex-api-key-migration">
          <p>The shared Codex home still has an old Codex CLI API login. Codex (API) now uses the key saved in Ptah.</p>
          <p>Sign in with ChatGPT on Codex (subscription) or run <code>codex logout</code> in your own terminal.
            Ptah does not sign you out.</p>
        </div>
      }
      @if (error(); as message) {
        <p role="alert" class="text-xs">{{ message }}</p>
      }
      @if (!key() && settings.connections().status === 'loading') {
        <p role="status" class="text-xs">Checking for a saved key...</p>
      } @else if (key()?.nativeUnavailable) {
        <p role="alert" class="text-xs">Secure storage is unavailable on this host. Ptah cannot save an API key.</p>
      } @else if (key()?.keyRevision === undefined || settings.connections().status === 'error') {
        <p role="alert" class="text-xs">Could not read the key status.</p>
        <button type="button" ptahButton size="xs" [disabled]="busy()" (click)="retry()" data-testid="codex-api-key-retry">Retry</button>
      } @else {
        @if (key()?.keyUnreadable) {
          <p role="alert" class="text-xs">{{ unreadable }}</p>
          <button type="button" ptahButton size="xs" [disabled]="busy()" (click)="retry()" data-testid="codex-api-key-retry">Retry</button>
        } @else if (mode() !== 'remove') {
          <p role="status" class="text-xs" data-testid="codex-api-key-status">
            {{ key()?.hasKey ? 'Key saved in Ptah.' : 'No key saved. Paste your OpenAI API key to use Codex (API).' }}
          </p>
        }
        @if (mode() === 'remove') {
          <div role="group" aria-label="Remove the OpenAI API key" class="space-y-[var(--ptah-gap-controls)]">
            <p class="text-xs text-base-content-muted">Remove this key from Ptah? Codex (API) needs a key to run.</p>
            <div class="flex flex-wrap gap-[var(--ptah-gap-controls)]">
              <button #confirm type="button" ptahButton variant="ghost" tone="danger" [busy]="busy()" (click)="write(true)" data-testid="codex-api-key-confirm">Remove key</button>
              <button type="button" ptahButton [disabled]="busy()" (click)="cancel()">Cancel</button>
            </div>
          </div>
        } @else if (!stored() || mode() === 'edit') {
          <div class="relative">
            <ptah-field label="Key" hint="Saved encrypted on this machine.">
              <input #field ptahInput id="codex-api-key-input" [type]="keyVisible() ? 'text' : 'password'" tone="mono"
                class="w-full pr-[calc(var(--ptah-control-h-xs)+var(--ptah-gap-heading))]" autocomplete="off" spellcheck="false"
                placeholder="sk-..." [readOnly]="busy()" (input)="onInput()"
                (keydown.enter)="$event.preventDefault(); write(false)" data-testid="codex-api-key-input" />
            </ptah-field>
            <span class="absolute right-1 top-1">
              <button type="button" ptahIconButton size="xs" [disabled]="busy()"
                [label]="keyVisible() ? 'Hide API key' : 'Show API key'" [attr.aria-pressed]="keyVisible()"
                (click)="keyVisible.set(!keyVisible())" data-testid="codex-api-key-visibility">
                <lucide-angular [img]="keyVisible() ? EyeOffIcon : EyeIcon" class="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </span>
          </div>
          <div class="flex flex-wrap gap-[var(--ptah-gap-controls)]">
            <button type="button" ptahButton variant="primary" [busy]="busy()" [disabled]="!hasDraft()"
              (click)="write(false)" data-testid="codex-api-key-save">Save key</button>
            @if (mode() === 'edit' || keyVisible()) {
              <button type="button" ptahButton [disabled]="busy()" (click)="cancel()">Cancel</button>
            }
          </div>
        } @else {
          <div class="flex flex-wrap gap-[var(--ptah-gap-controls)]">
            <button #replace type="button" ptahButton [disabled]="busy()" (click)="begin('edit')" data-testid="codex-api-key-replace">Replace key</button>
            <button #remove type="button" ptahButton variant="ghost" tone="danger" [disabled]="busy()" (click)="begin('remove')" data-testid="codex-api-key-delete">Remove key</button>
          </div>
        }
      }
    </section>
  `,
})
export class CodexApiKeyBlockComponent {
  protected readonly settings = inject(ProvidersSettingsStateService);
  private readonly rpc = inject(ClaudeRpcService);
  private readonly feedback = inject(SettingsSaveFeedbackService);
  private readonly injector = inject(Injector);
  private readonly destroy = inject(DestroyRef);
  private readonly field = viewChild<ElementRef<HTMLInputElement>>('field');
  private readonly replace = viewChild<ElementRef<HTMLButtonElement>>('replace');
  private readonly remove = viewChild<ElementRef<HTMLButtonElement>>('remove');
  private readonly confirm = viewChild<ElementRef<HTMLButtonElement>>('confirm');

  protected readonly EyeIcon = Eye;
  protected readonly EyeOffIcon = EyeOff;
  protected readonly keyVisible = signal(false);
  protected readonly unreadable = KEY_UNREADABLE_TEXT;
  protected readonly key = computed(() => this.settings.connections().data?.find(row => row.id === 'codex-api'));
  protected readonly stored = computed(() => this.key()?.hasKey || this.key()?.keyUnreadable);
  protected readonly busy = computed(() => this.feedback.saving() || this.settings.connections().status === 'loading');
  protected readonly mode = signal<'edit' | 'remove' | null>(null);
  protected readonly hasDraft = signal(false);
  protected readonly error = signal('');
  // Keep a draft or removal tied to the key the user saw, even if settings refresh.
  private revision?: number;

  constructor() {
    this.destroy.onDestroy(() => this.clear());
    afterNextRender(() => {
      if (this.settings.connections().status === 'ready' && !this.key()?.nativeUnavailable && this.key()?.keyRevision === undefined)
        void this.settings.refreshConnections();
    });
  }

  protected retry(): void {
    this.clear();
    void this.settings.refreshConnections();
  }

  protected begin(mode: 'edit' | 'remove'): void {
    this.error.set('');
    this.revision = this.key()?.keyRevision;
    this.mode.set(mode);
    this.focus(mode === 'edit' ? this.field : this.confirm);
  }

  protected onInput(): void {
    if (!this.mode()) this.begin('edit');
    this.error.set('');
    this.hasDraft.set(!!this.field()?.nativeElement.value.trim());
  }

  protected cancel(): void {
    const target = this.mode() === 'remove' ? this.remove : this.stored() ? this.replace : this.field;
    this.clear();
    this.focus(target);
  }

  protected async write(remove: boolean): Promise<void> {
    const expectedKeyRevision = this.revision;
    if (this.busy() || expectedKeyRevision === undefined || this.mode() !== (remove ? 'remove' : 'edit')) return;
    if (expectedKeyRevision !== this.key()?.keyRevision) {
      this.retry();
      this.error.set(STALE);
      return;
    }
    const apiKey = this.field()?.nativeElement.value.trim() ?? '';
    if (!remove && !apiKey) return;
    let message = remove ? 'Could not remove the key.' : 'Could not save the key.';
    const result = await this.feedback.saveGeneric({
      label: 'OpenAI API key',
      undo: null,
      write: async (): Promise<SettingsGenericWriteResult> => {
        try {
          const reply = remove
            ? await this.rpc.call('auth:deleteStoredKey', { providerId: 'codex', expectedKeyRevision })
            : await this.rpc.call('auth:setApiKey', { provider: 'codex', apiKey, expectedKeyRevision });
          if (reply.isSuccess()) {
            if (reply.data.success) return { ok: true, message: remove ? 'Key removed.' : 'Key saved.' };
            if (reply.data.reason === 'stale-revision') message = STALE;
          }
        } catch {
          // Transport errors may contain request data. Only display fixed copy.
        }
        return { ok: false, message };
      },
    });
    if (result === 'saved' || message === STALE) this.clear();
    if (result !== 'saved') this.error.set(message);
    await this.settings.refresh();
    if (result === 'saved') void this.settings.redetectClis();
    this.focus(this.mode() === 'remove' ? this.confirm : this.mode() || !this.stored() ? this.field : this.replace);
  }

  private clear(): void {
    const field = this.field()?.nativeElement;
    if (field) field.value = '';
    this.keyVisible.set(false);
    this.hasDraft.set(false);
    this.mode.set(null);
    this.revision = undefined;
    this.error.set('');
  }

  private focus(target: () => ElementRef<HTMLElement> | undefined): void {
    if (!this.destroy.destroyed) afterNextRender(() => target()?.nativeElement.focus(), { injector: this.injector });
  }
}
