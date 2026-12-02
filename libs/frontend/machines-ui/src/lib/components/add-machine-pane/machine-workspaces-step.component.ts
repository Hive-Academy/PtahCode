import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
  signal,
} from '@angular/core';
import {
  MachinePairingSelectionSchema,
  type MachinePairingSelection,
  type MachineSecuritySettings,
} from '@ptah-extension/shared';
import {
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahCheckboxDirective,
  PtahFieldComponent,
  PtahFormActionsComponent,
  PtahFormSectionComponent,
  PtahInputDirective,
  PtahSkeletonComponent,
  PtahStatePanelComponent,
} from '@ptah-extension/ui';
import type { MachineSecurityFlowViewModel } from '../../services/machines-store';

type WorkspaceState = MachineSecurityFlowViewModel['workspaces'];

@Component({
  selector: 'ptah-machine-workspaces-step',
  standalone: true,
  imports: [
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahCheckboxDirective,
    PtahFieldComponent,
    PtahFormActionsComponent,
    PtahFormSectionComponent,
    PtahInputDirective,
    PtahSkeletonComponent,
    PtahStatePanelComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex min-w-0 flex-col gap-3' },
  template: `
    <p class="text-sm text-base-content-muted">
      Choose the exact workspaces to grant. Ptah reads the worker's list through
      your SSH alias.
    </p>

    @switch (inventoryState()) {
      @case ('loading') {
        <p class="text-sm" role="status">Reading registered workspaces…</p>
        <ptah-skeleton class="motion-reduce:[&_.skeleton]:animate-none" />
      }
      @case ('empty') {
        <ptah-state-panel
          state="empty"
          title="No workspaces registered"
          body="Register a workspace on the worker, then refresh the list."
        />
      }
      @case ('stale') {
        <ptah-state-panel
          state="partial"
          title="Workspace list changed or is stale"
          body="Refresh the list and confirm the workspaces again before pairing."
        />
      }
      @case ('unavailable') {
        <ptah-state-panel
          state="partial"
          title="Workspace list unavailable"
          body="Enter specific registered workspace IDs to continue. All workspaces requires discovery."
        >
          <ptah-form-section
            heading="Add a workspace by ID"
            description="Use the stable ID from the worker's workspace list."
          >
            <form
              class="flex flex-col gap-2"
              (submit)="$event.preventDefault(); addManualId()"
            >
              <ptah-field
                label="Registered workspace ID"
                [error]="manualError()"
                errorRole="alert"
              >
                <input
                  #workspaceId
                  ptahInput
                  type="text"
                  class="font-mono"
                  autocomplete="off"
                  spellcheck="false"
                  [value]="manualId()"
                  [disabled]="busy()"
                  (input)="editManualId(workspaceId.value)"
                />
              </ptah-field>
              <div>
                <button
                  type="submit"
                  ptahButton
                  variant="secondary"
                  [disabled]="busy() || !manualId().trim()"
                >
                  Add to selection
                </button>
              </div>
            </form>
          </ptah-form-section>
        </ptah-state-panel>
      }
      @case ('ready') {
        <fieldset class="flex min-w-0 flex-col gap-2" [disabled]="busy()">
          <legend class="mb-2 text-sm font-semibold">
            Registered workspaces
          </legend>
          <label
            class="flex min-w-0 items-start gap-2 rounded-md border border-surface-border bg-base-200 p-3"
          >
            <input
              #all
              type="checkbox"
              ptahCheckbox
              [disabled]="busy() || !allowsAll()"
              [checked]="selection()?.mode === 'all'"
              (change)="setAll(all.checked)"
            />
            <span class="flex min-w-0 flex-col gap-1">
              <span class="text-sm font-medium">All workspaces</span>
              <span class="text-xs text-base-content-muted">
                @if (allowsAll()) {
                  Grant exactly the {{ rows().length }} workspaces in this list.
                  New workspaces require confirmation.
                } @else {
                  The effective workspace scope requires selected workspaces.
                }
              </span>
            </span>
          </label>
          @for (row of rows(); track row.workspaceId) {
            <label class="flex min-w-0 items-start gap-2">
              <input
                #workspace
                type="checkbox"
                ptahCheckbox
                [checked]="selectedIds().includes(row.workspaceId)"
                (change)="setWorkspace(row.workspaceId, workspace.checked)"
              />
              <span class="min-w-0 break-all text-sm">
                {{ row.name }}
                <code class="text-xs text-base-content-muted">{{
                  row.workspaceId
                }}</code>
              </span>
            </label>
          }
        </fieldset>
      }
      @default {
        <p class="text-sm text-base-content-muted">
          Read the workspace list to choose a grant.
        </p>
      }
    }

    @if (selection(); as grant) {
      <div
        class="flex min-w-0 flex-col gap-1 rounded-md border border-surface-border bg-base-200 p-3"
      >
        <p class="text-sm font-semibold">Requested grant</p>
        <ul class="flex flex-col gap-1" aria-label="Requested workspace IDs">
          @for (id of grant.workspaceIds; track id) {
            <li class="flex min-w-0 flex-wrap items-center gap-2 text-sm">
              <code class="break-all">{{ id }}</code>
              @if (inventoryState() === 'unavailable') {
                <button
                  type="button"
                  ptahButton
                  variant="ghost"
                  size="xs"
                  [disabled]="busy()"
                  [attr.aria-label]="'Remove ' + id"
                  (click)="removeManualId(id)"
                >
                  Remove
                </button>
              }
            </li>
          }
        </ul>
      </div>
    } @else if (
      inventoryState() === 'ready' || inventoryState() === 'unavailable'
    ) {
      <p class="text-sm" role="status">
        Select at least one workspace to continue.
      </p>
    }

    <p class="flex flex-wrap items-center gap-2 text-sm">
      Workspace access mode
      <strong>{{
        accessMode() === 'read-only' ? 'Read-only' : 'Read/write'
      }}</strong>
      <span ptahBadge>Saved — enforced in a later update</span>
      @if (accessMode() === 'read-only') {
        <span class="basis-full text-base-content-muted"
          >The current grant still allows read/write access.</span
        >
      }
    </p>

    <ptah-form-actions>
      <button
        type="button"
        ptahButton
        variant="secondary"
        [disabled]="busy() || loading()"
        (click)="requestRefresh()"
      >
        {{
          inventoryState() === 'idle' ? 'Read workspace list' : 'Refresh list'
        }}
      </button>
      <button
        type="button"
        ptahButton
        [disabled]="!canContinue()"
        (click)="requestContinue()"
      >
        Continue
      </button>
    </ptah-form-actions>
  `,
})
export class MachineWorkspacesStepComponent {
  public readonly state = input.required<WorkspaceState>();
  public readonly scope = input.required<MachineSecuritySettings['workspaceScope']>();
  public readonly accessMode =
    input.required<MachineSecuritySettings['workspaceAccess']>();
  public readonly loading = input(false);
  public readonly busy = input(false);
  /** Rejected enrollment because the previously accepted inventory changed. */
  public readonly inventoryChanged = input(false);
  /** A transport failure from the inventory read. */
  public readonly discoveryFailed = input(false);

  public readonly refreshRequested = output<void>();
  public readonly selectionChange = output<MachinePairingSelection | null>();
  public readonly continueRequested = output<void>();

  protected readonly manualId = signal('');
  protected readonly manualError = signal<string | null>(null);
  protected readonly allowsAll = computed(() => this.scope() === 'all-allowed');
  private readonly available = computed(() => {
    const inventory = this.state().inventory;
    return inventory?.status === 'available' ? inventory : null;
  });
  protected readonly rows = computed(() => this.available()?.workspaces ?? []);
  protected readonly inventoryState = computed(() => {
    const { inventory } = this.state();
    if (this.loading()) return 'loading';
    if (inventory?.status === 'stale') return 'stale';
    if (inventory?.status === 'available')
      return inventory.workspaces.length ? 'ready' : 'empty';
    if (inventory?.status === 'unavailable' || this.discoveryFailed())
      return 'unavailable';
    return this.inventoryChanged() ? 'stale' : 'idle';
  });
  protected readonly selection = computed(() => {
    const parsed = MachinePairingSelectionSchema.safeParse(
      this.state().selection,
    );
    if (!parsed.success) return null;
    const grant = parsed.data;
    if (this.inventoryState() === 'unavailable')
      return grant.mode === 'selected' ? grant : null;
    const inventory = this.available();
    if (this.inventoryState() !== 'ready' || !inventory) return null;
    const ids = new Set(inventory.workspaces.map((row) => row.workspaceId));
    if (!grant.workspaceIds.every((id) => ids.has(id))) return null;
    if (
      grant.mode === 'all' &&
      (!this.allowsAll() ||
        grant.inventoryId !== inventory.inventoryId ||
        grant.workspaceIds.length !== ids.size)
    )
      return null;
    return grant;
  });
  protected readonly selectedIds = computed(
    () => this.selection()?.workspaceIds ?? [],
  );
  protected readonly canContinue = computed(
    () => !this.busy() && !!this.selection(),
  );

  protected setAll(checked: boolean): void {
    const inventory = this.available();
    if (
      this.busy() ||
      this.inventoryState() !== 'ready' ||
      !inventory ||
      !this.allowsAll()
    )
      return;
    this.selectionChange.emit(
      checked
        ? {
            mode: 'all',
            inventoryId: inventory.inventoryId,
            workspaceIds: inventory.workspaces.map(
              ({ workspaceId }) => workspaceId,
            ),
          }
        : null,
    );
  }

  protected setWorkspace(id: string, checked: boolean): void {
    if (this.busy() || this.inventoryState() !== 'ready') return;
    const selected = new Set(this.selectedIds());
    if (checked) selected.add(id);
    else selected.delete(id);
    this.emitSelected(
      this.rows()
        .filter((row) => selected.has(row.workspaceId))
        .map((row) => row.workspaceId),
    );
  }

  protected editManualId(value: string): void {
    this.manualId.set(value);
    this.manualError.set(null);
  }

  protected addManualId(): void {
    if (this.busy() || this.inventoryState() !== 'unavailable') return;
    const id = this.manualId().trim();
    if (!id) return;
    if (this.selectedIds().includes(id)) {
      this.manualError.set('This workspace is already selected.');
      return;
    }
    const grant = MachinePairingSelectionSchema.safeParse({
      mode: 'selected',
      workspaceIds: [...this.selectedIds(), id],
    });
    if (!grant.success) {
      this.manualError.set(
        'Enter a registered workspace ID (ws_ followed by 12 lowercase hexadecimal characters).',
      );
      return;
    }
    this.selectionChange.emit(grant.data);
    this.editManualId('');
  }

  protected removeManualId(id: string): void {
    if (this.busy() || this.inventoryState() !== 'unavailable') return;
    this.emitSelected(
      this.selectedIds().filter((selectedId) => selectedId !== id),
    );
  }

  protected requestRefresh(): void {
    if (this.busy() || this.loading()) return;
    this.editManualId('');
    this.refreshRequested.emit();
  }

  protected requestContinue(): void {
    if (this.canContinue()) this.continueRequested.emit();
  }

  private emitSelected(workspaceIds: string[]): void {
    this.selectionChange.emit(
      workspaceIds.length ? { mode: 'selected', workspaceIds } : null,
    );
  }
}
