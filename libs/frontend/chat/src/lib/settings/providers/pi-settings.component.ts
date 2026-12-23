import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
  type OnInit,
} from '@angular/core';
import { ClaudeRpcService } from '@ptah-extension/core';
import {
  piDefaultOutputLimit,
  type PiSettingsAction,
  type PiSettingsModel,
  type PiSettingsResult,
} from '@ptah-extension/shared';
import {
  PtahButtonDirective,
  PtahInputDirective,
  PtahSelectDirective,
} from '@ptah-extension/ui';

/** Longer than the host's 120 second permission dialog plus the model request. */
const ASK_TIMEOUT_MS = 150_000;

@Component({
  selector: 'ptah-pi-settings',
  host: { class: 'block min-w-0' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PtahButtonDirective, PtahInputDirective, PtahSelectDirective],
  template: `
    @if (retryRead()) {
      <p role="alert">{{ error() }}</p>
      <button
        ptahButton
        type="button"
        [attr.aria-disabled]="busy()"
        (click)="change({ action: 'read' })"
      >
        Reload Pi settings
      </button>
      <p role="status">{{ busy() ? 'Loading Pi settings…' : '' }}</p>
    } @else if (state(); as s) {
      @if (s.supported) {
        <details
          class="border-t border-base-content/10 pt-[var(--ptah-gap-heading)]"
          [open]="initiallyOpen()"
        >
          <summary class="cursor-pointer break-words font-medium">
            {{ label() }}
          </summary>
          <p class="mt-[var(--ptah-gap-controls)]">
            Pi runs the chat. Choose the connection that supplies its model.
          </p>
          <p role="status">
            @if (loadingModels() && connection() !== 'anthropic') {
              Waiting for your answer in the dialog or for the local model list…
            } @else if (saving()) {
              Saving the Pi model…
            } @else if (busy()) {
              Loading Pi settings…
            }
          </p>
          @if (notice()) {
            <p role="status">{{ notice() }}</p>
          }
          @if (error()) {
            <p role="alert">{{ error() }}</p>
          }
          <fieldset
            class="mt-[var(--ptah-gap-heading)] grid min-w-0 grid-cols-1 gap-[var(--ptah-gap-heading)]"
            [attr.aria-disabled]="busy()"
            [attr.aria-busy]="busy()"
          >
            <p>
              To use a Claude subscription, select the Claude Agent SDK. Pi
              needs an API key.
            </p>
            <label class="grid grid-cols-1 gap-[var(--ptah-gap-label)]"
              >Runs on
              <select
                #source
                ptahSelect
                class="w-full min-w-0"
                [attr.aria-disabled]="busy()"
                (change)="selectSource(source)"
              >
                <option value="" [selected]="!connection()">
                  Choose a connection
                </option>
                @for (item of s.sources; track item.connectionId) {
                  <option
                    [value]="item.connectionId"
                    [disabled]="!!item.reason"
                    [selected]="item.connectionId === connection()"
                  >
                    {{ item.name }}{{ item.reason ? ' — ' + item.reason : '' }}
                  </option>
                }
              </select>
            </label>
            @for (item of s.sources; track item.connectionId) {
              @if (item.reason) {
                <p class="break-words">{{ item.name }} — {{ item.reason }}</p>
              }
            }
            @if (connection()) {
              <label class="grid grid-cols-1 gap-[var(--ptah-gap-label)]"
                >Model
                <select
                  #model
                  ptahSelect
                  class="w-full min-w-0"
                  [attr.aria-disabled]="unchecked() || busy()"
                  (change)="selectModel(model)"
                >
                  <option value="" [selected]="!modelId()">
                    Choose a model
                  </option>
                  @for (item of models(); track item.id) {
                    <option
                      [value]="item.id"
                      [selected]="item.id === modelId()"
                    >
                      {{ item.id }}
                    </option>
                  }
                </select>
              </label>
              @if (s.skippedIds) {
                <p>
                  Some model IDs are unsupported. Use letters, digits, dots,
                  colons, slashes, underscores, hyphens or the at sign.
                </p>
              }
              <button
                ptahButton
                type="button"
                [attr.aria-disabled]="busy()"
                (click)="
                  change({ action: 'models', connectionId: connection() })
                "
              >
                Load models
              </button>
            }
            @if (modelId()) {
              @if (unchecked()) {
                <p role="status">
                  Saved model not checked. Start the server and press Load
                  models to verify it before changing the saved limits.
                </p>
              }
              <label class="grid grid-cols-1 gap-[var(--ptah-gap-label)]"
                >Context window (tokens)
                <input
                  #window
                  ptahInput
                  type="number"
                  min="1"
                  max="2000000"
                  step="1"
                  [readOnly]="unchecked() || busy()"
                  [value]="windowSize() || ''"
                  (input)="setWindow(window.valueAsNumber)"
                />
              </label>
              @if (manualWindow()) {
                <p>
                  The server did not report its loaded window. Enter the value
                  you loaded it with, up to 2,000,000 tokens.
                </p>
              }
              <label class="grid grid-cols-1 gap-[var(--ptah-gap-label)]"
                >Output limit (tokens)
                <input
                  #limit
                  ptahInput
                  type="number"
                  min="1"
                  step="1"
                  [readOnly]="unchecked() || busy()"
                  [value]="outputLimit() || ''"
                  (input)="outputLimit.set(limit.valueAsNumber)"
                />
              </label>
              <p>{{ profile() }}</p>
              <button
                ptahButton
                type="button"
                [disabled]="unchecked() || !windowSize() || !outputLimit()"
                (click)="save()"
              >
                Save Pi model
              </button>
            }
            @for (item of s.sources; track item.connectionId) {
              @let granted =
                item.consent ??
                (s.choice?.connectionId === item.connectionId
                  ? s.consent
                  : undefined);
              @if (granted || (granted === false && !item.reason)) {
                <div
                  class="flex flex-wrap items-center gap-[var(--ptah-gap-inline)]"
                >
                  <span role="status"
                    >Consent for {{ item.name }}:
                    {{ granted ? 'Granted' : 'Required on first chat' }}</span
                  >
                  @if (granted) {
                    <button
                      ptahButton
                      type="button"
                      [attr.aria-disabled]="busy()"
                      [attr.aria-label]="'Withdraw consent for ' + item.name"
                      (click)="
                        change(
                          {
                            action: 'withdraw',
                            connectionId: item.connectionId,
                          },
                          source
                        )
                      "
                    >
                      Withdraw
                    </button>
                  }
                </div>
              }
            }
            <p role="status">{{ statusText[s.status] }}</p>
          </fieldset>
        </details>
      }
    }
  `,
})
export class PiSettingsComponent implements OnInit {
  private readonly rpc = inject(ClaudeRpcService);
  readonly modelSaved = output<void>();
  readonly saving = signal(false);
  readonly initiallyOpen = input(false);
  protected readonly notice = signal('');
  protected readonly state = signal<PiSettingsResult | undefined>(undefined);
  protected readonly models = signal<PiSettingsModel[]>([]);
  protected readonly connection = signal('');
  protected readonly modelId = signal('');
  protected readonly unchecked = signal(false);
  protected readonly windowSize = signal(0);
  protected readonly outputLimit = signal(0);
  protected readonly busy = signal(false);
  protected readonly retryRead = signal(false);
  private sequence = 0;
  protected readonly loadingModels = signal(false);
  protected readonly manualWindow = computed(
    () =>
      !this.unchecked() &&
      !this.models().find((m) => m.id === this.modelId())?.contextWindow,
  );
  protected readonly savedName = computed(() => {
    const s = this.state();
    return s?.sources.find((row) => row.connectionId === s.choice?.connectionId)
      ?.name;
  });
  protected readonly error = signal('');
  protected readonly label = computed(() => {
    const s = this.state();
    const name = this.savedName();
    return name && s?.choice
      ? 'Pi, using ' + name + ' · ' + s.choice.model
      : 'Pi model settings';
  });
  protected readonly profile = computed(() =>
    this.connection() === 'anthropic' && this.windowSize() >= 16384
      ? 'Full instructions'
      : 'Short instructions for small local models',
  );
  protected readonly statusText = {
    ready: 'Ready.',
    unavailable: 'Source unavailable.',
    'missing-key': 'Add the API key in connection settings.',
    stale: 'Choose the connection and model again.',
    unconfigured: 'Choose a connection and model.',
  };
  ngOnInit() {
    void this.change({ action: 'read' });
  }

