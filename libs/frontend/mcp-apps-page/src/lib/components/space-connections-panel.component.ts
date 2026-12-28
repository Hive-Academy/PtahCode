import {
  ChangeDetectionStrategy,
  Component,
  type OnInit,
  inject,
  output,
  signal,
} from '@angular/core';
import {
  SpaceCatalogService,
  isDevelopmentSpaceUrl,
} from '@ptah-extension/core';
import {
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahIconButtonDirective,
} from '@ptah-extension/ui';
import { LucideAngularModule, X } from 'lucide-angular';

/**
 * Desktop-only App Connections / Spaces management panel reached from the Apps tab.
 *
 * Key hygiene (Spaces Plan §4.1):
 * - Masked `<input type="password" autocomplete="off">` for App Key.
 * - Input value is cleared synchronously (`field.value = ''`) and disabled as
 *   soon as submit begins.
 * - Raw key is never stored in signals, fields, logs, or browser storage.
 * - Typed failure messages from `space:saveConnection` (including Q5
 *   "This computer has no secure storage. Ptah cannot save the key.") are
 *   surfaced verbatim.
 */
@Component({
  selector: 'ptah-space-connections-panel',
  standalone: true,
  imports: [
    LucideAngularModule,
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahIconButtonDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: 'dialog',
    'aria-modal': 'true',
    'aria-labelledby': 'space-connections-title',
    'data-testid': 'space-connections-dialog',
    class:
      'flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-lg border border-surface-border bg-surface-0 text-base-content shadow-xl compact:max-h-full compact:h-full compact:max-w-none compact:rounded-none',
  },
  template: `
    <header
      class="flex items-start justify-between gap-3 border-b border-surface-border bg-surface-1 px-4 py-3"
    >
      <div class="min-w-0">
        <h2 id="space-connections-title" class="text-sm font-semibold">
          App connections
        </h2>
        <p class="text-xs text-base-content-muted">
          Connect MCP Apps as Spaces. Keys stay in OS secure storage.
        </p>
      </div>
      <button
        type="button"
        ptahIconButton
        size="xs"
        label="Close app connections"
        data-testid="space-connections-close"
        (click)="closed.emit()"
      >
        <lucide-angular [img]="XIcon" class="h-4 w-4" aria-hidden="true" />
      </button>
    </header>

    <div class="flex-1 space-y-4 overflow-y-auto p-4">
      @if (notice(); as noticeText) {
        <div
          role="status"
          data-testid="space-connections-warning"
          class="flex items-start gap-2 rounded border-l-2 border-warning bg-surface-1 px-3 py-2 text-xs text-base-content"
        >
          <span class="flex-1">{{ noticeText }}</span>
          <button
            type="button"
            ptahIconButton
            size="xs"
            label="Dismiss notice"
            (click)="notice.set('')"
          >
            <lucide-angular
              [img]="XIcon"
              class="h-3.5 w-3.5"
              aria-hidden="true"
            />
          </button>
        </div>
      }

      <section aria-labelledby="space-connect-heading" class="space-y-2">
        <h3
          id="space-connect-heading"
          class="text-xs font-semibold uppercase tracking-wide text-base-content-muted"
        >
          Connect a new app
        </h3>
        <form
          class="space-y-3 rounded-md border border-surface-border bg-surface-1 p-3"
          data-testid="space-connect-form"
          (submit)="submitCreate($event, nameField, urlField, keyField)"
        >
          <label class="flex flex-col gap-1 text-xs">
            <span class="font-medium">Name</span>
            <input
              #nameField
              type="text"
              required
              autocomplete="off"
              placeholder="My app"
              [disabled]="submitting()"
              data-testid="space-connect-name"
              class="w-full rounded-md border border-surface-border bg-surface-0 px-2.5 py-1.5 text-sm text-base-content compact:min-h-11 compact:text-base"
            />
          </label>
          <label class="flex flex-col gap-1 text-xs">
            <span class="font-medium">Server URL</span>
            <input
              #urlField
              type="url"
              required
              autocomplete="off"
              placeholder="https://app.example.com/mcp"
              [disabled]="submitting()"
              data-testid="space-connect-url"
              class="w-full rounded-md border border-surface-border bg-surface-0 px-2.5 py-1.5 text-sm text-base-content compact:min-h-11 compact:text-base"
            />
          </label>
          <label class="flex flex-col gap-1 text-xs">
            <span class="font-medium">App key</span>
            <input
              #keyField
              type="password"
              autocomplete="off"
              [disabled]="submitting()"
              data-testid="space-connect-key"
              class="w-full rounded-md border border-surface-border bg-surface-0 px-2.5 py-1.5 text-sm text-base-content compact:min-h-11 compact:text-base"
            />
          </label>
          @if (formError(); as errorText) {
            <p
              role="alert"
              data-testid="space-connect-error"
              class="text-xs text-error"
            >
              {{ errorText }}
            </p>
          }
          <div class="flex justify-end">
            <button
              type="submit"
              ptahButton
              variant="primary"
              size="sm"
              [disabled]="submitting()"
              data-testid="space-connect-submit"
            >
              {{ submitting() ? 'Connecting…' : 'Connect app' }}
            </button>
          </div>
        </form>
      </section>

      <section aria-labelledby="space-connected-heading" class="space-y-2">
        <h3
          id="space-connected-heading"
          class="text-xs font-semibold uppercase tracking-wide text-base-content-muted"
        >
          Connected apps
        </h3>
        @if (spaceCatalog.connections().length === 0) {
          <p
            data-testid="space-connections-empty"
            class="rounded-md border border-dashed border-surface-border px-3 py-4 text-center text-xs text-base-content-muted"
          >
            No apps connected yet.
          </p>
        } @else {
          <ul class="space-y-2" data-testid="space-connections-list">
            @for (conn of spaceCatalog.connections(); track conn.id) {
              <li
                class="rounded-md border border-surface-border bg-surface-1 p-3"
                data-testid="space-connection-row"
                [attr.data-connection-id]="conn.id"
              >
                <div class="flex flex-wrap items-start justify-between gap-2">
                  <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-1.5">
                      <span
                        class="truncate text-sm font-medium"
                        [attr.title]="conn.name"
                        >{{ conn.name }}</span
                      >
                      @if (isDevUrl(conn.serverUrl)) {
                        <span ptahBadge tone="warn" size="xs">dev</span>
                      }
                    </div>
                    <p
                      class="truncate text-xs text-base-content-muted"
                      [attr.title]="conn.serverUrl"
                    >
                      {{ conn.serverUrl }}
                    </p>
                  </div>
                  <div class="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      ptahButton
                      variant="ghost"
                      size="xs"
                      [disabled]="
                        removingId() === conn.id || updatingKeyId() !== null
                      "
                      data-testid="space-update-key-toggle"
                      (click)="toggleUpdateKey(conn.id)"
                    >
                      {{ editingKeyId() === conn.id ? 'Cancel' : 'Update key' }}
                    </button>
                    <button
                      type="button"
                      ptahButton
                      variant="ghost"
                      size="xs"
                      [disabled]="
                        removingId() === conn.id || updatingKeyId() === conn.id
                      "
                      data-testid="space-remove-connection"
                      (click)="remove(conn.id)"
                    >
                      {{ removingId() === conn.id ? 'Removing…' : 'Remove' }}
                    </button>
                  </div>
                </div>

                @if (editingKeyId() === conn.id) {
                  <form
                    class="mt-2 flex flex-wrap items-end gap-2 border-t border-surface-border pt-2"
                    data-testid="space-update-key-form"
                    (submit)="submitUpdateKey($event, conn.id, updateKeyField)"
                  >
                    <label class="flex min-w-0 flex-1 flex-col gap-1 text-xs">
                      <span>New app key</span>
                      <input
                        #updateKeyField
                        type="password"
                        autocomplete="off"
                        required
                        [disabled]="updatingKeyId() === conn.id"
                        data-testid="space-update-key-input"
                        class="w-full rounded-md border border-surface-border bg-surface-0 px-2 py-1 text-sm text-base-content compact:min-h-11 compact:text-base"
                      />
                    </label>
                    <button
                      type="submit"
                      ptahButton
                      variant="primary"
                      size="xs"
                      [disabled]="updatingKeyId() === conn.id"
                      data-testid="space-update-key-submit"
                    >
                      Save key
                    </button>
                    @if (updateKeyError(); as err) {
                      <p
                        role="alert"
                        data-testid="space-update-key-error"
                        class="basis-full text-xs text-error"
                      >
                        {{ err }}
                      </p>
                    }
                  </form>
                }
              </li>
            }
          </ul>
        }
      </section>
    </div>
  `,
})
export class SpaceConnectionsPanelComponent implements OnInit {
  protected readonly spaceCatalog = inject(SpaceCatalogService);
  public readonly closed = output<void>();

