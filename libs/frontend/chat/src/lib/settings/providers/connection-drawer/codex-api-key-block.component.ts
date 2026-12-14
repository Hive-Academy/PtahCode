import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, Injector, OnInit, afterNextRender, computed, inject, signal, viewChild } from '@angular/core';
import { Eye, EyeOff, LucideAngularModule } from 'lucide-angular';
import { AuthStateService, ClaudeRpcService, ProvidersSettingsStateService } from '@ptah-extension/core';
import { CONNECTION_DISPLAY_NAMES, type CodexCommandResult } from '@ptah-extension/shared';
import { PtahButtonDirective, PtahFieldComponent, PtahIconButtonDirective, PtahInputDirective } from '@ptah-extension/ui';
import { SettingsSaveFeedbackService, type SettingsGenericWriteResult } from '../../feedback/settings-save-feedback.service';
import { CODEX_ACTIVATING, codexCommandMessage, codexConnectionConfirmation, confirmedCodexCommand,
  type CodexConnectionAction, type CodexConnectionCommand } from '../codex-connection-confirmation';
import { connectionUsage } from '../connection-usage';
import { KEY_UNREADABLE_TEXT } from '../provider-connection-card.state';

/** Physical slot, never a connection id. */
export const CODEX_API_KEY_PROVIDER_ID = 'codex';
const SAVE_FAILED = 'Could not save the OpenAI API key. Nothing was saved and the Codex home was not changed. Your entry is still in the field; try again.';
const CHECK_AGAIN = 'Could not confirm the Codex account. Check again.';
type Selection = NonNullable<ReturnType<typeof codexConnectionConfirmation>>;
type KeyAction = Exclude<CodexConnectionAction, 'login'>;

