import {
  ChangeDetectionStrategy,
  Component,
  inject,
  type OnInit,
  signal,
} from '@angular/core';
import { ClaudeRpcService, VSCodeService } from '@ptah-extension/core';
import {
  VOICE_AGENT_PREFERENCES_KEY,
  VOICE_AGENT_PREFERENCES_LIMIT,
  voiceAgentPreferences,
} from '@ptah-extension/shared';
import {
  PtahButtonDirective,
  PtahFieldComponent,
  PtahTextareaDirective,
} from '@ptah-extension/ui';

@Component({
  selector: 'ptah-voice-agent-preferences',
  standalone: true,
  imports: [PtahButtonDirective, PtahFieldComponent, PtahTextareaDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0' },
  template: `
    @if (available) {
      <ptah-field
        appearance="stacked"
        label="Your preferences for the voice agent"
        hint="Used in Command Center (except Hands-on) and chats with Delegate first. Changes apply when you send a message while the chat is idle. For Ptah CLI, start or resume a session."
        counter
        [busy]="busy()"
        [error]="error()"
        errorRole="alert"
      >
        <textarea
          #field
          ptahTextarea
          rows="4"
          class="w-full min-w-0 resize-y"
          data-testid="voice-agent-preferences"
          [attr.maxlength]="limit"
          [disabled]="busy() || loadFailed()"
          [value]="draft()"
          (input)="edit(field.value)"
        ></textarea>
      </ptah-field>
      <div
        class="mt-[var(--ptah-gap-controls)] flex flex-wrap items-center justify-end gap-[var(--ptah-gap-controls)]"
      >
        <span role="status" class="text-xs text-base-content-muted">{{
          status()
        }}</span>
        @if (loadFailed()) {
          <button type="button" ptahButton size="sm" (click)="load()">
            Retry
          </button>
        } @else {
          <button
            type="button"
            ptahButton
            size="sm"
            variant="primary"
            data-testid="voice-agent-save"
            [disabled]="busy() || draft() === saved()"
            (click)="save()"
          >
            Save
          </button>
        }
      </div>
    }
  `,
})
export class VoiceAgentPreferencesComponent implements OnInit {
  private readonly rpc = inject(ClaudeRpcService);
  protected readonly available =
    inject(VSCodeService).isAvailableRemotely('settings:set');
  protected readonly limit = VOICE_AGENT_PREFERENCES_LIMIT;
  protected readonly draft = signal('');
  protected readonly saved = signal('');
  protected readonly busy = signal(false);
  protected readonly loadFailed = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly status = signal('');

  ngOnInit(): void {
    if (this.available) void this.load();
  }

  private async readVoiceAgentPreferences(): Promise<string | null> {
    try {
      const result = await this.rpc.call(
        'settings:get',
        { key: VOICE_AGENT_PREFERENCES_KEY },
        { timeout: 3000 },
      );
      return result.isSuccess() && result.data.success
        ? voiceAgentPreferences(result.data.value)
        : null;
    } catch {
      // degradation-audit: reported - null shows the load error and Retry.
      return null;
    }
  }

  protected async load(): Promise<void> {
    this.busy.set(true);
    this.status.set('Loading…');
    this.error.set(null);
    const value = await this.readVoiceAgentPreferences();
    this.loadFailed.set(value === null);
    if (value === null) this.error.set('Could not load preferences.');
    else {
      this.saved.set(value);
      this.draft.set(value);
    }
    this.status.set('');
    this.busy.set(false);
  }

  protected edit(value: string): void {
    this.draft.set(value);
    this.status.set('');
    this.error.set(null);
  }

  protected async save(): Promise<void> {
    this.busy.set(true);
    this.status.set('Saving…');
    this.error.set(null);
    const value = this.draft();
    try {
      const result = await this.rpc.call('settings:set', {
        key: VOICE_AGENT_PREFERENCES_KEY,
        value,
      });
      if (result.isSuccess() && result.data.success) {
        const stored = voiceAgentPreferences(value) ?? '';
        this.saved.set(stored);
        this.draft.set(stored);
        this.status.set('Saved');
        return;
      }
    } catch {
      // Keep the local draft and avoid displaying raw transport errors.
    } finally {
      this.busy.set(false);
    }
    this.status.set('');
    this.error.set('Could not save preferences. Try again.');
  }
}
