import { NgClass, NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { AppStateManager } from '@ptah-extension/core';
import {
  BATCHES_FILE,
  CARRIER_FILE,
  IMPLEMENTATION_PLAN_FILE,
  LEGACY_BATCHES_FILE,
  TASK_DESCRIPTION_FILE,
  type SessionTaskLinkResolution,
  type TaskDigest,
  type TaskDigestDocument,
  type TaskStatus,
} from '@ptah-extension/shared';
import {
  labelChipClass,
  TASK_STATUS_LABELS,
  TaskCardBadgesComponent,
} from '@ptah-extension/tasks-ui/presentation';
import {
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahDisclosureComponent,
  PtahIconButtonDirective,
  PtahMeterComponent,
  PtahRelativeTimeComponent,
  PtahSkeletonComponent,
  PtahStatComponent,
  SurfaceSectionComponent,
  type PtahStatValueTone,
} from '@ptah-extension/ui';
import {
  Ban,
  Check,
  Circle,
  CircleAlert,
  CircleCheck,
  CircleDot,
  CircleX,
  CornerLeftUp,
  Eye,
  FileText,
  Folder,
  GitBranch,
  LayoutGrid,
  Link2,
  LucideAngularModule,
  RefreshCw,
  TriangleAlert,
  type LucideIconData,
} from 'lucide-angular';
import { StatsTileExpansionState } from '@ptah-extension/chat-ui';
import {
  taskCompactSummary,
  taskDiscloseLabel,
} from './inspector-task-compact';
import {
  classifyTaskAbsence,
  SessionTaskReader,
  type TaskAbsenceKind,
  type TaskDocumentFailure,
  type TaskNullDigestOutcome,
  type TaskSectionLead,
} from './session-task-reader';

/** Shape cue per status, so status is never carried by colour alone (17.2). */
/** Expansion id of the whole TASK section; one flag, not one per document. */
const TASK_SECTION_TILE_ID = 'inspector-task-section';

const STATUS_ICON: Readonly<Record<TaskStatus, LucideIconData>> = {
  backlog: Circle,
  in_progress: CircleDot,
  in_review: Eye,
  blocked: Ban,
  done: CircleCheck,
  cancelled: CircleX,
};

const PRIMARY_DOCUMENTS = [
  CARRIER_FILE,
  TASK_DESCRIPTION_FILE,
  IMPLEMENTATION_PLAN_FILE,
] as const;

function basename(file: string): string {
  return file.split(/[\\/]/).pop()?.toLowerCase() ?? '';
}

function groupFallbackDocuments(documents: readonly string[]): {
  primary: string[];
  other: string[];
} {
  const primary = PRIMARY_DOCUMENTS.flatMap((name) =>
    documents.filter((file) => basename(file) === name),
  );
  const list =
    documents.find((file) => basename(file) === BATCHES_FILE) ??
    documents.find((file) => basename(file) === LEGACY_BATCHES_FILE);
  if (list) primary.push(list);
  return {
    primary,
    other: documents.filter((file) => !primary.includes(file)),
  };
}

type DocumentGroup<T> = { primary: T[]; other: T[] };

const PRIMARY_KINDS: readonly TaskDigestDocument['kind'][] = [
  'carrier',
  'requirements',
  'design',
  'plan',
  'batches',
];

function compareNames(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function groupTaskDocuments(
  documents: readonly string[],
): DocumentGroup<string>;
export function groupTaskDocuments(
  documents: readonly TaskDigestDocument[],
): DocumentGroup<TaskDigestDocument>;
export function groupTaskDocuments(
  documents: readonly string[] | readonly TaskDigestDocument[],
): DocumentGroup<string> | DocumentGroup<TaskDigestDocument> {
  const eligible: TaskDigestDocument[] = [];
  const fallback: string[] = [];
  for (const doc of documents) {
    if (typeof doc === 'string') fallback.push(doc);
    else if (doc.openable) eligible.push(doc);
  }
  if (fallback.length) return groupFallbackDocuments(fallback);

  const latest = eligible.filter((doc) => doc.latest);
  const reviews = latest
    .filter((doc) => doc.kind === 'reviews')
    .sort((a, b) => b.mtime - a.mtime || compareNames(a.name, b.name))
    .slice(0, 4);
  const primary = [
    ...PRIMARY_KINDS.flatMap((kind) =>
      latest
        .filter((doc) => doc.kind === kind)
        .sort((a, b) => compareNames(a.group, b.group)),
    ),
    ...reviews,
  ];
  const chips = new Set(primary);
  return {
    primary,
    other: eligible.filter((doc) => !chips.has(doc) && doc.readable !== false),
  };
}

interface TaskStat {
  id: string;
  label: string;
  name: string;
  title: string;
  value: number | null;
  tone?: PtahStatValueTone;
}

const DOCUMENT_FAILURE: Record<TaskDocumentFailure, string> = {
  unavailable: 'The document is unavailable.',
  'not-openable': 'This document can no longer be opened.',
  stale: 'The linked task changed.',
  missing: 'The document was not found.',
  rejected: 'The document is unreadable.',
  unreadable: 'The document is unreadable.',
  binary: 'This file is binary and cannot be previewed.',
  directory: 'This entry is a folder.',
  too_large: 'The document is too large to preview.',
};

/** The source indicator that says which checkout the task was read from (design §3.2 Slot 5). */
export interface TaskSourceLine {
  /** True for a worktree source, which shows a branch icon and name pill. */
  readonly worktree: boolean;
  readonly text: string;
  /** Branch (or worktree folder name when detached) for a worktree source. */
  readonly branch: string | null;
  readonly title: string;
  /**
   * The full detail behind the tooltip, for assistive technology and keyboard
   * focus: the worktree path, or why the main checkout was read.
   */
  readonly detail: string;
}

/** No line for a plain main-checkout read: that stays visually clean. */
export function taskSourceLine(
  resolution: SessionTaskLinkResolution | null,
): TaskSourceLine | null {
  switch (resolution?.resolvedFrom) {
    case 'worktree':
      return {
        worktree: true,
        text: 'From worktree',
        branch: resolution.branch ?? basenameOf(resolution.root),
        title: resolution.root,
        detail: `Worktree path: ${resolution.root}`,
      };
    case 'main-worktree-removed':
      return {
        worktree: false,
        text: 'Worktree removed · read from the main checkout',
        branch: null,
        // Removal alone does not prove a merge (PR #1703 review).
        title: "The session's worktree was removed.",
        detail: "The session's worktree was removed.",
      };
    case 'main-worktrees-unchecked':
      return {
        worktree: false,
        text: 'From the main checkout · worktrees not checked',
        branch: null,
        title: 'git worktree list failed; only the main checkout was checked.',
        detail: 'git worktree list failed; only the main checkout was checked.',
      };
    default:
      return null;
  }
}

/** Typed absence or carrierless card presentation (design §4.4, §8.1 R2-3, F5). */
export interface TaskAbsence {
  readonly kind: TaskAbsenceKind;
  readonly pill: string;
  readonly headline: string;
  readonly detail: string;
  /** Accessible live-region announcement matching the card's absence classification. */
  readonly announcement: string;
  readonly contextTitle: string | null;
  readonly contextBullets: readonly string[];
  readonly contextNote: string | null;
  readonly contextMono: string | null;
  readonly showDocuments: boolean;
}

function resolutionWhere(resolution: SessionTaskLinkResolution | null): string {
  if (!resolution) return 'this checkout';
  return resolution.resolvedFrom === 'worktree'
    ? `worktree ${resolution.branch ?? basenameOf(resolution.root)}`
    : 'the main checkout';
}

function fallbackAnnouncementForAbsence(kind: TaskAbsenceKind): string {
  switch (kind) {
    case 'carrier-missing':
      return 'Task folder found, task.md missing';
    case 'folder-present-digest-null':
      return 'Task folder could not be read. Task metadata could not be read.';
    case 'listing-error':
      return 'Task folder could not be read. The host could not check the folder.';
    case 'confirmed-missing':
      return 'Task folder still not found';
    case 'search-incomplete':
      return 'Task folder could not be located. The search did not complete, so the folder may still exist.';
    case 'stale-positive':
      return 'Task folder could not be read at its last known location.';
  }
}

/**
 * Single absence precedence rule (§8.1 R2-3), evaluated in order via
 * {@link classifyTaskAbsence}:
 * 1. Validated `ready` listing wins (`carrier-missing` or `folder-present-digest-null`).
 * 2. Listing failure (`unreadable`, `rejected`, `too-many`, `failed`) renders
 *    the specific §4.4h failure copy — never a missing, incomplete, or
 *    last-known-location claim.
 * 3. Only a validated `missing` listing (or no listing call when there is no
 *    root) renders confirmed-miss (with `searchedWorktrees` when present),
 *    search-incomplete, or last-known-location variants.
 */
export function taskAbsence(
  lead: TaskSectionLead,
  outcome: TaskNullDigestOutcome | null = null,
): TaskAbsence {
  const kind = classifyTaskAbsence(lead, outcome);

  // Rule 1: validated ready listing wins.
  if (kind === 'carrier-missing') {
    return {
      kind,
      pill: 'No task.md',
      headline: 'Task folder found · task.md missing',
      detail: 'Task metadata and statistics are unavailable without task.md.',
      announcement: 'Task folder found, task.md missing',
      contextTitle: null,
      contextBullets: [],
      contextNote: null,
      contextMono: null,
      showDocuments: true,
    };
  }
  if (kind === 'folder-present-digest-null') {
    const resolution = lead.resolution;
    const detail = `The folder exists in ${resolutionWhere(resolution)}, but task metadata could not be read.`;
    return {
      kind,
      pill: 'Unreadable',
      headline: 'Task folder could not be read',
      detail,
      announcement: `Task folder could not be read. ${detail}`,
      contextTitle: resolution ? 'Last known location' : null,
      contextBullets: [],
      contextNote: null,
      contextMono: resolution ? resolution.root : null,
      showDocuments: true,
    };
  }

  // Rule 2: listing failure -> specific §4.4h failure copy, never missing/incomplete.
  if (kind === 'listing-error') {
    const detailByOutcome: Record<
      | 'listing-unreadable'
      | 'listing-rejected'
      | 'listing-too-many'
      | 'listing-failed',
      string
    > = {
      'listing-unreadable':
        'The host could not check the folder due to a permission or filesystem error.',
      'listing-rejected':
        'The host could not check the folder because it was blocked by workspace containment.',
      'listing-too-many':
        'The host could not check the folder because it has too many entries to list safely.',
      'listing-failed': 'The host could not check the folder.',
    };
    const detail =
      outcome === 'listing-unreadable' ||
      outcome === 'listing-rejected' ||
      outcome === 'listing-too-many' ||
      outcome === 'listing-failed'
        ? detailByOutcome[outcome]
        : detailByOutcome['listing-failed'];
    const resolution = lead.resolution;
    return {
      kind,
      pill: 'Unreadable',
      headline: 'Task folder could not be read',
      detail,
      announcement: `Task folder could not be read. ${detail}`,
      contextTitle: resolution ? 'Last known location' : null,
      contextBullets: [],
      contextNote: null,
      contextMono: resolution ? resolution.root : null,
      showDocuments: false,
    };
  }

  // Rule 3: validated missing listing or no listing (no root).
  if (kind === 'confirmed-missing') {
    if (lead.searchedWorktrees !== undefined && lead.searchedWorktrees > 0) {
      const noun =
        lead.searchedWorktrees === 1
          ? 'eligible worktree'
          : 'eligible worktrees';
      return {
        kind,
        pill: 'Missing',
        headline: 'Task folder not found',
        detail: 'The folder may have been deleted or renamed.',
        announcement: 'Task folder still not found',
        contextTitle: 'Searched',
        contextBullets: [
          'Open checkout (.ptah/specs)',
          `${lead.searchedWorktrees} ${noun}`,
        ],
        contextNote: null,
        contextMono: null,
        showDocuments: false,
      };
    }
    if (lead.searchedWorktrees === 0) {
      return {
        kind,
        pill: 'Missing',
        headline: 'Task folder not found in this checkout',
        detail:
          'No other eligible worktrees were registered. The folder may have been deleted or renamed.',
        announcement: 'Task folder still not found in this checkout',
        contextTitle: 'Searched',
        contextBullets: [
          'Open checkout (.ptah/specs)',
          '0 eligible worktrees registered',
        ],
        contextNote: null,
        contextMono: null,
        showDocuments: false,
      };
    }
    return {
      kind,
      pill: 'Missing',
      headline: 'Task folder not found',
      detail: 'The folder may have been deleted or renamed.',
      announcement: 'Task folder still not found',
      contextTitle: null,
      contextBullets: [],
      contextNote: null,
      contextMono: null,
      showDocuments: false,
    };
  }

  if (kind === 'search-incomplete') {
    const detail =
      'The search did not complete, so the folder may still exist.';
    return {
      kind,
      pill: 'Unlocated',
      headline: 'Task folder could not be located',
      detail,
      announcement: `Task folder could not be located. ${detail}`,
      contextTitle: 'Search incomplete',
      contextBullets: [],
      contextNote: 'One or more locations could not be checked by the host.',
      contextMono: null,
      showDocuments: false,
    };
  }

  const resolution = lead.resolution;
  const detail = `It was found in ${resolutionWhere(resolution)}, and may have been moved or deleted since.`;
  return {
    kind: 'stale-positive',
    pill: 'Unreadable',
    headline: 'Task folder could not be read',
    detail,
    announcement: `Task folder could not be read. ${detail}`,
    contextTitle: 'Last known location',
    contextBullets: [],
    contextNote: null,
    contextMono: resolution ? resolution.root : null,
    showDocuments: false,
  };
}

function basenameOf(path: string): string {
  return (
    path
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop() || path
  );
}

let nextTaskSectionId = 0;

@Component({
  selector: 'ptah-inspector-task-section',
  standalone: true,
  imports: [
    NgClass,
    NgTemplateOutlet,
    LucideAngularModule,
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahDisclosureComponent,
    PtahIconButtonDirective,
    PtahMeterComponent,
    PtahRelativeTimeComponent,
    PtahSkeletonComponent,
    PtahStatComponent,
    SurfaceSectionComponent,
    TaskCardBadgesComponent,
  ],
  providers: [SessionTaskReader],
  host: { '[class.task-menu-open]': 'menuOpen()' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (reader.state(); as state) {
      @let data = state.data;
      @let loading = state.status === 'loading';
      @let busy = loading || reader.rechecking();
      @let failed = state.status === 'error';
      @let digest = readyDigest();
      @let lastModified = digest?.lastModified;
      <ptah-surface-section
        tone="flush"
        class="task-section block border-t border-surface-border"
        padding="md"
        role="region"
        [attr.aria-labelledby]="headingId"
        [attr.aria-busy]="busy ? 'true' : null"
        (document:keydown.escape)="closeOnEscape()"
        (document:click)="closeOnOutsideClick($event)"
        data-inspector-section="task"
      >
        <div
          section-header
          class="flex min-w-0 items-center justify-between gap-2"
        >
          <h3
            #sectionHeading
            [id]="headingId"
            tabindex="-1"
            class="text-xs font-semibold uppercase tracking-wide text-base-content-muted focus:outline-none"
          >
            Task
          </h3>
          <div class="flex shrink-0 items-center gap-1">
            <button
              type="button"
              ptahButton
              variant="ghost"
              size="xs"
              aria-label="Open board — Tasks view"
              data-testid="task-open-board"
              (click)="openBoard()"
            >
              <lucide-angular
                [img]="boardIcon"
                class="size-3 shrink-0"
                aria-hidden="true"
              />
              Open board
            </button>
            @if (compact()) {
              <button
                type="button"
                class="task-disclose"
                data-testid="task-disclose"
                [attr.aria-expanded]="open()"
                [attr.aria-controls]="bodyId"
                [attr.aria-label]="discloseLabel()"
                (click)="toggleSection()"
              >
                <svg
                  class="task-chev"
                  aria-hidden="true"
                  focusable="false"
                  viewBox="0 0 24 24"
                >
                  <path
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="M6 9l6 6 6-6"
                  />
                </svg>
              </button>
            }
          </div>
        </div>

        <!-- Closed: one short row. Open: the full card below, unchanged. -->
        @if (!open() && compact(); as line) {
          <button
            type="button"
            class="task-row"
            data-testid="task-compact-row"
            [attr.data-kind]="line.kind"
            [attr.data-tone]="line.tone"
            [attr.aria-label]="line.ariaLabel"
            (click)="toggleSection()"
          >
            @if (line.status) {
              <lucide-angular
                [img]="statusIcon(line.status)"
                class="task-row-glyph"
                aria-hidden="true"
              />
            } @else {
              <lucide-angular
                [img]="line.kind === 'loading' ? pendingIcon : alertIcon"
                class="task-row-glyph"
                aria-hidden="true"
              />
            }
            <span class="task-row-title">{{ line.text }}</span>
            @if (line.statusText) {
              <span class="task-row-status" aria-hidden="true">{{
                line.statusText
              }}</span>
            }
            @if (line.lastModified; as changed) {
              <ptah-relative-time
                class="task-row-age"
                aria-hidden="true"
                [value]="changed"
              />
            }
          </button>
        }

        <div [id]="bodyId">
          @if (open()) {
            @if (state.status === 'unknown' && absence(); as gap) {
              <article
                class="task-block-card flex min-w-0 flex-col gap-2 rounded-box p-2.5 text-base-content"
                [attr.data-testid]="
                  gap.kind === 'carrier-missing'
                    ? 'task-carrier-missing'
                    : 'task-absent'
                "
              >
                <div
                  class="flex flex-nowrap items-center justify-between gap-1.5"
                >
                  <span
                    class="inline-flex h-5 min-w-0 shrink-0 items-center gap-1 rounded-full border bg-transparent px-1.5 text-[11px] font-medium leading-none text-state-need [border-color:color-mix(in_oklch,currentColor_60%,transparent)]"
                    data-testid="task-absence-pill"
                  >
                    <lucide-angular
                      [img]="alertIcon"
                      class="size-3 shrink-0"
                      aria-hidden="true"
                    />
                    <span class="truncate">{{ gap.pill }}</span>
                  </span>
                  @if (data?.lead?.taskId; as id) {
                    <span
                      ptahBadge
                      appearance="outline"
                      size="xs"
                      data-testid="task-id"
                      class="min-w-0 font-mono"
                      [title]="id"
                    >
                      <span class="ptah-badge-text">{{ id }}</span>
                    </span>
                  }
                </div>

                <div class="flex min-w-0 flex-col gap-0.5">
                  <p
                    class="text-[12.5px] font-semibold leading-[1.35] text-base-content"
                  >
                    {{ gap.headline }}
                  </p>
                  <p class="text-[11px] leading-[1.45] text-base-content-muted">
                    {{ gap.detail }}
                  </p>
                </div>

                @if (
                  gap.kind === 'carrier-missing' &&
                  (sourceLine() || otherWorktreesInfo())
                ) {
                  <ng-container [ngTemplateOutlet]="worktreeStripTpl" />
                }

                @if (gap.contextTitle) {
                  <div
                    class="flex flex-col gap-1 rounded-lg border border-surface-border px-2.5 py-2 text-[11px] text-base-content-muted"
                    data-testid="task-absence-context"
                  >
                    <span
                      class="text-[10.5px] font-semibold uppercase tracking-wide text-base-content"
                    >
                      {{ gap.contextTitle }}
                    </span>
                    @if (gap.contextBullets.length > 0) {
                      <ul
                        class="m-0 flex list-disc flex-col gap-0.5 pl-3.5 tabular-nums"
                      >
                        @for (bullet of gap.contextBullets; track bullet) {
                          <li>{{ bullet }}</li>
                        }
                      </ul>
                    }
                    @if (gap.contextNote) {
                      <p class="m-0 leading-[1.4]">{{ gap.contextNote }}</p>
                    }
                    @if (gap.contextMono) {
                      <p
                        class="m-0 break-all font-mono text-[11px] leading-[1.35] text-base-content-muted"
                      >
                        {{ gap.contextMono }}
                      </p>
                    }
                  </div>
                }

                <div class="flex flex-wrap items-center gap-2 pt-0.5">
                  <button
                    #recheckButton
                    type="button"
                    ptahButton
                    variant="secondary"
                    size="xs"
                    aria-label="Re-check task folder"
                    data-testid="task-recheck"
                    [attr.aria-disabled]="reader.rechecking() ? 'true' : null"
                    (click)="onRecheck()"
                  >
                    <lucide-angular
                      [img]="refreshIcon"
                      class="size-3 shrink-0"
                      aria-hidden="true"
                    />
                    {{ reader.rechecking() ? 'Re-checking…' : 'Re-check' }}
                  </button>
                  @if (reader.recheckError(); as recheckErr) {
                    <p
                      class="m-0 text-[11px] text-state-err"
                      data-testid="task-recheck-error"
                    >
                      {{ recheckErr }}
                    </p>
                  }
                </div>

                @if (gap.showDocuments) {
                  <div class="task-disclosures">
                    <ng-container [ngTemplateOutlet]="documentsDisclosureTpl" />
                  </div>
                }
              </article>
            } @else {
              <article
                class="task-block-card flex min-w-0 flex-col gap-2 rounded-box p-2.5 text-base-content"
                data-testid="task-card"
              >
                <!-- Slot 1: Card Header Row (Untinted outline status pill + age / partial / validation) -->
                <div
                  class="flex flex-nowrap items-center justify-between gap-1.5"
                >
                  <div class="flex min-w-0 items-center gap-1.5">
                    @if (data?.task; as task) {
                      <span
                        data-testid="task-status"
                        class="inline-flex h-5 min-w-0 items-center gap-1 rounded-full border bg-transparent px-1.5 text-[11px] font-medium leading-none [border-color:color-mix(in_oklch,currentColor_60%,transparent)]"
                        [class.text-state-run]="task.status === 'in_progress'"
                        [class.text-state-need]="task.status === 'in_review'"
                        [class.text-state-err]="task.status === 'blocked'"
                        [class.text-state-done]="task.status === 'done'"
                        [class.text-base-content-muted]="
                          task.status !== 'in_progress' &&
                          task.status !== 'in_review' &&
                          task.status !== 'blocked' &&
                          task.status !== 'done'
                        "
                      >
                        <lucide-angular
                          [img]="statusIcon(task.status)"
                          class="size-3 shrink-0"
                          aria-hidden="true"
                        />
                        <span class="truncate">{{
                          statusLabels[task.status]
                        }}</span>
                      </span>
                    } @else if (loading) {
                      <ptah-skeleton
                        [lines]="1"
                        size="sm"
                        class="block h-5 w-20 rounded-full"
                      />
                    } @else if (data?.lead?.taskId; as id) {
                      <span
                        ptahBadge
                        appearance="outline"
                        size="xs"
                        data-testid="task-id"
                        class="min-w-0 font-mono"
                        [title]="id"
                      >
                        <span class="ptah-badge-text">{{ id }}</span>
                      </span>
                    }
                  </div>

                  <div class="flex shrink-0 items-center gap-1.5">
                    @if (loading && !data?.task && data?.lead?.taskId; as id) {
                      <span
                        ptahBadge
                        appearance="outline"
                        size="xs"
                        data-testid="task-id"
                        class="min-w-0 font-mono"
                        [title]="id"
                      >
                        <span class="ptah-badge-text">{{ id }}</span>
                      </span>
                    } @else if (loading) {
                      <ptah-skeleton
                        [lines]="1"
                        size="sm"
                        class="block h-4 w-14"
                      />
                    } @else {
                      <span
                        class="text-[11px] tabular-nums text-base-content-muted"
                      >
                        @if (
                          lastModified !== null && lastModified !== undefined
                        ) {
                          <ptah-relative-time
                            class="tabular-nums text-base-content-muted"
                            [value]="lastModified"
                          />
                        } @else {
                          <span aria-hidden="true">—</span
                          ><span class="sr-only">not available</span>
                        }
                        @if (digest?.truncated) {
                          <span
                            [title]="
                              'Task digest limits reached: ' +
                              digest.truncatedReasons.join(', ')
                            "
                          >
                            · partial</span
                          >
                        }
                      </span>
                      @if (data?.task; as task) {
                        @if (!task.frontmatterValid) {
                          <lucide-angular
                            [img]="alertIcon"
                            class="size-3 shrink-0 text-state-need"
                            [title]="
                              task.validationIssues.join('; ') ||
                              'Frontmatter validation warning'
                            "
                            [attr.aria-label]="
                              task.validationIssues.length +
                              ' validation warning(s)'
                            "
                          />
                        }
                      }
                    }
                  </div>
                </div>

                <!-- Slot 2: Identity Block (Parent crumb, 2-line title, monospace folder ID) -->
                @if (data?.task; as task) {
                  <div class="flex min-w-0 flex-col gap-0.5">
                    @if (task.parent; as parent) {
                      <div
                        class="flex min-w-0 items-center gap-1 font-mono text-[11px] text-base-content-muted"
                        [title]="'Parent task: ' + parent"
                        data-testid="task-parent"
                      >
                        <lucide-angular
                          [img]="parentIcon"
                          class="size-2.5 shrink-0"
                          aria-hidden="true"
                        />
                        <span class="truncate">{{ parent }}</span>
                      </div>
                    }
                    <p
                      class="line-clamp-2 text-[13px] font-semibold leading-[1.35] tracking-[-0.005em] text-base-content"
                      [title]="task.title"
                    >
                      {{ task.title }}
                    </p>
                    @if (data?.lead?.taskId; as id) {
                      <span
                        data-testid="task-id"
                        class="truncate font-mono text-[11px] text-base-content-muted"
                        [title]="id"
                        >{{ id }}/</span
                      >
                    }
                  </div>

                  <!-- Slot 3: Meta Badges Row (reused TaskCardBadgesComponent) -->
                  <ptah-task-card-badges
                    [type]="task.type"
                    [estimate]="task.estimate"
                    [executor]="task.executor"
                    [duplicates]="task.duplicates"
                    [mergedEvidence]="task.mergedEvidence"
                  />

                  <!-- Slot 4: Labels Strip -->
                  @if (visibleLabels().length > 0) {
                    <div
                      class="flex min-w-0 flex-wrap items-center gap-1"
                      data-testid="task-labels"
                    >
                      @for (label of visibleLabels(); track label) {
                        @let chip = labelChip(label);
                        <!-- Literal keys, so the ui-class audit can prove them; the
                         spec pins this map to LABEL_CHIP_CLASSES. -->
                        <span
                          class="inline-flex h-[18px] max-w-[8.5rem] items-center rounded-badge border px-1.5 text-[11px] font-medium leading-none"
                          [ngClass]="{
                            'bg-zinc-100 text-zinc-800 border-zinc-700':
                              chip ===
                              'bg-zinc-100 text-zinc-800 border-zinc-700',
                            'bg-red-100 text-red-800 border-red-700':
                              chip === 'bg-red-100 text-red-800 border-red-700',
                            'bg-orange-100 text-orange-800 border-orange-700':
                              chip ===
                              'bg-orange-100 text-orange-800 border-orange-700',
                            'bg-green-100 text-green-800 border-green-700':
                              chip ===
                              'bg-green-100 text-green-800 border-green-700',
                            'bg-cyan-100 text-cyan-800 border-cyan-700':
                              chip ===
                              'bg-cyan-100 text-cyan-800 border-cyan-700',
                            'bg-sky-100 text-sky-800 border-sky-700':
                              chip === 'bg-sky-100 text-sky-800 border-sky-700',
                            'bg-indigo-100 text-indigo-800 border-indigo-700':
                              chip ===
                              'bg-indigo-100 text-indigo-800 border-indigo-700',
                            'bg-fuchsia-100 text-fuchsia-800 border-fuchsia-700':
                              chip ===
                              'bg-fuchsia-100 text-fuchsia-800 border-fuchsia-700',
                          }"
                          data-testid="task-label-chip"
                          [title]="label"
                        >
                          <span class="ptah-badge-text">{{ label }}</span>
                        </span>
                      }
                      @if (hiddenLabels().length > 0) {
                        <span
                          ptahBadge
                          size="xs"
                          appearance="outline"
                          tone="neutral"
                          class="tabular-nums"
                          [title]="hiddenLabels().join(', ')"
                          >+{{ hiddenLabels().length }}</span
                        >
                      }
                    </div>
                  }
                } @else if (loading) {
                  <div class="flex flex-col gap-1.5" aria-hidden="true">
                    <ptah-skeleton [lines]="2" size="sm" class="block w-full" />
                    <div class="flex items-center gap-1.5">
                      <ptah-skeleton
                        [lines]="1"
                        size="sm"
                        class="block h-4 w-16"
                      />
                      <ptah-skeleton
                        [lines]="1"
                        size="sm"
                        class="block h-4 w-10"
                      />
                      <ptah-skeleton
                        [lines]="1"
                        size="sm"
                        class="block h-4 w-20"
                      />
                    </div>
                  </div>
                }

                <!-- Slot 5: Worktree Source Strip -->
                @if (sourceLine() || otherWorktreesInfo()) {
                  <ng-container [ngTemplateOutlet]="worktreeStripTpl" />
                }

                <!-- Slot 6: Relations Strip (+ present-but-hidden related list) -->
                @if (
                  (data?.task?.dependsOn?.length ?? 0) > 0 ||
                  (data?.task?.relatesTo?.length ?? 0) > 0 ||
                  relatedCount() > 0
                ) {
                  <div class="flex min-w-0 flex-col gap-1">
                    <div
                      class="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-base-content-muted"
                      data-testid="task-relations"
                    >
                      @if (data?.task; as task) {
                        @if (task.dependsOn.length > 0) {
                          <span
                            class="inline-flex items-center gap-1 whitespace-nowrap"
                            [title]="'Depends on: ' + task.dependsOn.join(', ')"
                          >
                            <lucide-angular
                              [img]="branchIcon"
                              class="size-3 shrink-0"
                              aria-hidden="true"
                            />
                            <b class="tabular-nums text-base-content">{{
                              task.dependsOn.length
                            }}</b>
                            {{ task.dependsOn.length === 1 ? 'dep' : 'deps' }}
                          </span>
                        }
                        @if (task.relatesTo.length > 0) {
                          <span
                            class="inline-flex items-center gap-1 whitespace-nowrap"
                            [title]="'Related: ' + task.relatesTo.join(', ')"
                          >
                            <lucide-angular
                              [img]="linkIcon"
                              class="size-3 shrink-0"
                              aria-hidden="true"
                            />
                            <b class="tabular-nums text-base-content">{{
                              task.relatesTo.length
                            }}</b>
                            related
                          </span>
                        }
                      }
                      @if (relatedCount() > 0) {
                        <button
                          type="button"
                          class="task-chip min-h-6 min-w-6 items-center"
                          [attr.aria-expanded]="relatedOpen()"
                          [attr.aria-controls]="relatedId"
                          [attr.aria-label]="relatedLabel()"
                          (click)="relatedOpen.set(!relatedOpen())"
                        >
                          <span
                            ptahBadge
                            size="xs"
                            appearance="outline"
                            tone="neutral"
                            class="tabular-nums"
                            >+{{ relatedCount() }} related</span
                          >
                        </button>
                      }
                    </div>

                    @if (data && relatedCount() > 0) {
                      <ul
                        [id]="relatedId"
                        [hidden]="!relatedOpen()"
                        [class.flex]="relatedOpen()"
                        [class.hidden]="!relatedOpen()"
                        aria-label="Other linked tasks"
                        class="mt-1 flex-col gap-0.5 border-t border-surface-border pt-1.5"
                      >
                        @for (related of data.related; track related.taskId) {
                          <li
                            class="truncate font-mono text-[11px] text-base-content-muted"
                            [title]="related.title ?? related.taskId"
                          >
                            {{ related.taskId }}
                            @if (related.title) {
                              · {{ related.title }}
                            }
                          </li>
                        }
                      </ul>
                    }
                  </div>
                }

                <!-- Slot 7: Batch Progress Meter Row (deprecated stage removed per U2) -->
                <div
                  class="flex items-center gap-2 text-[11px] text-base-content-muted"
                >
                  @if (digest?.progress; as progress) {
                    @if (progressCapped()) {
                      <ptah-meter
                        class="min-w-0 flex-1"
                        role="img"
                        [attr.aria-label]="
                          'Task progress incomplete: at least ' +
                          progress.done +
                          ' of at least ' +
                          progress.total +
                          ' tasks complete, ' +
                          progress.source +
                          ' was read in part'
                        "
                        label=""
                        [value]="0"
                        [max]="0"
                        size="xs"
                        [hideLabel]="true"
                        [showValue]="false"
                        [animate]="false"
                      />
                      <span
                        class="shrink-0"
                        aria-hidden="true"
                        [title]="progress.source + ' was read in part'"
                      >
                        <b class="tabular-nums text-base-content"
                          >≥{{ progress.done }}/≥{{ progress.total }}</b
                        >
                        tasks
                      </span>
                    } @else {
                      <ptah-meter
                        class="min-w-0 flex-1"
                        [value]="progress.done"
                        [max]="progress.total"
                        [label]="
                          progress.done +
                          ' of ' +
                          progress.total +
                          ' tasks complete, from ' +
                          progress.source
                        "
                        size="xs"
                        tone="neutral"
                        [hideLabel]="true"
                        [showValue]="false"
                        [animate]="false"
                        barRole="progressbar"
                      />
                      <span
                        class="shrink-0"
                        aria-hidden="true"
                        [title]="'Task progress from ' + progress.source"
                      >
                        <b class="tabular-nums text-base-content"
                          >{{ progress.done }}/{{ progress.total }}</b
                        >
                        tasks
                      </span>
                    }
                  } @else {
                    <ptah-meter
                      class="min-w-0 flex-1"
                      role="img"
                      aria-label="Task progress not available"
                      label=""
                      [value]="0"
                      [max]="0"
                      size="xs"
                      [hideLabel]="true"
                      [showValue]="false"
                      [animate]="false"
                    />
                    <span class="shrink-0"
                      ><span aria-hidden="true">—</span
                      ><span class="sr-only">Not available</span> tasks</span
                    >
                  }
                </div>

                <!-- Slot 8: Digest Metrics Well -->
                <div
                  class="rounded-lg border border-surface-border px-2 py-1.5"
                >
                  <div
                    class="task-stats"
                    role="group"
                    aria-label="Task statistics"
                  >
                    @for (stat of stats(); track stat.id) {
                      <div
                        class="task-stat"
                        role="group"
                        [attr.aria-label]="
                          stat.name +
                          ': ' +
                          (loading
                            ? 'loading'
                            : (stat.value ?? 'not available'))
                        "
                      >
                        <ptah-stat
                          aria-hidden="true"
                          appearance="plain"
                          size="xs"
                          [attr.data-testid]="'task-stat-' + stat.id"
                          [class.pending-stat]="
                            stat.id === 'pending' &&
                            stat.value !== null &&
                            stat.value > 0
                          "
                          [label]="stat.label"
                          [value]="loading ? '' : (stat.value ?? '—')"
                          placeholder=""
                          [valueTone]="stat.tone"
                          [title]="stat.title"
                        >
                          @if (
                            stat.id === 'pending' &&
                            stat.value !== null &&
                            stat.value > 0
                          ) {
                            <lucide-angular
                              ptahStatIcon
                              [img]="pendingIcon"
                              class="size-3 text-state-need"
                            />
                          }
                          @if (loading) {
                            <ptah-skeleton
                              ptahStatMedia
                              [lines]="1"
                              size="sm"
                              class="block h-5 w-7 pt-1.5"
                            />
                          }
                        </ptah-stat>
                      </div>
                    }
                  </div>
                </div>

                <!-- Slot 9: Digest Error Inline Strip -->
                @if (failed) {
                  <div
                    role="status"
                    class="flex items-center gap-2 rounded-lg border border-surface-border px-2 py-1.5 text-xs text-base-content-muted"
                  >
                    <lucide-angular
                      [img]="alertIcon"
                      class="size-3.5 shrink-0 text-state-need"
                      aria-hidden="true"
                    />
                    <span class="flex-1">Task statistics unavailable</span>
                    <button
                      type="button"
                      ptahButton
                      variant="ghost"
                      size="xs"
                      aria-label="Retry loading task statistics"
                      (click)="reader.retry()"
                    >
                      Retry
                    </button>
                  </div>
                }

                <!-- Slot 10: Footer Disclosures (Documents & Folders) -->
                <div class="task-disclosures">
                  <ng-container [ngTemplateOutlet]="documentsDisclosureTpl" />

                  @let folders = digest?.directories ?? [];
                  @if (folders.length) {
                    <ptah-disclosure
                      class="folders-disclosure"
                      label=""
                      size="sm"
                      [open]="foldersOpen()"
                      (openChange)="foldersOpen.set($event)"
                    >
                      <span ptahDisclosureLead aria-hidden="true">Folders</span>
                      <span ptahDisclosureSummary class="tile-summary">
                        <span class="sr-only">{{
                          folderDisclosureLabel()
                        }}</span>
                        <span
                          aria-hidden="true"
                          class="text-base font-semibold tabular-nums"
                          >{{ folderCount() }}</span
                        >
                        <span aria-hidden="true" class="tile-sub">
                          <b class="tabular-nums">{{ folderFileTotal() }}</b>
                          files
                        </span>
                      </span>
                      @if (foldersOpen()) {
                        <div
                          class="task-panel"
                          role="region"
                          aria-label="Task folders, file counts only"
                        >
                          <ul class="grid">
                            @for (folder of folders; track folder.name) {
                              <li
                                class="flex min-w-0 items-baseline gap-x-2 text-[11px] leading-[18px] text-base-content-muted"
                              >
                                <lucide-angular
                                  [img]="folderIcon"
                                  class="size-3 shrink-0 self-center"
                                  aria-hidden="true"
                                />
                                <span
                                  class="flex-1 truncate font-mono text-base-content"
                                  [title]="folder.name + '/'"
                                  >{{ folder.name }}/</span
                                >
                                @if (!hasFolderCount(folder)) {
                                  <span class="shrink-0">not counted</span>
                                } @else {
                                  @if (
                                    folder.markdown > 0 || folder.images > 0
                                  ) {
                                    <span class="shrink-0 tabular-nums">
                                      @if (folder.markdown > 0) {
                                        {{ folder.markdown }} md
                                      }
                                      @if (
                                        folder.markdown > 0 && folder.images > 0
                                      ) {
                                        ·
                                      }
                                      @if (folder.images > 0) {
                                        {{ folder.images }} img
                                      }
                                    </span>
                                  }
                                  <span class="shrink-0 tabular-nums"
                                    ><b
                                      >{{ folder.truncated ? '≥' : ''
                                      }}{{ folder.files }}</b
                                    >
                                    files</span
                                  >
                                }
                              </li>
                            }
                          </ul>
                        </div>
                      }
                    </ptah-disclosure>
                  } @else if (loading || failed) {
                    <button
                      type="button"
                      disabled
                      class="folders-unavailable"
                      [attr.aria-label]="
                        loading ? 'Folders loading' : 'Folders not available'
                      "
                    >
                      <span class="text-xs text-base-content-muted"
                        >Folders</span
                      >
                      <span
                        class="block text-base font-semibold text-base-content-muted"
                      >
                        @if (failed) {
                          —
                        }
                      </span>
                      <span class="tile-sub">
                        @if (failed) {
                          files —
                        }
                      </span>
                    </button>
                    @if (loading) {
                      <div
                        class="folder-skeleton pointer-events-none grid gap-2"
                      >
                        <ptah-skeleton
                          [lines]="1"
                          size="sm"
                          class="block w-7"
                        />
                        <ptah-skeleton
                          [lines]="1"
                          size="sm"
                          class="block w-11"
                        />
                      </div>
                    }
                  }
                </div>
              </article>
            }

            <!-- Shared polite live region for Re-check lifecycle announcements (§3, §6.3) -->
            <p
              class="sr-only"
              [attr.role]="recheckAnnouncement() ? 'status' : null"
              aria-live="polite"
              aria-atomic="true"
              data-testid="task-recheck-status"
            >
              {{ recheckAnnouncement() }}
            </p>

            <!-- Reusable Worktree Source Strip (Loaded, Worktree & Carrierless states) -->
            <ng-template #worktreeStripTpl>
              <div class="flex min-w-0 flex-wrap items-center gap-1.5">
                @if (sourceLine(); as source) {
                  @if (source.worktree) {
                    <button
                      type="button"
                      data-testid="task-source"
                      class="task-source peer inline-flex min-h-6 min-w-6 max-w-full items-center"
                      [attr.aria-expanded]="sourceDetailOpen()"
                      [attr.aria-controls]="sourceDetailId"
                      [attr.aria-describedby]="sourceDetailId"
                      [title]="source.title"
                      (click)="sourceDetailOpen.set(!sourceDetailOpen())"
                    >
                      <span
                        ptahBadge
                        size="xs"
                        appearance="outline"
                        tone="info"
                        class="min-w-0 gap-1 font-mono"
                      >
                        <lucide-angular
                          [img]="branchIcon"
                          class="size-3 shrink-0"
                          aria-hidden="true"
                        />
                        <span class="ptah-badge-text">{{ source.branch }}</span>
                      </span>
                    </button>
                  } @else {
                    <p
                      data-testid="task-source"
                      class="m-0 text-[11px] text-base-content-muted"
                      [title]="source.title"
                      [attr.aria-describedby]="sourceDetailId"
                    >
                      {{ source.text }}
                    </p>
                  }
                }

                @if (otherWorktreesInfo(); as other) {
                  <button
                    type="button"
                    data-testid="task-other-worktrees"
                    class="task-chip task-other-worktrees peer/other inline-flex min-h-6 min-w-6 items-center"
                    [attr.aria-expanded]="otherWorktreesOpen()"
                    [attr.aria-controls]="otherWorktreesDetailId"
                    [attr.aria-label]="other.ariaLabel"
                    [title]="other.title"
                    (click)="otherWorktreesOpen.set(!otherWorktreesOpen())"
                  >
                    <span
                      ptahBadge
                      size="xs"
                      appearance="outline"
                      tone="neutral"
                      class="tabular-nums"
                      >{{ other.pillText }}</span
                    >
                  </button>
                }

                @if (sourceLine(); as source) {
                  @if (source.worktree) {
                    <p
                      data-testid="task-source-detail"
                      [id]="sourceDetailId"
                      class="task-source-detail order-last m-0 basis-full rounded-md border border-surface-border px-1.5 py-1 font-mono text-[11px] leading-[1.35] text-base-content-muted whitespace-normal break-all peer-focus-visible:not-sr-only peer-focus-visible:block"
                      [class.sr-only]="!sourceDetailOpen()"
                      [title]="source.title"
                    >
                      {{ source.detail }}
                    </p>
                  } @else {
                    <p
                      data-testid="task-source-detail"
                      [id]="sourceDetailId"
                      class="sr-only"
                      [title]="source.title"
                    >
                      {{ source.detail }}
                    </p>
                  }
                }

                @if (otherWorktreesInfo(); as other) {
                  <p
                    data-testid="task-other-worktrees-detail"
                    [id]="otherWorktreesDetailId"
                    class="task-other-worktrees-detail order-last m-0 basis-full rounded-md border border-surface-border px-1.5 py-1 font-mono text-[11px] leading-[1.35] text-base-content-muted whitespace-normal break-words peer-focus-visible/other:not-sr-only peer-focus-visible/other:block"
                    [class.sr-only]="!otherWorktreesOpen()"
                  >
                    {{ other.detail }}
                  </p>
                }
              </div>
            </ng-template>

            <!-- Reusable Documents Disclosure (Loaded, Error & Carrierless states) -->
            <ng-template #documentsDisclosureTpl>
              @let docs = documentGroups();
              <ptah-disclosure
                class="documents-disclosure"
                label=""
                size="sm"
                [open]="documentsOpen()"
                (openChange)="setDocumentsOpen($event)"
              >
                <span ptahDisclosureLead aria-hidden="true">Documents</span>
                <span ptahDisclosureSummary class="tile-summary">
                  <span class="sr-only">{{ documentDisclosureLabel() }}</span>
                  <span
                    aria-hidden="true"
                    class="text-base font-semibold tabular-nums"
                    >{{ docs.primary.length + docs.other.length }}</span
                  >
                  @if (!loading) {
                    <span aria-hidden="true" class="tile-sub tabular-nums">
                      {{ reviewSummary() }}
                      @if (reviseCount() > 0) {
                        ·
                        <span class="font-semibold tabular-nums text-state-need"
                          >! {{ reviseCount() }} revise</span
                        >
                      } @else if (allReviewsApproved()) {
                        ·
                        <span class="font-semibold text-state-done"
                          >✓ approved</span
                        >
                      }
                    </span>
                  }
                </span>
                @if (loading) {
                  <ptah-skeleton
                    ptahDisclosureMeta
                    [lines]="1"
                    size="sm"
                    class="disclosure-skeleton pointer-events-none block w-16"
                  />
                }

                @if (documentsOpen()) {
                  <div
                    class="task-panel"
                    role="region"
                    aria-label="Task documents"
                  >
                    <div class="flex flex-wrap items-center gap-1">
                      @for (doc of docs.primary; track doc.name) {
                        <button
                          type="button"
                          class="task-chip max-w-full"
                          [disabled]="doc.unreadable"
                          [attr.aria-label]="doc.label"
                          [attr.aria-pressed]="
                            reader.preview()?.file === doc.name
                          "
                          [attr.aria-controls]="
                            reader.preview()?.file === doc.name
                              ? previewId
                              : null
                          "
                          [title]="doc.label"
                          (click)="toggleDocument(doc.name)"
                        >
                          <span
                            ptahBadge
                            appearance="outline"
                            class="min-w-0 gap-1 font-mono"
                          >
                            <lucide-angular
                              [img]="fileIcon"
                              class="size-3 shrink-0"
                              aria-hidden="true"
                            />
                            <span class="ptah-badge-text">{{ doc.name }}</span>
                            @if (doc.unreadable) {
                              <span class="shrink-0 text-base-content-muted"
                                >unreadable</span
                              >
                            } @else if (doc.review) {
                              @switch (doc.review.verdict) {
                                @case ('Approved') {
                                  <span class="verdict text-state-done">
                                    <lucide-angular
                                      [img]="checkIcon"
                                      class="size-3"
                                    />
                                    Approved
                                  </span>
                                }
                                @case ('Revise') {
                                  <span class="verdict text-state-need">
                                    <lucide-angular
                                      [img]="pendingIcon"
                                      class="size-3"
                                    />
                                    Revise
                                  </span>
                                }
                                @default {
                                  <span class="verdict text-base-content-muted"
                                    >—</span
                                  >
                                }
                              }
                              @if (doc.review.findings) {
                                <span
                                  class="shrink-0 tabular-nums text-base-content-muted"
                                  >{{ doc.review.findings }}</span
                                >
                              }
                            }
                          </span>
                        </button>
                      }
                      @if (docs.other.length) {
                        <div #dropdownRoot class="min-w-0 max-w-full">
                          <button
                            #documentsToggle
                            type="button"
                            class="task-chip"
                            aria-haspopup="menu"
                            [attr.aria-expanded]="menuOpen()"
                            [attr.aria-controls]="documentsMenuId"
                            [attr.aria-label]="
                              docs.other.length + ' more task documents'
                            "
                            (click)="toggleMenu($event)"
                            (keydown.arrowdown)="openMenuFromKeyboard($event)"
                          >
                            <span
                              ptahBadge
                              appearance="outline"
                              class="tabular-nums"
                              >+{{ docs.other.length }} more</span
                            >
                          </button>
                          <ul
                            [id]="documentsMenuId"
                            role="menu"
                            aria-label="More task documents"
                            [hidden]="!menuOpen()"
                            [class.hidden]="!menuOpen()"
                            (keydown)="navigateMenu($event)"
                            (focusout)="closeOnFocusLeave($event)"
                            class="document-menu"
                          >
                            @if (menuOpen()) {
                              @for (doc of docs.other; track doc.name) {
                                <li role="none">
                                  <button
                                    type="button"
                                    ptahButton
                                    variant="ghost"
                                    size="xs"
                                    role="menuitem"
                                    tabindex="-1"
                                    class="w-full min-w-0 justify-start font-mono"
                                    [title]="doc.label"
                                    [attr.aria-label]="doc.label"
                                    (click)="selectOtherDocument(doc.name)"
                                  >
                                    <span class="truncate">{{ doc.name }}</span>
                                  </button>
                                </li>
                              }
                            }
                          </ul>
                        </div>
                      }
                      @if (
                        !docs.primary.length && !docs.other.length && !loading
                      ) {
                        <p class="text-xs text-base-content-muted">
                          No documents yet
                        </p>
                      }
                    </div>

                    @if (reader.preview(); as preview) {
                      <div
                        [id]="previewId"
                        role="region"
                        [attr.aria-label]="'Preview of ' + preview.file"
                        class="mt-2 min-w-0 rounded-lg border border-surface-border bg-surface-1 p-2.5"
                      >
                        <div
                          class="flex items-baseline justify-between gap-2 text-xs"
                        >
                          <span
                            class="min-w-0 flex-1 truncate font-mono"
                            [title]="preview.file"
                            >{{ preview.file }}</span
                          >
                          @if (reader.canOpen && preview.status === 'ready') {
                            <button
                              #openButton
                              type="button"
                              ptahButton
                              variant="ghost"
                              size="xs"
                              [attr.aria-describedby]="
                                reader.openError()?.file === preview.file
                                  ? openErrorId
                                  : null
                              "
                              (click)="
                                reader.openDocument(preview.file, openButton)
                              "
                            >
                              Open
                            </button>
                          }
                          <button
                            type="button"
                            ptahIconButton
                            variant="ghost"
                            size="xs"
                            label="Close document preview"
                            (click)="reader.closePreview()"
                          >
                            ×
                          </button>
                        </div>
                        @switch (preview.status) {
                          @case ('loading') {
                            <div
                              role="status"
                              aria-label="Loading document preview"
                            >
                              <ptah-skeleton shape="block" size="sm" />
                            </div>
                          }
                          @case ('error') {
                            <p class="text-xs text-base-content-muted">
                              {{ documentFailure[preview.reason] }}
                              <button
                                type="button"
                                ptahButton
                                variant="ghost"
                                size="xs"
                                (click)="reader.previewDocument(preview.file)"
                              >
                                Retry
                              </button>
                            </p>
                          }
                          @case ('ready') {
                            <pre
                              class="mt-1 max-h-[12lh] overflow-auto whitespace-pre-wrap break-words font-mono text-xs leading-4 text-base-content-muted"
                              >{{ preview.content }}</pre>
                          }
                        }
                        @if (reader.openError()?.file === preview.file) {
                          <p
                            [id]="openErrorId"
                            role="alert"
                            class="text-[11px] text-state-err"
                          >
                            Could not open {{ preview.file }}.
                            @if (reader.openError(); as openError) {
                              {{ documentFailure[openError.reason] }}
                            }
                          </p>
                        }
                      </div>
                    }
                  </div>
                }
              </ptah-disclosure>
            </ng-template>
          }
        </div>
      </ptah-surface-section>
    }
  `,
  styles: `
    :host {
      container-type: inline-size;
    }
    /* TASK_2026_2492, the closed state: one short row. */
    .task-disclose {
      display: grid;
      flex: none;
      place-items: center;
      width: 18px;
      height: 18px;
      padding: 0;
      border: 0;
      border-radius: var(--rounded-btn);
      background: transparent;
      color: var(--base-content-muted);
      font: inherit;
      cursor: pointer;
    }
    .task-disclose:hover {
      background: var(--surface-block-fill-hover);
    }
    /* base-content, not primary: primary is about 1.40:1 on the light
       surface and fails the 3:1 minimum for a focus indicator. */
    .task-disclose:focus-visible {
      outline: 2px solid var(--base-content);
      outline-offset: 2px;
    }
    .task-chev {
      display: block;
      width: 12px;
      height: 12px;
      transition: transform var(--ptah-duration-fast) var(--ptah-ease-standard);
    }
    .task-disclose[aria-expanded='true'] .task-chev {
      transform: rotate(180deg);
    }
    .task-row {
      display: flex;
      align-items: center;
      gap: var(--ptah-space-2);
      width: 100%;
      min-height: 24px;
      padding: 0;
      border: 0;
      background: transparent;
      color: var(--base-content);
      font: inherit;
      text-align: left;
      cursor: pointer;
    }
    .task-row:hover {
      background: var(--surface-block-fill-hover);
    }
    .task-row:focus-visible {
      outline: 2px solid var(--base-content);
      outline-offset: -2px;
    }
    .task-row-glyph {
      flex: none;
      width: 14px;
      height: 14px;
      color: currentColor;
    }
    .task-row-title {
      flex: 1 1 auto;
      min-width: 0;
      overflow: hidden;
      font-size: 12px;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--base-content);
    }
    .task-row-status,
    .task-row-age {
      flex: none;
      font-size: 11px;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      color: var(--base-content-muted);
    }
    /* The tone inks the glyph only; the text stays base-content, because
       every state colour fails contrast as text in at least one theme. It
       rides the data-tone attribute, not a class, so the row keeps one static
       class list: ui-class-audit cannot prove a built class expression safe. */
    .task-row[data-tone='run'] {
      color: var(--state-ink-run);
    }
    .task-row[data-tone='need'] {
      color: var(--state-ink-need);
    }
    .task-row[data-tone='error'] {
      color: var(--state-ink-err);
    }
    .task-row[data-tone='done'] {
      color: var(--state-ink-done);
    }
    .task-row[data-tone='idle'] {
      color: var(--state-ink-idle);
    }
    @media (prefers-reduced-motion: reduce) {
      .task-chev {
        transition: none;
      }
    }
    :host(.task-menu-open) {
      position: relative;
      z-index: 20;
    }
    .task-section ::ng-deep > section {
      padding: 0.75rem;
      gap: 0.5rem;
    }
    .task-block-card {
      background: var(--surface-block-fill);
      border: var(--ptah-border-width) solid var(--elev-block-ink);
      box-shadow: var(--elev-block-shadow);
      transition:
        background-color var(--ptah-duration-fast) var(--ptah-ease-standard),
        border-color var(--ptah-duration-fast) var(--ptah-ease-standard),
        box-shadow var(--ptah-duration-fast) var(--ptah-ease-standard);
    }
    .task-block-card:hover {
      background: var(--surface-block-fill-hover);
    }
    .task-block-card:has(:focus-visible) {
      border-color: var(--elev-block-ink-strong);
      box-shadow: var(--elev-block-shadow-strong);
    }
    @media (prefers-reduced-motion: reduce) {
      .task-block-card {
        transition: none;
      }
    }
    /* :hover is named here for the same reason as on the plan-limit block: \`.task-block-card\`
       alone loses to \`.task-block-card:hover\`, so hover would hand the wash back to a user who
       asked for an opaque surface. */
    @media (prefers-reduced-transparency: reduce), (prefers-contrast: more) {
      .task-block-card,
      .task-block-card:hover {
        background: var(--surface-2);
      }
    }
    .task-stats,
    .task-disclosures {
      display: grid;
      min-width: 0;
    }
    .task-stats {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
    .task-stat {
      --ptah-chart-warn: var(--state-ink-need);
      min-width: 0;
      padding: 0.125rem 0.25rem 0.25rem 0.5rem;
    }
    .task-stat + .task-stat {
      border-inline-start: 1px solid var(--surface-border);
    }
    .task-stat:first-child {
      padding-inline-start: 0;
    }
    .pending-stat ::ng-deep [ptahStatIcon] {
      inset: 0.125rem auto auto 0;
    }
    .pending-stat ::ng-deep > div > span:nth-child(2) {
      padding-inline: 0.875rem 0;
    }
    @container (max-width: 380px) {
      .task-block-card {
        box-shadow: var(--elev-block-shadow-sm);
      }
      /* The focus rule must be repeated here. Outside the query,
         \`.task-block-card:has(:focus-visible)\` is (0,2,0) and outranks the (0,1,0) resting rule
         above, so a focused narrow card would keep the 4px offset while its resting neighbour
         shows 3px. This selector matches that specificity and comes later, so it wins. */
      .task-block-card:has(:focus-visible) {
        box-shadow: var(--elev-block-shadow-strong-sm);
      }
      .task-stats {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
      .task-stat:nth-child(n + 3) {
        border-block-start: 1px solid var(--surface-border);
      }
      .task-stat + .task-stat:nth-child(odd) {
        border-inline-start: 0;
        padding-inline-start: 0;
      }
    }
    .task-disclosures {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      grid-template-rows: auto auto auto;
      border-top: 1px solid var(--surface-border);
      padding-block-start: 0.5rem;
    }
    .task-disclosures > ptah-disclosure {
      display: contents;
    }
    .task-disclosures ::ng-deep ptah-disclosure > div:first-child {
      grid-row: 1;
      position: relative;
      display: grid;
      min-width: 0;
      align-items: start;
    }
    .documents-disclosure ::ng-deep > div:first-child {
      grid-column: 1;
    }
    .documents-disclosure:only-child ::ng-deep > div:first-child {
      grid-column: 1 / -1;
    }
    .folders-disclosure ::ng-deep > div:first-child,
    .folders-unavailable {
      grid-column: 2;
      border-inline-start: 1px solid var(--surface-border);
      padding-inline-start: 0.5rem;
    }
    .task-disclosures ::ng-deep ptah-disclosure > div:first-child > button {
      display: grid;
      grid-template-columns: auto 1fr;
      justify-content: start;
      column-gap: 0.25rem;
      row-gap: 0.125rem;
      min-height: 3.5rem;
      text-align: start;
      font-weight: normal;
      color: oklch(var(--bcm, var(--bc)));
    }
    .task-disclosures
      ::ng-deep
      ptah-disclosure
      > div:first-child
      > button
      > svg {
      grid-area: 1 / 2;
      width: 0.75rem;
      height: 0.75rem;
    }
    .task-disclosures
      ::ng-deep
      ptah-disclosure
      > div:first-child
      > button
      > [ptahDisclosureLead] {
      grid-area: 1 / 1;
    }
    .task-disclosures
      ::ng-deep
      ptah-disclosure
      > div:first-child
      > button
      > span:empty {
      display: none;
    }
    .task-disclosures ::ng-deep ptah-disclosure > div:last-child {
      grid-column: 1 / -1;
      min-width: 0;
    }
    .documents-disclosure ::ng-deep > div:last-child {
      grid-row: 2;
    }
    .folders-disclosure ::ng-deep > div:last-child {
      grid-row: 3;
    }
    .tile-summary {
      display: grid;
      grid-column: 1 / -1;
      color: oklch(var(--bc));
    }
    .tile-sub {
      display: block;
      font-size: 0.6875rem;
      font-variant-numeric: tabular-nums;
      color: oklch(var(--bcm, var(--bc)));
    }
    .disclosure-skeleton {
      position: absolute;
      inset: auto auto 0.125rem 0;
    }
    .folders-unavailable {
      grid-row: 1;
      min-height: 3.5rem;
      display: grid;
      gap: 0.125rem;
      text-align: start;
    }
    .folder-skeleton {
      grid-area: 1 / 2;
      align-self: end;
      margin: 0 0 0.125rem 0.5625rem;
    }
    .task-panel {
      position: relative;
      margin-top: 0.375rem;
      border: 1px solid var(--surface-border-strong);
      border-radius: var(--ptah-card-radius);
      background: var(--surface-3);
      box-shadow: var(--elev-shadow-raised);
      padding: 0.625rem 0.75rem;
    }
    .task-chip {
      display: inline-flex;
      align-items: center;
      min-width: 1.5rem;
      min-height: 1.5rem;
      border-radius: var(--ptah-radius-chip);
    }
    .task-chip:disabled {
      opacity: 0.75;
    }
    .task-chip[aria-pressed='true'] > span,
    .task-chip:not(:disabled):hover > span {
      border-color: var(--surface-border-strong);
    }
    .task-chip:focus-visible,
    .task-source:focus-visible {
      outline: var(--ptah-focus-ring-width) solid var(--ptah-focus-ring-color);
      outline-offset: var(--ptah-focus-ring-offset);
    }
    .task-source:focus-visible ~ .task-source-detail,
    .task-other-worktrees:focus-visible ~ .task-other-worktrees-detail {
      padding: 0.25rem 0.375rem;
      border: 1px solid var(--surface-border);
    }
    .verdict {
      display: inline-flex;
      align-items: center;
      gap: 0.125rem;
      flex-shrink: 0;
      font-weight: 600;
    }
    .document-menu[hidden] {
      display: none;
    }
    .document-menu {
      position: absolute;
      z-index: 20;
      inset-inline-start: 0.75rem;
      margin-top: 0.25rem;
      width: max-content;
      max-width: min(15rem, calc(100% - 1.5rem));
      max-height: 14rem;
      overflow: auto;
      border: 1px solid var(--surface-border);
      border-radius: var(--ptah-card-radius);
      background: var(--surface-1);
      padding: 0.25rem;
      box-shadow: var(--elev-shadow-raised);
    }
  `,
})
export class InspectorTaskSectionComponent {
  protected readonly reader = inject(SessionTaskReader);
  private readonly appState = inject(AppStateManager);
  private readonly injector = inject(Injector);
  readonly tabId = input.required<string>();

  protected readonly fileIcon = FileText;
  protected readonly folderIcon = Folder;
  protected readonly alertIcon = TriangleAlert;
  protected readonly pendingIcon = CircleAlert;
  protected readonly branchIcon = GitBranch;
  protected readonly linkIcon = Link2;
  protected readonly parentIcon = CornerLeftUp;
  protected readonly boardIcon = LayoutGrid;
  protected readonly refreshIcon = RefreshCw;
  protected readonly checkIcon = Check;
  protected readonly statusLabels = TASK_STATUS_LABELS;
  protected readonly documentFailure = DOCUMENT_FAILURE;
  protected readonly labelChip = labelChipClass;

  private readonly sectionId = ++nextTaskSectionId;
  protected readonly headingId = `ptah-task-h-${this.sectionId}`;
  protected readonly sourceDetailId = `ptah-task-source-${this.sectionId}`;
  protected readonly otherWorktreesDetailId = `ptah-task-other-wt-${this.sectionId}`;
  protected readonly relatedId = `ptah-task-related-${this.sectionId}`;
  protected readonly documentsMenuId = `ptah-task-documents-menu-${this.sectionId}`;
  protected readonly previewId = `ptah-task-preview-${this.sectionId}`;
  protected readonly openErrorId = `ptah-task-open-err-${this.sectionId}`;
  protected readonly bodyId = `ptah-task-body-${this.sectionId}`;

  /**
   * View-scoped on purpose, as the stats summary does it: the chat view lists
   * the state in its own `providers`, and anything rendered outside that view
   * keeps its own instance rather than failing to inject.
   */
  private readonly expansion =
    inject(StatsTileExpansionState, { optional: true }) ??
    new StatsTileExpansionState();

  /**
   * One flag for the section, not one per document (TASK_2026_2492).
   *
   * A state the compact row cannot summarise stays open: a closed row with
   * nothing in it would hide the card behind a control that is not there.
   */
  protected open(): boolean {
    if (!this.compact()) return true;
    return this.expansion.isOpen(
      this.expansion.sessionKey(this, this.tabId()),
      TASK_SECTION_TILE_ID,
    );
  }

  protected toggleSection(): void {
    const wasOpen = this.open();
    this.expansion.toggle(
      this.expansion.sessionKey(this, this.tabId()),
      TASK_SECTION_TILE_ID,
    );
    // Collapsing removes the body, so its own disclosures must not stay
    // "open": the documents menu would otherwise reappear on the next open
    // and swallow the first Escape press.
    if (wasOpen) {
      this.dismissMenu(false);
      this.documentsOpen.set(false);
      this.foldersOpen.set(false);
      this.sourceDetailOpen.set(false);
      this.otherWorktreesOpen.set(false);
      this.relatedOpen.set(false);
    }
  }

  /** The closed row: one line that summarises whichever state the card is in. */
  protected readonly compact = computed(() => {
    const state = this.reader.state();
    const data = state?.data;
    return taskCompactSummary({
      status: state?.status,
      task: data?.task ?? null,
      taskId: data?.lead?.taskId ?? null,
      absencePill: this.absence()?.pill ?? null,
      lastModified: this.readyDigest()?.lastModified ?? null,
    });
  });

  protected discloseLabel(): string {
    return taskDiscloseLabel(this.open(), this.compact());
  }

  private readonly sectionHeading =
    viewChild<ElementRef<HTMLHeadingElement>>('sectionHeading');
  private readonly recheckButton =
    viewChild<ElementRef<HTMLButtonElement>>('recheckButton');
  private readonly dropdownRoot =
    viewChild<ElementRef<HTMLElement>>('dropdownRoot');
  private readonly documentsToggle =
    viewChild<ElementRef<HTMLButtonElement>>('documentsToggle');

  private recheckInteractionSeq = 0;
  private destroyed = false;

  protected readonly sourceDetailOpen = signal(false);
  protected readonly otherWorktreesOpen = signal(false);
  protected readonly relatedOpen = signal(false);
  protected readonly documentsOpen = signal(false);
  protected readonly foldersOpen = signal(false);
  protected readonly menuOpen = signal(false);
  protected readonly recheckAnnouncement = signal('');

  protected readonly sourceLine = computed(() =>
    taskSourceLine(this.reader.state()?.data?.lead.resolution ?? null),
  );

  protected readonly otherWorktreesInfo = computed(() => {
    const resolution = this.reader.state()?.data?.lead.resolution;
    const count = resolution?.otherWorktreeCount;
    if (!count || count <= 0) return null;
    const names = resolution.otherWorktrees;
    const noun = count === 1 ? 'worktree' : 'worktrees';
    const hasNames = Array.isArray(names) && names.length > 0;
    const detail = hasNames
      ? `Also in: ${names.join(', ')}`
      : `Also present in ${count} other eligible ${noun}`;
    return {
      count,
      pillText: `also in ${count} ${noun}`,
      ariaLabel: `Also present in ${count} other eligible ${noun}`,
      title: detail,
      detail,
    };
  });

  protected readonly visibleLabels = computed(
    () => this.reader.state()?.data?.task?.labels.slice(0, 3) ?? [],
  );

  protected readonly hiddenLabels = computed(
    () => this.reader.state()?.data?.task?.labels.slice(3) ?? [],
  );

  protected readonly absence = computed(() => {
    const data = this.reader.state()?.data;
    return data?.lead
      ? taskAbsence(data.lead, data.nullDigestOutcome ?? null)
      : null;
  });

  protected readonly readyDigest = computed(() => {
    const state = this.reader.state();
    return state?.status === 'ready' ? (state.data?.digest ?? null) : null;
  });

  /** Progress counted from a capped `batches.md` read covers only a prefix. */
  protected readonly progressCapped = computed(() => {
    const digest = this.readyDigest();
    const source = digest?.progress?.source;
    return (
      source !== undefined &&
      digest?.documents.some(
        (doc) => doc.name === source && doc.extraction === 'capped',
      ) === true
    );
  });

  protected readonly stats = computed<TaskStat[]>(() => {
    const digest = this.readyDigest();
    const pending = digest?.decisions?.pendingUser ?? null;
    const questions = digest?.openQuestions ?? null;
    const stats: TaskStat[] = [
      {
        id: 'decisions',
        label: 'Decisions',
        name: 'Decisions',
        title: 'Rows in decisions.md',
        value: digest?.decisions?.rows ?? null,
      },
      {
        id: 'pending',
        label: 'Pending you',
        name: 'Pending you',
        title: 'Decisions waiting for you',
        value: pending,
        tone: pending !== null && pending > 0 ? 'warn' : 'muted',
      },
      {
        id: 'questions',
        label: 'Questions',
        name: 'Open questions',
        title: 'Open questions',
        value: questions,
        tone: questions !== null && questions > 0 ? 'info' : 'muted',
      },
      {
        id: 'entries',
        label: 'Entries',
        name: 'Entries',
        title: 'Top-level files and folders in the task folder',
        value: digest?.entryCount ?? null,
      },
    ];
    return stats.map((stat) => ({
      ...stat,
      tone: stat.value === null ? 'muted' : stat.tone,
    }));
  });

  private readonly reviews = computed(() => this.readyDigest()?.reviews);
  protected readonly reviseCount = computed(
    () =>
      this.reviews()?.filter((review) => review.verdict === 'REVISE').length ??
      0,
  );
  protected readonly allReviewsApproved = computed(() => {
    const reviews = this.reviews();
    return (
      !!reviews?.length &&
      reviews.every((review) => review.verdict === 'APPROVED')
    );
  });
  protected readonly reviewSummary = computed(() => {
    if (!this.readyDigest()) return 'reviews —';
    const count = this.reviews()?.length ?? 0;
    return count === 0
      ? 'no reviews'
      : count === 1
        ? '1 review'
        : `${count} reviews`;
  });

  protected readonly documentGroups = computed(() => {
    const data = this.reader.state()?.data;
    if (!data?.digest) {
      const { primary, other } = groupTaskDocuments(data?.documents ?? []);
      const plain = (name: string) => ({
        name,
        label: `Open ${name}`,
        unreadable: false,
        review: null,
      });
      return { primary: primary.map(plain), other: other.map(plain) };
    }
    const { primary, other } = groupTaskDocuments(data.digest.documents);
    const reviews = new Map(
      this.reviews()?.map((review) => [review.file, review]),
    );
    const present = (doc: TaskDigestDocument) => {
      const { name, kind, readable } = doc;
      const unreadable = readable === false;
      const result = reviews.get(name);
      const showFindings =
        result?.serious != null &&
        (result.extraction === 'ok' || result.extraction === 'capped');
      const review =
        kind === 'reviews'
          ? {
              verdict:
                result?.verdict === 'APPROVED'
                  ? 'Approved'
                  : result?.verdict === 'REVISE'
                    ? 'Revise'
                    : null,
              findings: showFindings
                ? `${result.serious}·${result.moderate ?? '—'}·${result.minor ?? '—'}`
                : null,
            }
          : null;
      let label = unreadable ? `${name}, unreadable` : `Open ${name}`;
      if (review && !unreadable) {
        label += `, review verdict ${review.verdict ?? 'not available'}`;
        if (showFindings) {
          label += `, ${result.serious} serious, ${result.moderate ?? 'not available'} moderate, ${result.minor ?? 'not available'} minor findings`;
        }
      }
      return { name, unreadable, review, label };
    };
    return { primary: primary.map(present), other: other.map(present) };
  });

  protected readonly documentDisclosureLabel = computed(() => {
    const { primary, other } = this.documentGroups();
    const count = primary.length + other.length;
    const summary = this.reviewSummary();
    const revise = this.reviseCount();
    const reviewLabel =
      this.reader.state()?.status === 'loading'
        ? 'reviews loading'
        : summary === 'reviews —'
          ? 'reviews not available'
          : summary;
    const verdict = revise
      ? `, ${revise} revise`
      : this.allReviewsApproved()
        ? ', approved'
        : '';
    return `${count} ${count === 1 ? 'document' : 'documents'}, ${reviewLabel}${verdict}. ${this.documentsOpen() ? 'Hide' : 'Show'} documents`;
  });

  /** The top-level entry cap can leave folders out of `directories`. */
  private readonly foldersOmitted = computed(
    () => this.readyDigest()?.truncatedReasons.includes('entries') ?? false,
  );

  private readonly folderFiles = computed(() => {
    const folders = this.readyDigest()?.directories ?? [];
    const counted = folders.filter((folder) => this.hasFolderCount(folder));
    const lowerBound =
      this.foldersOmitted() || folders.some((folder) => folder.truncated);
    if (!counted.length || (counted.length < folders.length && !lowerBound))
      return null;
    return {
      total: counted.reduce((sum, folder) => sum + folder.files, 0),
      lowerBound,
    };
  });

  protected hasFolderCount(
    folder: NonNullable<TaskDigest['directories']>[number],
  ): boolean {
    return folder.counted !== false && folder.files != null;
  }

  protected readonly folderFileTotal = computed(() => {
    const files = this.folderFiles();
    return files ? `${files.lowerBound ? '≥' : ''}${files.total}` : '—';
  });

  protected readonly folderCount = computed(() => {
    const count = this.readyDigest()?.directories?.length ?? 0;
    return `${this.foldersOmitted() ? '≥' : ''}${count}`;
  });

  protected readonly folderDisclosureLabel = computed(() => {
    const count = this.readyDigest()?.directories?.length ?? 0;
    const files = this.folderFiles();
    const total = files
      ? `${files.lowerBound ? 'at least ' : ''}${files.total} ${files.total === 1 ? 'file' : 'files'}`
      : 'file count not available';
    const folders = `${this.foldersOmitted() ? 'at least ' : ''}${count} ${count === 1 ? 'folder' : 'folders'}`;
    return `${folders}, ${total}. ${this.foldersOpen() ? 'Hide' : 'Show'} folders`;
  });

  protected readonly relatedCount = computed(
    () => this.reader.state()?.data?.related.length ?? 0,
  );
  protected readonly relatedLabel = computed(() => {
    const count = this.relatedCount();
    return `${this.relatedOpen() ? 'Hide' : 'Show'} ${count} related ${count === 1 ? 'task' : 'tasks'}`;
  });

  constructor() {
    this.reader.bind(this.tabId);
    effect(() => {
      this.tabId();
      this.reader.contextRevision();
      this.recheckInteractionSeq++;
      this.sourceDetailOpen.set(false);
      this.otherWorktreesOpen.set(false);
      this.relatedOpen.set(false);
      this.documentsOpen.set(false);
      this.foldersOpen.set(false);
      this.menuOpen.set(false);
      this.recheckAnnouncement.set('');
    });
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      this.recheckInteractionSeq++;
    });
  }

  protected openBoard(): void {
    this.appState.setCurrentView('tasks');
  }

  protected async onRecheck(): Promise<void> {
    if (this.destroyed || this.reader.rechecking()) return;
    const interaction = ++this.recheckInteractionSeq;
    const startedTabId = this.tabId();
    const startedContextRevision = this.reader.contextRevision();
    const wasAbsent = this.reader.state()?.status === 'unknown';
    const recheckEl = this.recheckButton()?.nativeElement ?? null;
    const wasRecheckFocused =
      recheckEl !== null && recheckEl.ownerDocument.activeElement === recheckEl;
    this.recheckAnnouncement.set('Re-checking task folder…');
    const outcome = await this.reader.recheck();
    if (
      this.destroyed ||
      interaction !== this.recheckInteractionSeq ||
      this.tabId() !== startedTabId ||
      this.reader.contextRevision() !== startedContextRevision
    ) {
      return;
    }
    const targetBound =
      outcome === 'loaded' ||
      outcome === 'error' ||
      outcome === 'carrier-missing' ||
      outcome === 'folder-present-digest-null' ||
      outcome === 'listing-error' ||
      outcome === 'confirmed-missing' ||
      outcome === 'search-incomplete' ||
      outcome === 'stale-positive';
    if (targetBound && !this.reader.isRecheckTargetCurrent()) {
      // The target moved after the outcome was classified; the section is
      // reading the new root, so say nothing about the old one (r3 F5).
      this.recheckAnnouncement.set('');
      return;
    }
    switch (outcome) {
      case 'loaded':
        this.recheckAnnouncement.set('Task folder loaded');
        if (wasAbsent && wasRecheckFocused) {
          afterNextRender(
            () => {
              if (
                this.destroyed ||
                interaction !== this.recheckInteractionSeq ||
                this.tabId() !== startedTabId ||
                this.reader.contextRevision() !== startedContextRevision ||
                !this.reader.isRecheckTargetCurrent() ||
                this.reader.state()?.status !== 'ready'
              ) {
                return;
              }
              const heading = this.sectionHeading()?.nativeElement;
              if (!heading) return;
              const active = heading.ownerDocument.activeElement;
              const focusLostOrOnRecheck =
                !active ||
                active === heading.ownerDocument.body ||
                (recheckEl !== null && recheckEl.contains(active));
              if (!focusLostOrOnRecheck) {
                return;
              }
              heading.focus();
            },
            { injector: this.injector },
          );
        }
        break;
      case 'carrier-missing':
      case 'folder-present-digest-null':
      case 'listing-error':
      case 'confirmed-missing':
      case 'search-incomplete':
      case 'stale-positive':
        this.recheckAnnouncement.set(
          this.absence()?.announcement ??
            fallbackAnnouncementForAbsence(outcome),
        );
        if (wasRecheckFocused) {
          this.restoreRecheckFocusIfLost(
            interaction,
            startedTabId,
            startedContextRevision,
          );
        }
        break;
      case 'error':
        this.recheckAnnouncement.set('Task statistics unavailable');
        break;
      case 'failed':
        this.recheckAnnouncement.set(
          this.reader.recheckError() ??
            'Could not re-check task folder. Try again.',
        );
        if (wasRecheckFocused) {
          this.restoreRecheckFocusIfLost(
            interaction,
            startedTabId,
            startedContextRevision,
          );
        }
        break;
      case 'superseded':
      case 'unlinked':
        this.recheckAnnouncement.set('');
        break;
      case 'ignored':
        break;
    }
  }

  private restoreRecheckFocusIfLost(
    interaction: number,
    startedTabId: string,
    startedContextRevision: number,
  ): void {
    afterNextRender(
      () => {
        if (
          this.destroyed ||
          interaction !== this.recheckInteractionSeq ||
          this.tabId() !== startedTabId ||
          this.reader.contextRevision() !== startedContextRevision ||
          this.reader.state()?.status !== 'unknown'
        ) {
          return;
        }
        const btn = this.recheckButton()?.nativeElement;
        if (!btn) return;
        const active = btn.ownerDocument.activeElement;
        if (!active || active === btn.ownerDocument.body) {
          btn.focus();
        }
      },
      { injector: this.injector },
    );
  }

  protected setDocumentsOpen(open: boolean): void {
    this.documentsOpen.set(open);
    if (!open) this.menuOpen.set(false);
  }

  protected toggleDocument(file: string): void {
    if (this.reader.preview()?.file === file) this.reader.closePreview();
    else void this.reader.previewDocument(file);
  }

  protected toggleMenu(event: MouseEvent): void {
    this.menuOpen.update((open) => !open);
    if (this.menuOpen() && event.detail === 0) this.focusFirstMenuItem();
  }

  protected openMenuFromKeyboard(event: Event): void {
    event.preventDefault();
    this.menuOpen.set(true);
    this.focusFirstMenuItem();
  }

  private focusFirstMenuItem(): void {
    afterNextRender(() => this.menuItems()[0]?.focus(), {
      injector: this.injector,
    });
  }

  protected navigateMenu(event: KeyboardEvent): void {
    const buttons = this.menuItems();
    const current = buttons.findIndex((button) => button === event.target);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const offset = event.key === 'ArrowDown' ? 1 : -1;
      buttons[(current + offset + buttons.length) % buttons.length]?.focus();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      buttons[event.key === 'Home' ? 0 : buttons.length - 1]?.focus();
    }
  }

  private menuItems(): HTMLButtonElement[] {
    const root = this.dropdownRoot()?.nativeElement;
    return root
      ? Array.from(
          root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
        )
      : [];
  }

  protected selectOtherDocument(file: string): void {
    this.dismissMenu();
    this.toggleDocument(file);
  }

  protected closeOnEscape(): void {
    if (this.menuOpen()) this.dismissMenu();
    else this.reader.closePreview();
  }

  /** Tab out of the menu closes it and leaves focus where Tab moved it. */
  protected closeOnFocusLeave(event: FocusEvent): void {
    const next = event.relatedTarget;
    const root = this.dropdownRoot()?.nativeElement;
    if (this.menuOpen() && !(next instanceof Node && root?.contains(next))) {
      this.dismissMenu(false);
    }
  }

  protected closeOnOutsideClick(event: MouseEvent): void {
    const target = event.target;
    const root = this.dropdownRoot()?.nativeElement;
    if (
      this.menuOpen() &&
      target instanceof Node &&
      root &&
      !root.contains(target)
    ) {
      this.dismissMenu(root.contains(root.ownerDocument.activeElement));
    }
  }

  private dismissMenu(returnFocus = true): void {
    this.menuOpen.set(false);
    if (returnFocus) this.documentsToggle()?.nativeElement.focus();
  }

  protected statusIcon(status: TaskStatus): LucideIconData {
    return STATUS_ICON[status];
  }
}