  protected readonly XIcon = X;
  protected readonly isDevUrl = isDevelopmentSpaceUrl;
  protected readonly submitting = signal(false);
  protected readonly formError = signal('');
  protected readonly notice = signal('');
  protected readonly editingKeyId = signal<string | null>(null);
  protected readonly updatingKeyId = signal<string | null>(null);
  protected readonly updateKeyError = signal('');
  protected readonly removingId = signal<string | null>(null);

  public ngOnInit(): void {
    void this.spaceCatalog.refresh();
  }

  protected toggleUpdateKey(connectionId: string): void {
    if (this.updatingKeyId() !== null) return;
    this.updateKeyError.set('');
    this.editingKeyId.update((current) =>
      current === connectionId ? null : connectionId,
    );
  }

  protected async submitCreate(
    event: Event,
    nameField: HTMLInputElement,
    urlField: HTMLInputElement,
    keyField: HTMLInputElement,
  ): Promise<void> {
    event.preventDefault();
    if (this.submitting()) return;

    const name = nameField.value.trim();
    const serverUrl = urlField.value.trim();
    const rawKey = keyField.value;
    // Key hygiene: clear and disable the password input synchronously before any await.
    keyField.value = '';
    keyField.disabled = true;

    if (!name || !serverUrl) {
      keyField.disabled = false;
      this.formError.set('Enter a name and server URL.');
      return;
    }

    this.submitting.set(true);
    this.formError.set('');
    try {
      const result = await this.spaceCatalog.saveConnection({
        name,
        serverUrl,
        ...(rawKey.length > 0 ? { key: rawKey } : {}),
      });
      if (!result.ok) {
        this.formError.set(result.message);
        return;
      }
      nameField.value = '';
      urlField.value = '';
    } finally {
      keyField.disabled = false;
      this.submitting.set(false);
    }
  }

