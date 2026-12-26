import {
  Component,
  ElementRef,
  afterRenderEffect,
  input,
  output,
  signal,
  computed,
  effect,
  inject,
  viewChild,
  ChangeDetectionStrategy,
} from '@angular/core';
import {
  injectWallClock,
  VSCodeService,
  WallClockService,
} from '@ptah-extension/core';
import { PtahBadgeDirective, PtahButtonDirective } from '@ptah-extension/ui';
import {
  LucideAngularModule,
  ShieldAlert,
  File,
  Terminal,
  Search,
  FileEdit,
  FolderSearch,
  Check,
  X,
  CheckCircle,
  Clock,
} from 'lucide-angular';
import {
  MESSAGE_TYPES,
  PermissionRequest,
  PermissionResponse,
} from '@ptah-extension/shared';
import { BrowserApprovalDetailsComponent } from './browser-approval-details.component';
import {
  approvalTextParts,
  needsFullApprovalText,
  isPiInput,
  type ApprovalTextPart,
} from './browser-approval';
import { DenyMessagePopoverComponent } from './deny-message-popover.component';
import {
  isReadToolInput,
  isWriteToolInput,
  isEditToolInput,
  isBashToolInput,
  isGrepToolInput,
  isGlobToolInput,
  type EditToolInput,
} from '@ptah-extension/shared';
import { DiffDisplayComponent } from '../tool-execution/diff-display.component';

interface ApprovalScalarRow {
  readonly kind: 'scalar';
  readonly key: string;
  readonly label: string;
  readonly parts: readonly ApprovalTextPart[];
}

interface ApprovalDiffRow {
  readonly kind: 'diff';
  readonly key: string;
  readonly label: string;
  readonly toolInput: EditToolInput;
}

type ApprovalDetailRow = ApprovalScalarRow | ApprovalDiffRow;

interface ApprovalDetailsModel {
  readonly rows: readonly ApprovalDetailRow[];
  readonly hasHiddenChars: boolean;
  readonly hasDiff: boolean;
}

const FIELD_PRIORITY: readonly string[] = [
  'command',
  'rights',
  'effectiveMode',
  'model',
  'provider',
  'providerId',
  'folder',
  'cwd',
  'grantRoot',
  'network',
  'target',
  'host',
  'url',
  'separateLaneSpending',
  'effort',
  'role',
  'files',
  'chatMode',
  'proposedMode',
  'action',
  'targetId',
  'delivery',
  'instruction',
];

const KNOWN_FIELD_LABELS: Readonly<Record<string, string>> = {
  effectiveMode: 'Effective mode',
  chatMode: 'Chat mode',
  proposedMode: 'Proposed mode',
  model: 'Model',
  provider: 'Provider',
  providerId: 'Provider',
  folder: 'Folder',
  cwd: 'Folder',
  grantRoot: 'Grant root',
  network: 'Network',
  target: 'Target',
  targetId: 'Target ID',
  host: 'Host',
  url: 'URL',
  separateLaneSpending: 'Separate spending',
  action: 'Action',
  delivery: 'Delivery',
  instruction: 'Instruction',
  command: 'Command',
  effort: 'Effort',
  role: 'Role',
  files: 'Files',
  deliverables: 'Deliverables',
  taskFolder: 'Task folder',
  modelTier: 'Model tier',
  name: 'Name',
  credentialSource: 'Key',
  updatedAt: 'Updated at',
  revision: 'Revision',
  foldersToCreate: 'Folders to create',
  offset: 'Offset',
  limit: 'Limit',
  timeout: 'Timeout',
  rights: 'Rights',
  query: 'Query',
  tool: 'Tool',
  origin: 'Origin',
};

function isScalarValue(value: unknown): value is string | number | boolean {
  return (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  );
}

function scalarText(value: string | number | boolean): string {
  if (typeof value !== 'boolean') return String(value);
  return value ? 'yes' : 'no';
}

/** Pi names its file approvals with the operation kind. The target alone is not enough. */
function isPiFileToolInput(
  toolName: string,
  input: unknown,
): input is { readonly target: string } {
  if (toolName !== 'file' && toolName !== 'read') return false;
  if (!isPiInput(input)) return false;
  const record: Record<string, unknown> = input;
  if (typeof record['target'] !== 'string' || !record['target']) return false;
  return !('action' in record) && !('effectiveMode' in record);
}