  protected async change(action: PiSettingsAction, fallback?: HTMLElement) {
    if (this.busy()) return;
    const sequence = ++this.sequence;
    this.loadingModels.set(action.action === 'models');
    this.busy.set(true);
    this.saving.set(action.action === 'save');
    this.error.set('');
    this.notice.set('');
    try {
      const asks = action.action === 'models' || action.action === 'save';
      const reply = asks
        ? await this.rpc.call('provider:piSettings', action, {
            timeout: ASK_TIMEOUT_MS,
          })
        : await this.rpc.call('provider:piSettings', action);
      if (sequence !== this.sequence) return;
      if (!reply.isSuccess()) throw Error(reply.error);
      const s = reply.data;
      this.retryRead.set(action.action === 'read' && s.supported && !!s.reason);
      if (s.cancelled) {
        this.notice.set(
          'Model loading cancelled. Your settings are unchanged.',
        );
        return;
      }
      if (action.action === 'models' && s.reason) {
        this.error.set(s.reason);
        this.chooseSource(action.connectionId);
        return;
      }
      if (action.action === 'save' && s.reason) {
        this.error.set(s.reason);
        if (s.status === 'unavailable' || s.status === 'missing-key')
          this.chooseSource(action.connectionId);
        return;
      }
      this.state.set(s);
      if (action.action === 'save') this.modelSaved.emit();
      if (action.action === 'withdraw' && !s.reason) fallback?.focus();
      if (s.supported && s.reason) this.error.set(s.reason);
      if (action.action === 'models') {
        this.showModels(s, action.connectionId);
      } else if (action.action === 'read' && !s.reason) {
        this.chooseSource(s.choice?.connectionId ?? '');
      }
    } catch (error) {
      // degradation-audit: optional-capability — Older hosts may lack the settings RPC. Current request failures set the UI error.
      if (sequence !== this.sequence) return;
      if (action.action === 'read') {
        if (
          error instanceof Error &&
          /^Method not found\b/i.test(error.message)
        ) {
          this.retryRead.set(false);
          this.state.set(undefined);
          return;
        }
        this.retryRead.set(true);
      }
      if (action.action === 'models') this.chooseSource(action.connectionId);
      this.error.set('Could not load or save Pi settings. Try again.');
      if (action.action === 'save') await this.readBack(action, sequence);
    } finally {
      if (sequence === this.sequence) {
        this.busy.set(false);
        this.saving.set(false);
        this.loadingModels.set(false);
      }
    }
  }
  /** The host can save the model although its reply is lost. */
  private async readBack(
    action: Extract<PiSettingsAction, { action: 'save' }>,
    sequence: number,
  ) {
    try {
      const reply = await this.rpc.call('provider:piSettings', {
        action: 'read',
      });
      if (sequence !== this.sequence) return;
      if (!reply.isSuccess() || reply.data.reason) throw Error();
      this.state.set(reply.data);
      const saved = reply.data.choice;
      if (
        saved?.connectionId === action.connectionId &&
        saved.model === action.model &&
        saved.contextWindow === action.contextWindow &&
        saved.outputLimit === action.outputLimit
      ) {
        this.error.set('');
        this.modelSaved.emit();
      }
    } catch {
      // degradation-audit: reported — the form shows the failed check and offers a reload.
      if (sequence !== this.sequence) return;
      this.retryRead.set(true);
      this.error.set(
        'Could not check whether the model was saved. Reload settings to check.',
      );
    }
  }
  private showModels(s: PiSettingsResult, id: string) {
    if (!s.models?.length) {
      this.chooseSource(id);
      return;
    }
    this.unchecked.set(false);
    this.models.set(s.models);
    const saved = s.choice;
    if (
      saved?.connectionId === id &&
      s.models.some((m) => m.id === saved.model)
    ) {
      this.modelId.set(saved.model);
      this.windowSize.set(saved.contextWindow);
      this.outputLimit.set(saved.outputLimit);
    } else {
      this.chooseModel('');
    }
  }