@Component({
  selector: 'ptah-codex-api-key-block',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideAngularModule, PtahButtonDirective, PtahFieldComponent, PtahIconButtonDirective, PtahInputDirective],
  template: `
    <section class="space-y-[var(--ptah-gap-controls)] rounded border border-base-300 bg-base-200 p-[var(--ptah-card-padding-sm)] text-sm"
      aria-labelledby="codex-api-key-heading" data-testid="codex-api-key-block">
      <p id="codex-api-key-heading" class="font-semibold text-base-content">OpenAI API key</p>
      @if (checking() && !available()) {
        <p role="status">Checking for a saved key...</p>
      } @else if (!available()) {
        <p role="alert">{{ readFailed() || !slot() ? 'Could not read the saved OpenAI API key.' : checkAgain }}</p>
        <button type="button" ptahButton (click)="check()" data-testid="codex-api-key-retry">{{ readFailed() ? 'Retry' : 'Check again' }}</button>
      } @else {
        <div #status tabindex="-1" class="text-xs space-y-[var(--ptah-gap-label)]" data-testid="codex-api-key-status">
          @if (home()?.activeAccountConfirmed) {
            <p><span aria-hidden="true" class="inline-block h-2 w-2 rounded-full bg-success"></span>
              {{ name }} uses the API account already active in Codex. Ptah has no copy of that key and cannot see which key it is. OpenAI bills {{ name }} runs to that account.</p>
          } @else if (slot()?.status === 'saved') {
            <p><span aria-hidden="true" class="inline-block h-2 w-2 rounded-full bg-success"></span>
              @if (hint(); as masked) { <span class="select-none font-mono">{{ masked }}</span> ·&ngsp; }{{ home()?.ptahActivated ? 'Active' : 'Not active' }}</p>
            <p data-testid="codex-api-key-billing">OpenAI bills this key's usage.</p>
          } @else if (slot()?.status === 'unreadable') {
            <p role="alert">{{ unreadable }}</p>
          } @else if (home()?.homeAccount === 'apiKey') {
            <p>An API key is active in this Codex home and is not saved in Ptah. Ptah has no copy of that key and cannot see which key it is.</p>
          } @else {
            <p>No key saved. {{ name }} needs a key to run.</p>
          }
          @if (progress()) {
            <p role="status" aria-live="polite">{{ progress() }}</p>
          } @else if (notice(); as message) {
            <p [attr.role]="message.ok ? 'status' : 'alert'">{{ message.message }}</p>
          }
        </div>
        @if (pending()?.prompt; as prompt) {
          <div #group role="group" tabindex="-1" [attr.aria-label]="prompt.title"
            class="space-y-[var(--ptah-gap-controls)] rounded border border-warning p-[var(--ptah-card-padding-sm)]">
            <p class="font-semibold">{{ prompt.title }}</p>
            <p>{{ prompt.body }}</p>
            <div class="flex flex-wrap gap-[var(--ptah-gap-controls)]">
              <button type="button" ptahButton [variant]="prompt.tone === 'danger' ? 'ghost' : 'primary'"
                [tone]="prompt.tone === 'primary' ? 'default' : prompt.tone" [busy]="busy()"
                (click)="confirm()" data-testid="codex-api-key-confirm">{{ prompt.confirm }}</button>
              <button type="button" ptahButton variant="ghost" [disabled]="busy()" (click)="cancelConfirmation()">{{ prompt.cancel }}</button>
            </div>
          </div>
        } @else {
          @if (slot()?.status === 'unreadable' || home()?.homeAccount === 'unknown' || notice()?.ok === false) {
            <button type="button" ptahButton [busy]="busy()" (click)="check()" data-testid="codex-api-key-retry">{{ slot()?.status === 'unreadable' ? 'Retry' : 'Check again' }}</button>
          }
          @if (editing()) {
            <p class="text-xs" data-testid="codex-api-key-warning">
              @switch (home()?.homeAccount) {
                @case ('chatgpt') { Saving a key switches this Codex home to the API key. Codex stops using your ChatGPT plan, and OpenAI bills every request to the key's API account. }
                @case ('apiKey') { Saving a key replaces the API account this Codex home uses now. OpenAI bills every request to the new key's API account. }
                @case ('signedOut') { Saving a key signs this Codex home in with it. OpenAI bills every request to the key's API account. }
                @case ('unknown') { Ptah could not read the Codex home, so the key is saved without activating it. Check again, then activate it. }
              }
              @if (home()?.homeAccount !== 'unknown' && home()?.homeAccount !== 'homeMissing') { You confirm before anything changes. }
            </p>
            <div class="relative">
              <ptah-field label="Key" hint="Saved encrypted on this machine.">
                <input #field ptahInput id="codex-api-key-input" [type]="keyVisible() ? 'text' : 'password'" tone="mono"
                  class="w-full pr-[calc(var(--ptah-control-h-xs)+var(--ptah-gap-heading))]" autocomplete="off" spellcheck="false"
                  placeholder="sk-..." [value]="keyDraft()" [readOnly]="saving()" (input)="keyDraft.set(field.value)"
                  (keydown.enter)="select('save')" data-testid="codex-api-key-input" />
              </ptah-field>
              <span class="absolute right-1 top-1">
                <button type="button" ptahIconButton size="xs" [disabled]="saving()"
                  [label]="keyVisible() ? 'Hide API key' : 'Show API key'" [attr.aria-pressed]="keyVisible()"
                  (click)="keyVisible.set(!keyVisible())" data-testid="codex-api-key-visibility">
                  <lucide-angular [img]="keyVisible() ? EyeOffIcon : EyeIcon" class="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </span>
            </div>
            <div class="flex flex-wrap gap-[var(--ptah-gap-controls)]">
              <button type="button" ptahButton variant="primary" [disabled]="checking() || !keyDraft().trim()" [busy]="saving()"
                (click)="select('save')" data-testid="codex-api-key-save">Save key</button>
              @if (home()?.homeAccount === 'chatgpt') {
                <button type="button" ptahButton variant="ghost" [disabled]="busy() || !keyDraft().trim()"
                  (click)="select('save-only')">Save without activating</button>
              }
              @if (canCancel()) {
                <button type="button" ptahButton variant="ghost" [disabled]="busy()" (click)="abandon()">Cancel</button>
              }
              @if (canConsent()) {
                <button #consent type="button" ptahButton variant="ghost" [disabled]="busy()" (click)="select('consent')">Use active account</button>
              }
            </div>
          } @else if (home()?.activeAccountConfirmed) {
            <button #replace type="button" ptahButton [disabled]="busy()" (click)="edit()">Save a key in Ptah</button>
            <button type="button" ptahButton variant="ghost" [disabled]="busy()" (click)="select('stop')">Stop using the active account</button>
          } @else {
            <div class="flex flex-wrap gap-[var(--ptah-gap-controls)]">
              <button #replace type="button" ptahButton [disabled]="busy()" (click)="edit()" data-testid="codex-api-key-replace">Replace key</button>
              @if (canActivate()) {
                <button #activate type="button" ptahButton variant="primary" [disabled]="checking()" [busy]="saving()" (click)="activateKey()">
                  {{ activationFailed() ? 'Retry' : 'Activate key' }}
                </button>
              }
              <button #remove type="button" ptahButton variant="ghost" tone="danger" [disabled]="busy()"
                (click)="select('delete')" data-testid="codex-api-key-delete">Remove key</button>
            </div>
          }
        }
      }
    </section>
  `,
})
export class CodexApiKeyBlockComponent implements OnInit {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly auth = inject(AuthStateService);
  private readonly settings = inject(ProvidersSettingsStateService);
  private readonly feedback = inject(SettingsSaveFeedbackService);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly field = viewChild<ElementRef<HTMLInputElement>>('field');
  private readonly group = viewChild<ElementRef<HTMLElement>>('group');
  private readonly status = viewChild<ElementRef<HTMLElement>>('status');
  private readonly replace = viewChild<ElementRef<HTMLButtonElement>>('replace');
  private readonly remove = viewChild<ElementRef<HTMLButtonElement>>('remove');
  private readonly activate = viewChild<ElementRef<HTMLButtonElement>>('activate');
  private readonly consent = viewChild<ElementRef<HTMLButtonElement>>('consent');