function extractUrlHost(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    return parsed.host || null;
  } catch {
    // degradation-audit: optional-capability — An invalid URL has no host to display in the permission card.
    return null;
  }
}

/** Host objects of a Pi lane whose fields are shown as separate rows. */
const FLAT_OBJECTS = new Set(['options', 'configuredAgent']);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPiDiffObject(
  field: string,
  parent: string,
  value: unknown,
): value is Record<string, unknown> {
  if (parent || field !== 'diff' || !isPlainRecord(value)) return false;
  return (
    typeof value['before'] === 'string' || typeof value['after'] === 'string'
  );
}

function buildApprovalInputDetails(
  toolInput: Record<string, unknown>,
): ApprovalDetailsModel {
  const rows: (ApprovalDetailRow & { field: string })[] = [];
  let hasHiddenChars = false;
  const toParts = (text: string): readonly ApprovalTextPart[] => {
    const parts = approvalTextParts(text, { keepCarriageReturn: true });
    if (parts.some((part) => part.marker)) hasHiddenChars = true;
    return parts;
  };
  const uniqueKey = (path: string): string => {
    // A literal key such as "options.model" can equal a nested path; each row keeps its own key.
    let key = path;
    for (let n = 2; rows.some((row) => row.key === key); n++)
      key = `${path}#${n}`;
    return key;
  };
  const add = (path: string, field: string, label: string, text: string) => {
    rows.push({
      kind: 'scalar',
      key: uniqueKey(path),
      field,
      label,
      parts: toParts(text),
    });
  };
  const addDiff = (
    path: string,
    field: string,
    label: string,
    value: Record<string, unknown>,
  ) => {
    const before = typeof value['before'] === 'string' ? value['before'] : '';
    const after = typeof value['after'] === 'string' ? value['after'] : '';
    toParts(before);
    toParts(after);
    const targetPath =
      typeof toolInput['target'] === 'string' ? toolInput['target'] : '';
    rows.push({
      kind: 'diff',
      key: uniqueKey(path),
      field,
      label,
      toolInput: {
        file_path: targetPath,
        old_string: before,
        new_string: after,
      },
    });
    for (const [extraKey, extraValue] of Object.entries(value)) {
      if (extraValue === undefined) continue;
      if (
        (extraKey === 'before' || extraKey === 'after') &&
        typeof extraValue === 'string'
      ) {
        continue;
      }
      const extraPath = `${path}.${extraKey}`;
      if (extraValue === null)
        add(extraPath, extraKey, `Diff ${extraKey}`, 'none');
      else if (isScalarValue(extraValue))
        add(extraPath, extraKey, `Diff ${extraKey}`, scalarText(extraValue));
      else
        add(
          extraPath,
          extraKey,
          `Diff ${extraKey}`,
          JSON.stringify(extraValue, null, 2) ?? String(extraValue),
        );
    }
  };
  const visit = (value: object, parent: string): void => {
    for (const [field, item] of Object.entries(value) as [string, unknown][]) {
      if (item === undefined) continue;
      // The host repeats the session model in its options. Only that copy is left out.
      if (
        parent === 'options' &&
        field === 'model' &&
        typeof item === 'string' &&
        item === toolInput['model']
      )
        continue;
      const path = parent ? `${parent}.${field}` : field;
      const known = Object.hasOwn(KNOWN_FIELD_LABELS, field)
        ? KNOWN_FIELD_LABELS[field]
        : field;
      const label =
        parent === 'configuredAgent' ? `Agent ${known.toLowerCase()}` : known;
      if (item === null) add(path, field, label, 'none');
      else if (isScalarValue(item)) {
        if (field === 'url' && typeof item === 'string') {
          const host = extractUrlHost(item);
          // A host field of the input keeps its own row, so the derived one says where it is from.
          if (host)
            add(
              parent ? `${parent}.host` : 'host',
              'host',
              Object.hasOwn(value, 'host')
                ? 'URL host'
                : KNOWN_FIELD_LABELS['host'],
              host,
            );
        }
        add(path, field, label, scalarText(item));
      } else if (isPiDiffObject(field, parent, item)) {
        addDiff(path, field, field === 'diff' ? 'Diff' : label, item);
      } else if (!parent && FLAT_OBJECTS.has(field) && !Array.isArray(item))
        visit(item, path);
      else
        add(path, field, label, JSON.stringify(item, null, 2) ?? String(item));
    }
  };
  visit(toolInput, '');

  const rankOf = (key: string): number => {
    const idx = FIELD_PRIORITY.indexOf(key);
    return idx === -1 ? FIELD_PRIORITY.length : idx;
  };

  rows.sort((a, b) => rankOf(a.field) - rankOf(b.field));
  return {
    rows,
    hasHiddenChars,
    hasDiff: rows.some((row) => row.kind === 'diff'),
  };
}