  protected selectModel(select: HTMLSelectElement) {
    if (this.busy() || this.unchecked()) {
      select.value = this.modelId();
      return;
    }
    this.chooseModel(select.value);
  }

  protected selectSource(select: HTMLSelectElement) {
    if (this.busy()) {
      select.value = this.connection();
      return;
    }
    ++this.sequence;
    this.notice.set('');
    this.error.set('');
    this.chooseSource(select.value);
  }
  private chooseSource(id: string) {
    this.connection.set(id);
    const choice = this.state()?.choice;
    const saved = choice?.connectionId === id ? choice : undefined;
    this.unchecked.set(!!saved);
    this.models.set(
      saved ? [{ id: saved.model, contextWindow: saved.contextWindow }] : [],
    );
    this.modelId.set(saved?.model ?? '');
    this.windowSize.set(saved?.contextWindow ?? 0);
    this.outputLimit.set(saved?.outputLimit ?? 0);
  }
  protected chooseModel(id: string) {
    this.modelId.set(id);
    this.setWindow(this.models().find((m) => m.id === id)?.contextWindow ?? 0);
  }
  protected setWindow(value: number) {
    this.windowSize.set(value);
    this.outputLimit.set(piDefaultOutputLimit(value));
  }
  protected save() {
    if (this.busy() || this.unchecked()) return;
    if (
      !Number.isInteger(this.windowSize()) ||
      this.windowSize() < 1 ||
      this.windowSize() > 2_000_000
    ) {
      this.error.set(
        'Enter a whole number from 1 to 2,000,000 for the context window.',
      );
      return;
    }
    if (!Number.isInteger(this.outputLimit()) || this.outputLimit() < 1) {
      this.error.set('Enter a positive whole number for the output limit.');
      return;
    }
    return this.change({
      action: 'save',
      connectionId: this.connection(),
      model: this.modelId(),
      contextWindow: this.windowSize(),
      outputLimit: this.outputLimit(),
    });
  }
}
