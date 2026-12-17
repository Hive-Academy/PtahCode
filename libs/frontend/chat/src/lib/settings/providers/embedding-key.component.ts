import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { PtahButtonDirective, PtahInputDirective } from '@ptah-extension/ui';
import {
  EmbeddingSettingsService,
  providerNames,
} from '../embedding-settings.service';

@Component({
  selector: 'ptah-embedding-key',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [EmbeddingSettingsService],
  imports: [PtahButtonDirective, PtahInputDirective],
  template: `
    <section
      aria-label="Embedding API key"
      class="flex min-w-0 flex-col gap-[var(--ptah-gap-controls)] text-sm text-base-content [overflow-wrap:anywhere]"
    >
      <h3 class="font-medium">Embedding API key</h3>
      @if (!state.workspace()) {
        <p>Open a workspace to manage its embedding provider.</p>
      } @else if (state.readFailed()) {
        <p role="alert">Could not check the embedding key.</p>
        <button
          type="button"
          ptahButton
          variant="secondary"
          class="self-start"
          (click)="state.refresh()"
        >
          Retry
        </button>
      } @else if (state.settings(); as saved) {
        @if (saved.config.providerId === 'local') {
          <p class="text-base-content-muted">
            The built-in model needs no key. Choose a provider in Advanced under
            Memory upkeep.
          </p>
        } @else {
          <p>
            {{ names[saved.config.providerId] }} ·
            <bdi>{{ saved.config.endpoint }}</bdi>
          </p>
          <p class="text-base-content-muted">
            This key applies to every workspace that uses this destination.
            Saving a key does not grant permission to share data.
          </p>
          <p role="status">
            @if (state.saving()) {
              Updating the key…
            } @else {
              {{ saved.hasKey ? 'A key is stored.' : 'No key is stored.' }}
            }
          </p>
          <label class="flex flex-col gap-[var(--ptah-gap-label)]"
            >New API key
            <input
              #secret
              ptahInput
              type="password"
              autocomplete="new-password"
              spellcheck="false"
              [readOnly]="state.saving()"
              (input)="hasInput.set(!!secret.value.trim())"
              (keydown.enter)="$event.preventDefault(); save(secret)"
            />
          </label>
          <div class="flex flex-wrap gap-[var(--ptah-gap-group)]">
            <button
              type="button"
              ptahButton
              [disabled]="state.saving() || !hasInput()"
              (click)="save(secret)"
            >
              {{ saved.hasKey ? 'Replace key' : 'Save key' }}
            </button>
            @if (saved.hasKey) {
              <button
                type="button"
                ptahButton
                variant="secondary"
                [disabled]="state.saving()"
                (click)="confirming() ? remove() : confirming.set(true)"
              >
                {{ confirming() ? 'Confirm deletion' : 'Delete key' }}
              </button>
              @if (confirming()) {
                <button
                  type="button"
                  ptahButton
                  variant="ghost"
                  (click)="confirming.set(false); secret.focus()"
                >
                  Cancel
                </button>
              }
            }
          </div>
          @if (state.message()) {
            <p role="alert" class="text-error">{{ state.message() }}</p>
          }
        }
      } @else {
        <p role="status">Checking the embedding key…</p>
      }
    </section>
  `,
})
export class EmbeddingKeyComponent {
  protected readonly state = inject(EmbeddingSettingsService);
  protected readonly names = providerNames;
  protected readonly hasInput = signal(false);
  protected readonly confirming = signal(false);
  private readonly secret = viewChild<ElementRef<HTMLInputElement>>('secret');

  constructor() {
    effect((onCleanup) => {
      this.state.selection();
      const input = this.secret()?.nativeElement;
      this.hasInput.set(false);
      this.confirming.set(false);
      if (input)
        onCleanup(() => {
          input.value = '';
        });
    });
  }

  protected save(input: HTMLInputElement): void {
    const value = input.value.trim();
    input.value = '';
    this.hasInput.set(false);
    this.confirming.set(false);
    input.focus();
    if (value) void this.state.changeKey({ action: 'set', value });
  }

  protected remove(): void {
    const input = this.secret()?.nativeElement;
    if (input) {
      input.value = '';
      input.focus();
    }
    this.hasInput.set(false);
    this.confirming.set(false);
    void this.state.changeKey({ action: 'delete' });
  }
}