  protected readonly name = CONNECTION_DISPLAY_NAMES['codex-api'];
  protected readonly unreadable = KEY_UNREADABLE_TEXT;
  protected readonly EyeIcon = Eye;
  protected readonly EyeOffIcon = EyeOff;
  protected readonly home = this.auth.codexHome;
  protected readonly slot = this.auth.codexKey;
  protected readonly checking = signal(false);
  protected readonly readFailed = signal(false);
  protected readonly checkAgain = CHECK_AGAIN;
  protected readonly progress = signal('');
  protected readonly saving = computed(() => !!this.progress() || this.feedback.saving());
  protected readonly busy = computed(() => this.checking() || this.saving());
  protected readonly pending = signal<Selection | null>(null);
  protected readonly notice = signal<SettingsGenericWriteResult | null>(null);
  protected readonly keyDraft = signal('');
  protected readonly keyVisible = signal(false);
  protected readonly replacing = signal(false);
  protected readonly editing = computed(() => this.replacing() ||
    (this.slot()?.status === 'missing' && !this.home()?.activeAccountConfirmed));
  // review follow-up: Cancel must also show for a first-time (non-replacing) draft that has
  // something to discard — typed text or revealed visibility — not only during replacement.
  protected readonly canCancel = computed(() => this.replacing() ||
    !!this.keyDraft().trim() || this.keyVisible());
  protected readonly hint = computed(() => {
    const slot = this.slot();
    return slot?.status === 'saved' && slot.keyHint && /^•••• [\w-]{4}$/.test(slot.keyHint) ? slot.keyHint : null;
  });
  protected readonly activationFailed = computed(() => this.auth.codexCommandOutcome()?.result.activation === 'failed');

  private readonly context = computed(() => {
    const home = this.home(), slot = this.slot();
    if (!home || !slot || this.readFailed()) return null;
    const state = this.settings;
    const route = state.route(), memory = state.memory(), enhancement = state.enhancement();
    const agents = state.cliAgents(), clis = state.orchestration();
    const usage = connectionUsage({
      codexHome: home,
      mainProviderId: route.status !== 'ready' ? undefined : route.data?.route === 'unresolved' ? null : route.data?.driverProviderId ?? null,
      curatorProvider: memory.status === 'ready' ? memory.data?.curatorProvider ?? '' : null,
      enhancementProvider: enhancement.status === 'ready' ? enhancement.data?.provider ?? '' : null,
      cliAgents: agents.status === 'ready' ? agents.data : null,
      systemClis: clis.status === 'ready' ? clis.data : null,
    });
    const labels = (id: string) => {
      const users = (usage.byProvider[id] ?? []).map(user => user.label);
      if (!usage.complete) users.push('some assignments could not be checked');
      return users;
    };
    return { home, slot, apiConsumers: labels('codex-api'), subscriptionConsumers: labels('openai-codex') };
  });
  protected readonly available = computed(() => !!this.choice('save'));
  protected readonly canActivate = computed(() => !!this.choice('activate'));
  protected readonly canConsent = computed(() => !!this.choice('consent'));

  ngOnInit(): void {
    this.destroyRef.onDestroy(() => this.clearDraft());
    void this.check();
  }

  private choice(action: KeyAction) {
    const context = this.context();
    return context && codexConnectionConfirmation(action, context);
  }

  protected async check(): Promise<void> {
    if (this.checking()) return;
    this.checking.set(true);
    this.pending.set(null);
    this.notice.set(null);
    await this.refresh();
    if (!this.available() || !this.editing()) this.clearDraft();
    this.checking.set(false);
  }

  private async refresh(): Promise<void> {
    // degradation-audit: reported - A failed refresh shows the key read alert and retry action.
    this.readFailed.set(!await this.auth.refreshAuthStatus().catch(() => false));
  }

  protected edit(): void {
    this.notice.set(null);
    this.replacing.set(true);
    this.focus(this.field);
  }

  protected abandon(): void {
    this.clearDraft();
    this.notice.set(null);
    this.focus(this.editing() ? this.field : this.replace);
  }

