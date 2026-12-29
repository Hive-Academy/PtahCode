import { CONNECTION_DISPLAY_NAMES } from '@ptah-extension/shared';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import { LucideAngularModule, Info } from 'lucide-angular';
import { PtahAlertComponent, PtahButtonDirective } from '@ptah-extension/ui';

/** `card`: third line of a CLI card. `alert`: drawer info alert. `pointer`: old key-editor location. */
export type SiblingKeyHintVariant = 'card' | 'alert' | 'pointer';

/** Fixed copy of design §8.2, per API connection. */
interface SiblingKeyHintCopy {
  readonly key: string;
  readonly keyPhrase: string;
  readonly card: string;
  readonly alert: string;
}

const COPY: Readonly<Record<string, SiblingKeyHintCopy>> = {
  'gemini-api': {
    key: 'Gemini API key',
    keyPhrase: 'A Gemini API key',
    card: `${CONNECTION_DISPLAY_NAMES['antigravity-cli']} still uses your CLI sign-in.`,
    alert: `${CONNECTION_DISPLAY_NAMES['antigravity-cli']} uses your CLI sign-in and never bills the key. To bill the key, choose ${CONNECTION_DISPLAY_NAMES['gemini-api']} for the main agent or a role.`,
  },
  'codex-api': {
    key: 'OpenAI API key',
    keyPhrase: 'An OpenAI API key',
    card: `${CONNECTION_DISPLAY_NAMES['openai-codex']} still uses your ChatGPT sign-in.`,
    alert: `${CONNECTION_DISPLAY_NAMES['openai-codex']} uses your ChatGPT sign-in and never bills the key. To bill the key, choose ${CONNECTION_DISPLAY_NAMES['codex-api']} and activate the key.`,
  },
};

/**
 * D-14 hint (design §8.2): a CLI connection never uses the saved key of its API sibling. Presentational: the only
 * effect is `openRequested`, which asks the parent to open the API connection on Credentials.
 */
@Component({
  selector: 'ptah-sibling-key-hint',
  standalone: true,
  imports: [LucideAngularModule, PtahAlertComponent, PtahButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0' },
  template: `
    @if (copy(); as text) {
      @switch (variant()) {
        @case ('alert') {
          <ptah-alert
            tone="info"
            [compact]="true"
            data-testid="sibling-hint-alert"
          >
            <p class="text-base-content">
              <lucide-angular
                [img]="InfoIcon"
                class="mr-[var(--ptah-gap-label)] inline-block h-3.5 w-3.5 align-text-bottom text-info"
                aria-hidden="true"
              />
              <strong>{{ text.key }} saved.</strong>
              {{ text.alert }}
            </p>
            <button
              alertAction
              type="button"
              ptahButton
              variant="link"
              size="xs"
              noPadding
              class="pointer-events-auto relative z-20 compact:!min-h-11"
              [attr.aria-label]="openAriaLabel()"
              (click)="openRequested.emit(targetId())"
              data-testid="sibling-hint-open"
            >
              Open {{ providerLabel() }}
            </button>
          </ptah-alert>
        }
        @default {
          <p
            class="text-xs leading-4 text-base-content"
            [attr.data-testid]="'sibling-hint-' + variant()"
          >
            @if (variant() === 'card') {
              <lucide-angular
                [img]="InfoIcon"
                class="mr-[var(--ptah-gap-label)] inline-block h-3.5 w-3.5 align-text-bottom text-info"
                aria-hidden="true"
              />
              <span>{{ text.keyPhrase }} is saved. {{ text.card }}&ngsp;</span>
            } @else {
              <span class="mr-[var(--ptah-gap-label)]"
                >{{ text.key }}: moved to the
                {{ providerLabel() }} connection.&ngsp;</span
              >
            }
            <button
              type="button"
              ptahButton
              variant="link"
              size="xs"
              noPadding
              class="pointer-events-auto relative z-20 compact:!min-h-11"
              [attr.aria-label]="openAriaLabel()"
              (click)="openRequested.emit(targetId())"
              data-testid="sibling-hint-open"
            >
              Open {{ providerLabel() }}
            </button>
          </p>
        }
      }
    }
  `,
})
export class SiblingKeyHintComponent {
  readonly variant = input.required<SiblingKeyHintVariant>();
  /** Name of the API connection, from the shared catalogue. */
  readonly providerLabel = input.required<string>();
  /** Id of the API connection; an unknown id renders nothing. */
  readonly targetId = input.required<string>();

  /** Carries `targetId`: open that connection on Credentials. */
  readonly openRequested = output<string>();

  protected readonly InfoIcon = Info;
  protected readonly copy = computed(() => COPY[this.targetId()] ?? null);
  protected readonly openAriaLabel = computed(
    () => `Open ${this.providerLabel()} connection`,
  );
}