  protected async submitUpdateKey(
    event: Event,
    connectionId: string,
    keyField: HTMLInputElement,
  ): Promise<void> {
    event.preventDefault();
    if (this.updatingKeyId() !== null) return;

    const rawKey = keyField.value;
    // Key hygiene: clear and disable the password input synchronously before any await.
    keyField.value = '';
    keyField.disabled = true;
    if (!rawKey) {
      keyField.disabled = false;
      this.updateKeyError.set('Enter a new key.');
      return;
    }

    this.updatingKeyId.set(connectionId);
    this.updateKeyError.set('');
    try {
      const result = await this.spaceCatalog.saveConnection({
        connectionId,
        key: rawKey,
      });
      if (!result.ok) {
        if (this.editingKeyId() === connectionId) {
          this.updateKeyError.set(result.message);
        }
        return;
      }
      if (this.editingKeyId() === connectionId) {
        this.editingKeyId.set(null);
      }
    } finally {
      keyField.disabled = false;
      this.updatingKeyId.set(null);
    }
  }

  protected async remove(connectionId: string): Promise<void> {
    if (this.removingId() !== null) return;
    this.removingId.set(connectionId);
    this.notice.set('');
    try {
      const result = await this.spaceCatalog.removeConnection(connectionId);
      if (result.ok) {
        if (this.editingKeyId() === connectionId) {
          this.editingKeyId.set(null);
        }
        if (result.warning) {
          this.notice.set(result.warning);
        }
      } else {
        this.notice.set('This connection could not be removed.');
      }
    } finally {
      this.removingId.set(null);
    }
  }
}