  private clearDraft(): void {
    this.keyDraft.set('');
    this.keyVisible.set(false);
    this.replacing.set(false);
  }

  protected cancelConfirmation(): void {
    const action = this.pending()?.command.action;
    this.pending.set(null);
    this.focus(action === 'delete' ? this.remove : action === 'activate' ? this.activate :
      action === 'consent' ? this.consent : this.field);
  }

  private focus(target: () => ElementRef<HTMLElement> | undefined): void {
    if (this.destroyRef.destroyed) return;
    afterNextRender(() => (target() ?? this.status())?.nativeElement.focus(), { injector: this.injector });
  }

  protected async activateKey(): Promise<void> {
    if (this.busy()) return;
    if (this.activationFailed()) await this.check();
    if (!this.destroyRef.destroyed && this.canActivate()) this.select('activate');
  }

  protected select(action: KeyAction): void {
    if (this.busy() || this.pending()) return;
    if ((action === 'save' || action === 'save-only') && !this.keyDraft().trim()) return;
    const selected = this.choice(action);
    if (!selected) return;
    this.notice.set(null);
    this.keyVisible.set(false);
    if (selected.prompt) {
      this.pending.set(selected);
      this.focus(this.group);
    } else {
      void this.dispatch(selected);
    }
  }

  protected confirm(): void {
    const selected = this.pending();
    if (selected && !this.busy()) void this.dispatch(selected);
  }

  private async dispatch(selected: Selection): Promise<void> {
    const context = this.context();
    const action = selected.command.action;
    const command = context && confirmedCodexCommand(action, context, selected.command);
    if (!command || !context || selected.prompt?.body !== codexConnectionConfirmation(action, context)?.prompt?.body) {
      await this.check();
      if (!this.destroyRef.destroyed && action !== 'login' && this.choice(action)?.prompt) this.select(action);
      return;
    }
    const saving = action === 'save' || action === 'save-only';
    this.progress.set(action === 'activate' || (action === 'save' && selected.prompt) ? CODEX_ACTIVATING : 'Updating Codex…');
    await this.feedback.saveGeneric({
      label: 'OpenAI API key', undo: null,
      write: async () => {
        // degradation-audit: reported - A missing reply produces a fixed failure notice for the requested key action.
        const reply = await this.send(command).catch(() => null);
        if (reply) this.auth.recordCodexCommandOutcome(reply);
        if (reply?.storage === 'saved' || reply?.storage === 'deleted' || (action === 'consent' && reply?.success)) {
          this.clearDraft();
        }
        const message = reply && codexCommandMessage(command, reply);
        const ok = !!reply?.success && reply.activation !== 'failed' && reply.activation !== 'unconfirmed' && reply.logout !== 'failed';
        const failure = saving && (!reply || reply.storage === 'failed') ? SAVE_FAILED :
          action === 'delete' ? 'Could not remove the OpenAI API key. Check again.' : CHECK_AGAIN;
        const result = { ok, message: message ?? (ok && action === 'save-only' ? 'Key saved. Your ChatGPT sign-in is unchanged.' : failure) };
        this.notice.set(result);
        return result;
      },
    });
    await this.refresh();
    this.pending.set(null);
    this.progress.set('');
    this.focus((saving && this.keyDraft()) || (action === 'delete' && this.notice()?.ok) ? this.field : this.status);
    await this.settings.refreshConnections();
  }

  private async send(command: CodexConnectionCommand): Promise<CodexCommandResult | null> {
    const { action, expectedRevision } = command;
    let reply;
    switch (action) {
      case 'save':
      case 'save-only':
        reply = await this.rpc.call('auth:setApiKey', {
          provider: CODEX_API_KEY_PROVIDER_ID, apiKey: this.keyDraft().trim(), expectedRevision, intent: command.intent,
          ...(command.confirmation && { confirmation: command.confirmation }),
        });
        break;
      case 'activate':
        reply = await this.rpc.call('auth:activateSavedCodexKey', {
          expectedRevision, confirmation: command.confirmation,
        });
        break;
      case 'delete':
        reply = await this.rpc.call('auth:deleteStoredKey', {
          providerId: CODEX_API_KEY_PROVIDER_ID, expectedRevision, confirmation: command.confirmation,
        });
        break;
      case 'consent':
      case 'stop':
        reply = await this.rpc.call('auth:setCodexActiveAccountConsent', command.use
          ? { use: true, confirmation: command.confirmation, expectedRevision }
          : { use: false, expectedRevision });
        break;
      default: return null;
    }
    if (!reply.isSuccess()) return null;
    const { success, codexHome, storage, activation, logout, reason } = reply.data;
    return codexHome && storage && activation && logout
      ? { success, codexHome, storage, activation, logout, ...(reason && { reason }) } : null;
  }
}