/**
 * PermissionRequestCardComponent - Polished card for permission requests
 *
 * Complexity Level: 2 (Signal-based with computed countdown timer)
 * Patterns: Signal-based inputs/outputs, Computed timer, Card styling with tool colors
 *
 * Features:
 * - Real-time countdown timer badge showing remaining time until timeout
 * - Tool-specific icons and border colors (matching tool-call-item)
 * - Markdown-formatted command display
 * - Three semantic action buttons: Allow, Always Allow, Deny
 * - Accessible button semantics
 *
 * SOLID Principles:
 * - Single Responsibility: Display permission request and handle user response
 * - Composition: Uses lucide-angular for icons, ngx-markdown for formatting
 */
@Component({
  selector: 'ptah-permission-request-card',
  host: { class: 'block min-w-0' },
  styles: `
    @media (max-width: 639.98px), (max-height: 499.98px) and (max-width: 1023.98px) {
      :host ::ng-deep ptah-deny-message-popover button[trigger],
      ::ng-deep [content] > div > button[aria-label='Send message and deny'] {
        min-width: 44px;
        min-height: 44px;
      }

      /* CDK reparents the projected form outside the permission card. */
      ::ng-deep
        [content]:has(> div > button[aria-label='Send message and deny']) {
        max-width: calc(100vw - 1rem);
      }

      ::ng-deep [content] > div > input[aria-label='Message to Claude'] {
        min-width: 0;
        min-height: 44px !important;
        font-size: 16px !important;
      }
    }
  `,
  imports: [
    LucideAngularModule,
    BrowserApprovalDetailsComponent,
    DenyMessagePopoverComponent,
    DiffDisplayComponent,
    PtahBadgeDirective,
    PtahButtonDirective,
  ],
  template: `
    <div
      class="relative min-w-0 [container-type:inline-size] bg-base-300/30 rounded border-l-2"
      [class.animate-glow]="!isExpiringSoon()"
      [class.animate-glow-urgent]="isExpiringSoon()"
      [style.border-left-color]="getToolColor()"
      [attr.role]="announcesHeaderOnly() ? 'group' : 'alert'"
      [attr.aria-label]="
        showsFullText()
          ? 'Browser permission request'
          : inputDetails()
            ? 'Permission request'
            : null
      "
    >
      <!-- Header row - compact VS Code style. With the full text below, only this row is announced. -->
      <div
        class="py-1.5 px-2 flex items-center gap-1.5 flex-wrap text-[11px]"
        [attr.role]="announcesHeaderOnly() ? 'alert' : null"
      >
        <!-- Shield icon -->
        <lucide-angular
          [img]="ShieldAlertIcon"
          class="w-3 h-3 text-warning flex-shrink-0"
        />

        <!-- Title -->
        <span class="font-semibold text-base-content-muted">Permission</span>

        <!-- Lane label (lane surfaces only) -->
        @if (laneLabelText(); as lane) {
          <span
            ptahBadge
            size="xs"
            tone="accent"
            appearance="outline"
            class="px-1.5 max-w-[12rem] flex-shrink-0"
            data-testid="lane-label"
            [attr.title]="'Lane: ' + lane"
          >
            <span class="sr-only">Lane: </span>
            <span class="ptah-badge-text">{{ lane }}</span>
          </span>
        }

        <!-- Child-session label (plan approval routed from a child session) -->
        @if (childLabelText(); as childLabel) {
          <span
            ptahBadge
            size="xs"
            tone="accent"
            appearance="outline"
            class="px-1.5 max-w-[12rem] flex-shrink-0"
            data-testid="child-label"
            [attr.title]="'From child session: ' + childLabel"
          >
            <span class="sr-only">From child session: </span>
            <span class="ptah-badge-text">{{ childLabel }}</span>
          </span>
        }

        <!-- Tool badge with icon -->
        <span
          ptahBadge
          size="xs"
          [tone]="getToolBadgeTone()"
          class="font-mono px-1.5 gap-0.5"
        >
          <lucide-angular [img]="getToolIcon()" class="w-2.5 h-2.5" />
          <span class="ptah-badge-text">{{ request().toolName }}</span>
        </span>

        <!-- Description inline - compact. A browser request shows its full text below instead. -->
        @if (showsFullText()) {
          <span class="flex-1"></span>
        } @else {
          <span
            [class]="
              'text-base-content-muted min-w-0 flex-1 font-mono text-[10px] [overflow-wrap:anywhere] [@container(max-width:480px)]:order-last [@container(max-width:480px)]:flex-none [@container(max-width:480px)]:basis-full' +
              (compactLegacyText() === null ? '' : ' compact:hidden')
            "
            [title]="getHeaderTitle()"
          >
            {{ getFormattedDescriptionPlain() }}
          </span>
        }

        <!-- Expiry badge -->
        <span
          ptahBadge
          size="xs"
          [tone]="isExpiringSoon() ? 'err' : 'warn'"
          class="font-mono px-1.5 gap-0.5 flex-shrink-0 compact:ml-auto [@container(max-width:480px)]:ml-auto"
        >
          <lucide-angular [img]="ClockIcon" class="w-2.5 h-2.5" />
          {{ remainingTime() }}
        </span>
      </div>

      @if (compactLegacyText(); as legacy) {
        <pre
          role="region"
          tabindex="0"
          dir="ltr"
          [attr.aria-label]="legacy.label"
          [attr.data-testid]="legacy.testId"
          class="hidden compact:block mx-2 mb-2 max-h-[min(12rem,30dvh)] overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] rounded border border-surface-border bg-base-100 p-2 font-mono text-sm"
        >@for (part of legacy.parts; track $index) {@if (part.marker) {<span class="rounded-sm border border-current px-0.5 text-state-err" data-hidden-character>{{ part.text }}</span>} @else {{{ part.text }}}}</pre>
      }

      @if (showsFullText()) {
        <ptah-browser-approval-details
          class="px-2 pb-2 compact:[&_pre]:text-sm"
          [origin]="request().toolInput['origin']"
          [text]="request().description"
        />
      } @else if (inputDetails(); as details) {
        <div
          class="px-2 pb-2 compact:[&_pre]:text-sm"
          data-testid="permission-input-details"
        >
          @if (details.rows.length > 0) {
            @if (inputOverflows()) {
              <p
                class="mb-1 text-[11px] font-semibold text-base-content"
                data-testid="permission-input-scroll-hint"
              >
                Scroll to read all tool inputs.
              </p>
            }
            <div
              #inputScroll
              role="region"
              tabindex="0"
              aria-label="Proposed tool inputs"
              class="overflow-y-auto rounded-[var(--ptah-card-radius)] border border-surface-border bg-base-100 p-[var(--ptah-gap-controls)] text-xs compact:text-sm text-base-content focus-visible:outline focus-visible:outline-[length:var(--ptah-focus-ring-width)] focus-visible:outline-offset-[length:var(--ptah-focus-ring-offset)] focus-visible:outline-[color:var(--ptah-focus-ring-color)]"
              [class.max-h-64]="!details.hasDiff"
              [class.max-h-96]="details.hasDiff"
              data-testid="permission-input-scroll"
            >
              @if (details.hasHiddenChars) {
                <p
                  class="mb-1.5 text-[11px] text-base-content-muted"
                  data-testid="permission-input-hidden-hint"
                >
                  Hidden characters are shown as codes, for example
                  <span
                    class="rounded-sm border border-current px-0.5 text-[0.9em] font-semibold text-state-err"
                    >U+200B</span
                  >.
                </p>
              }
              <dl class="m-0 flex flex-col gap-[var(--ptah-gap-label)]">
                @for (row of details.rows; track row.key) {
                  @if (row.kind === 'diff') {
                    <div
                      class="flex flex-col gap-1 min-w-0"
                      [attr.data-testid]="'permission-input-row-' + row.key"
                    >
                      <dt class="sr-only">
                        {{ row.label }}
                      </dt>
                      <dd
                        class="m-0 min-w-0"
                        [attr.data-testid]="'permission-input-value-' + row.key"
                      >
                        <ptah-diff-display
                          [toolInput]="row.toolInput"
                          [replacements]="0"
                          [showHiddenCharacters]="true"
                          [constrainHeight]="false"
                        />
                      </dd>
                    </div>
                  } @else {
                    <div
                      class="flex flex-wrap items-baseline gap-x-[var(--ptah-gap-controls)] gap-y-0.5 min-w-0"
                      [attr.data-testid]="'permission-input-row-' + row.key"
                    >
                      <dt
                        class="font-semibold text-base-content-muted shrink-0"
                      >
                        {{ row.label }}
                      </dt>
                      <dd
                        dir="ltr"
                        class="m-0 min-w-0 font-mono text-base-content [overflow-wrap:anywhere] whitespace-pre-wrap"
                        [attr.data-testid]="'permission-input-value-' + row.key"
                      >
                        @for (part of row.parts; track $index) {
                          @if (part.marker) {
                            <span
                              class="rounded-sm border border-current px-0.5 text-[0.9em] font-semibold text-state-err"
                              data-hidden-character
                              >{{ part.text }}</span
                            >
                          } @else {
                            <!-- No loose text: it would keep a space on each side. -->
                            <ng-container>{{ part.text }}</ng-container>
                          }
                        }
                      </dd>
                    </div>
                  }
                }
              </dl>
            </div>
          }
        </div>
      }

      <!-- Action buttons - compact row -->
      <div
        class="flex flex-wrap gap-1.5 px-2 py-1.5 border-t border-base-300/30 bg-base-100/20"
      >
        <button
          class="btn btn-xs btn-success gap-0.5 px-2 compact:!min-h-11 compact:!min-w-11"
          (click)="respond('allow')"
          type="button"
          aria-label="Allow this request once"
          [disabled]="isDenyPopoverOpen()"
        >
          <lucide-angular [img]="CheckIcon" class="w-3 h-3" />
          Allow
        </button>
        @if (
          request().sessionId &&
          request().canAlwaysAllow !== false &&
          alwaysAllowAvailable()
        ) {
          <button
            class="btn btn-xs btn-info gap-0.5 px-2 compact:!min-h-11 compact:!min-w-11"
            (click)="respond('always_allow')"
            type="button"
            aria-label="Always allow this tool in this session"
            [disabled]="isDenyPopoverOpen()"
          >
            <lucide-angular [img]="CheckCircleIcon" class="w-3 h-3" />
            Always in session
          </button>
        }
        <button
          ptahButton
          variant="danger"
          size="xs"
          class="compact:!min-h-11 compact:!min-w-11"
          (click)="respond('deny')"
          type="button"
          aria-label="Deny this request and stop execution"
          [disabled]="isDenyPopoverOpen()"
        >
          <lucide-angular [img]="XIcon" class="w-3 h-3" />
          Deny
        </button>
        <!-- Deny with Message popover - allows user to provide feedback -->
        <ptah-deny-message-popover
          [disabled]="isDenyPopoverOpen()"
          (opened)="openDenyPopover()"
          (messageSent)="handleDenyWithMessage($event)"
          (closed)="closeDenyPopover()"
        />
      </div>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PermissionRequestCardComponent {
  readonly request = input.required<PermissionRequest>();
  /**
   * Display name of the lane that raised this prompt. Lane surfaces set it;
   * main chat leaves it unset and the card renders exactly as before.
   */
  readonly laneLabel = input<string | null | undefined>(undefined);
  protected readonly laneLabelText = computed(
    () => this.laneLabel()?.trim() || null,
  );
  /**
   * Display label of the child session that asked, when this plan-approval
   * request was routed to its parent's tab. Read from the request itself
   * (set by the backend), not an external input: the card always names its
   * own asker.
   */
  protected readonly childLabelText = computed(
    () => this.request().childLabel?.trim() || null,
  );
  /** A browser request: the person must be able to read all of the text before the answer. */
  protected readonly showsFullText = computed(() =>
    needsFullApprovalText(this.request().toolName),
  );
  /** Long request text is read on demand. Only the header row is announced. */
  protected readonly announcesHeaderOnly = computed(
    () => this.showsFullText() || this.inputDetails() !== null,
  );
  protected readonly inputDetails = computed<ApprovalDetailsModel | null>(
    () => {
      const req = this.request();
      if (needsFullApprovalText(req.toolName)) return null;
      const toolInput = req.toolInput;
      if (!isPiInput(toolInput)) return null;
      const details = buildApprovalInputDetails(toolInput);
      return details.rows.length > 0 ? details : null;
    },
  );
  /** Legacy tool requests have no structured body to show the full text. */
  protected readonly compactLegacyText = computed(() => {
    if (this.showsFullText() || this.inputDetails()) return null;

    const input = this.request().toolInput;
    if (isBashToolInput(input)) {
      return {
        label: 'Command',
        testId: 'permission-compact-command',
        parts: approvalTextParts(input.command, { keepCarriageReturn: true }),
      };
    }

    const description = this.getHeaderTitle(false);
    if (description === this.getFormattedDescriptionPlain()) return null;
    return {
      label: 'Description',
      testId: 'permission-compact-description',
      parts: approvalTextParts(description, { keepCarriageReturn: true }),
    };
  });

  readonly responded = output<PermissionResponse>();
  protected readonly ShieldAlertIcon = ShieldAlert;
  protected readonly FileIcon = File;
  protected readonly TerminalIcon = Terminal;
  protected readonly SearchIcon = Search;
  protected readonly FileEditIcon = FileEdit;
  protected readonly FolderSearchIcon = FolderSearch;
  protected readonly CheckIcon = Check;
  protected readonly XIcon = X;
  protected readonly CheckCircleIcon = CheckCircle;
  protected readonly ClockIcon = Clock;
  private readonly clockNow = inject(WallClockService).now('second');
  private readonly vscode = inject(VSCodeService);
  protected readonly alwaysAllowAvailable = computed(
    () => this.vscode.alwaysAllowAvailable,
  );
  readonly expired = computed(() => {
    const timeout = this.request().timeoutAt;
    return timeout > 0 && this.clockNow() >= timeout;
  });
  private expiredRequestId: string | null = null;
  private readonly _isDenyPopoverOpen = signal(false);
  readonly isDenyPopoverOpen = this._isDenyPopoverOpen.asReadonly();
  private readonly inputScrollEl =
    viewChild<ElementRef<HTMLElement>>('inputScroll');
  protected readonly inputOverflows = signal(false);

  /**
   * Computed signal for countdown timer
   * Calculates remaining time from request timeout
   * timeoutAt === 0 means "no timeout — block indefinitely"
   */
  readonly remainingTime = computed(() => {
    const current = this.clockNow();
    const timeout = this.request().timeoutAt;
    if (timeout <= 0) {
      return 'No timeout';
    }

    const remaining = timeout - current;

    if (remaining <= 0) {
      return 'expired';
    }
    const seconds = Math.floor(remaining / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);

    if (hours > 0) {
      return `${hours}h ${minutes % 60}m`;
    } else if (minutes > 0) {
      return `${minutes}m ${seconds % 60}s`;
    } else {
      return `${seconds}s`;
    }
  });

  /**
   * Check if time is running low (less than 1 minute)
   * timeoutAt === 0 means "no timeout" — never expiring soon
   */
  protected isExpiringSoon(): boolean {
    const timeout = this.request().timeoutAt;
    if (timeout <= 0) return false; // No timeout — never expiring
    const remaining = timeout - this.clockNow();
    return remaining <= 60000; // Less than 1 minute
  }

  constructor() {
    injectWallClock(
      'second',
      () => this.request().timeoutAt > 0 && !this.expired(),
    );
    effect(() => {
      const requestId = this.request().id;
      if (this.expired() && requestId !== this.expiredRequestId) {
        this.expiredRequestId = requestId;
        this.vscode.postMessage({
          type: MESSAGE_TYPES.SDK_PERMISSION_CLOSE,
          payload: { id: requestId, kind: 'expired' },
        });
      }
    });
    const measure = (): void => {
      const scroll = this.inputScrollEl()?.nativeElement;
      this.inputOverflows.set(
        !!scroll && scroll.scrollHeight > scroll.clientHeight + 1,
      );
    };
    afterRenderEffect(() => {
      this.request();
      this.inputDetails();
      measure();
    });
    effect((onCleanup) => {
      const scroll = this.inputScrollEl()?.nativeElement;
      if (!scroll || typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(measure);
      observer.observe(scroll);
      onCleanup(() => observer.disconnect());
    });
  }

  protected getHeaderTitle(truncateLegacy = true): string {
    const req = this.request();
    const toolInput = req.toolInput;
    if (!isPiInput(toolInput)) {
      return this.getFormattedDescriptionPlain(truncateLegacy);
    }
    if (typeof toolInput['command'] === 'string') {
      return toolInput['command'];
    }
    if (isPiFileToolInput(req.toolName, toolInput)) {
      const op = req.description.trim();
      return op && op.toLowerCase() !== req.toolName.toLowerCase()
        ? `${op}: ${toolInput.target}`
        : toolInput.target;
    }
    if (typeof toolInput['target'] === 'string' && toolInput['target']) {
      return toolInput['target'];
    }
    return req.description;
  }

  private effectiveFileTool(): string {
    const req = this.request();
    if (isPiFileToolInput(req.toolName, req.toolInput)) {
      const op = req.description.trim().toLowerCase();
      if (op === 'edit') return 'Edit';
      if (op === 'write') return 'Write';
      if (op === 'read') return 'Read';
    }
    return req.toolName;
  }

  /**
   * Get tool-specific icon
   */
  protected getToolIcon(): typeof File {
    const toolName = this.effectiveFileTool();
    switch (toolName) {
      case 'Read':
      case 'Write':
        return this.FileIcon;
      case 'Bash':
        return this.TerminalIcon;
      case 'Grep':
        return this.SearchIcon;
      case 'Edit':
        return this.FileEditIcon;
      case 'Glob':
        return this.FolderSearchIcon;
      default:
        return this.TerminalIcon;
    }
  }

  /**
   * Get tool-specific color for border and badge
   * Uses oklch CSS variables for theme-aware styling
   */
  protected getToolColor(): string {
    const toolName = this.effectiveFileTool();
    switch (toolName) {
      case 'Read':
        return 'oklch(var(--in))'; // info (blue) - file reading
      case 'Write':
        return 'oklch(var(--su))'; // success (green) - file creation
      case 'Bash':
        return 'oklch(var(--wa))'; // warning (amber) - shell commands
      case 'Grep':
        return 'oklch(var(--s))'; // secondary - search operations
      case 'Edit':
        return 'oklch(var(--a))'; // accent - file modifications
      case 'Glob':
        return 'oklch(var(--in))'; // info - file pattern matching
      default:
        return 'oklch(var(--wa))'; // warning (amber) - default
    }
  }

  /**
   * Get the tool-specific badge tone.
   */
  protected getToolBadgeTone(): 'info' | 'ok' | 'warn' | 'accent' {
    const toolName = this.effectiveFileTool();
    switch (toolName) {
      case 'Read':
        return 'info'; // file reading
      case 'Write':
        return 'ok'; // file creation
      case 'Bash':
        return 'warn'; // shell commands
      case 'Grep':
        return 'accent'; // search operations
      case 'Edit':
        return 'accent'; // file modifications
      case 'Glob':
        return 'info'; // file pattern matching
      default:
        return 'warn'; // default
    }
  }

  /**
   * Format the description with markdown code styling
   * Extracts command/path from description and wraps in backticks
   * Uses type guards for type-safe access
   */
  protected getFormattedDescription(): string {
    const description = this.request().description;
    const toolInput = this.request().toolInput;
    if (isBashToolInput(toolInput)) {
      const command = toolInput.command;
      return `Execute bash command: \`${command}\``;
    }
    if (isReadToolInput(toolInput)) {
      const filePath = toolInput.file_path;
      return `Read file: \`${filePath}\``;
    }
    if (isWriteToolInput(toolInput)) {
      const filePath = toolInput.file_path;
      return `Write file: \`${filePath}\``;
    }
    if (isEditToolInput(toolInput)) {
      const filePath = toolInput.file_path;
      return `Edit file: \`${filePath}\``;
    }
    if (isPiFileToolInput(this.request().toolName, toolInput)) {
      const op = this.request().description.trim();
      return `${op || 'File'}: \`${toolInput.target}\``;
    }
    if (isGlobToolInput(toolInput)) {
      const pattern = toolInput.pattern;
      return `Search files matching: \`${pattern}\``;
    }
    if (isGrepToolInput(toolInput)) {
      const pattern = toolInput.pattern;
      return `Search content for: \`${pattern}\``;
    }
    const colonIndex = description.indexOf(':');
    if (colonIndex > 0) {
      const prefix = description.substring(0, colonIndex + 1);
      const value = description.substring(colonIndex + 1).trim();
      return `${prefix} \`${value}\``;
    }

    return description;
  }

  /**
   * Get plain text description for compact inline display (no markdown)
   * Used in VS Code-style compact header
   */
  protected getFormattedDescriptionPlain(truncate = true): string {
    const toolInput = this.request().toolInput;
    if (isBashToolInput(toolInput)) {
      const cmd = toolInput.command;
      return truncate && cmd.length > 40 ? cmd.substring(0, 40) + '...' : cmd;
    }
    if (
      isReadToolInput(toolInput) ||
      isWriteToolInput(toolInput) ||
      isEditToolInput(toolInput)
    ) {
      return truncate
        ? this.shortenPath(toolInput.file_path)
        : toolInput.file_path;
    }
    if (isPiFileToolInput(this.request().toolName, toolInput)) {
      const shortPath = this.shortenPath(toolInput.target);
      const op = this.request().description.trim();
      return op && op.toLowerCase() !== this.request().toolName.toLowerCase()
        ? `${op} · ${shortPath}`
        : shortPath;
    }
    if (isGlobToolInput(toolInput) || isGrepToolInput(toolInput)) {
      const pattern = toolInput.pattern;
      return truncate && pattern.length > 30
        ? pattern.substring(0, 30) + '...'
        : pattern;
    }
    const description = this.request().description;
    return truncate && description.length > 50
      ? description.substring(0, 50) + '...'
      : description;
  }

  /**
   * Shorten file path for compact display
   */
  private shortenPath(path: string): string {
    if (!path) return '';
    const parts = path.replace(/\\/g, '/').split('/');
    if (parts.length <= 2) return path;
    return '.../' + parts.slice(-2).join('/');
  }

  /**
   * Handle user response to permission request
   */
  protected respond(
    decision: 'allow' | 'deny' | 'always_allow' | 'deny_with_message',
    reason?: string,
  ): void {
    this.responded.emit({
      id: this.request().id,
      decision,
      reason,
    });
  }

  /**
   * Open the deny message popover
   */
  openDenyPopover(): void {
    this._isDenyPopoverOpen.set(true);
  }

  /**
   * Close the deny message popover
   */
  closeDenyPopover(): void {
    this._isDenyPopoverOpen.set(false);
  }

  /**
   * Handle deny with message - called when user submits message from popover
   *
   * This allows Claude to continue execution with the user's feedback,
   * unlike hard deny which stops execution.
   *
   * @param message - The message to send to Claude explaining the denial
   */
  handleDenyWithMessage(message: string): void {
    this._isDenyPopoverOpen.set(false);
    this.responded.emit({
      id: this.request().id,
      decision: 'deny_with_message',
      reason: message,
    });
  }
}
