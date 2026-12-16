import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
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
import { PTAH_CLOCK, type PtahClock } from '@ptah-extension/ui';
import { labelChipClass } from '@ptah-extension/tasks-ui/presentation';
import type { SectionState } from '../../../services/session-inspector';
import {
  groupTaskDocuments,
  InspectorTaskSectionComponent,
} from './inspector-task-section.component';
import {
  documentExcerpt,
  SessionTaskReader,
  type TaskDocumentOpenError,
  type TaskDocumentPreview,
  type TaskNullDigestOutcome,
  type TaskRecheckOutcome,
  type TaskSectionData,
} from './session-task-reader';

const NOW = Date.UTC(2026, 10, 23);
const TASK: TaskDigest['task'] = {
  id: 'TASK_2026_878_eae4',
  folderName: 'TASK_2026_878_eae4',
  status: 'in_progress',
  title: 'Revamp landing page sections below the hero',
  type: 'FEATURE',
  dependsOn: [],
  duplicates: [],
  relatesTo: [],
  labels: [],
  created: null,
  updated: null,
  frontmatterValid: true,
  validationIssues: [],
};

function taskDocument(
  name: string,
  kind: TaskDigestDocument['kind'],
  fields: Partial<TaskDigestDocument> = {},
): TaskDigestDocument {
  return {
    name,
    kind,
    group: name,
    revision: 0,
    latest: true,
    openable: true,
    readable: null,
    extraction: 'none',
    size: 50,
    mtime: 0,
    ...fields,
  };
}

const DOCUMENTS: TaskDigestDocument[] = [
  taskDocument(CARRIER_FILE, 'carrier'),
  taskDocument(TASK_DESCRIPTION_FILE, 'requirements'),
  taskDocument('design-spec.md', 'design'),
  taskDocument(IMPLEMENTATION_PLAN_FILE, 'plan'),
  taskDocument(BATCHES_FILE, 'batches'),
  taskDocument('test-report.md', 'reports'),
];

function taskData(
  digest: TaskDigest | null,
  documents = digest?.documents.map((doc) => doc.name) ?? [],
  nullDigestOutcome: TaskNullDigestOutcome | null = null,
): TaskSectionData {
  return {
    lead: { taskId: TASK.id, missing: false, resolution: null },
    task: digest?.task ?? null,
    digest,
    documents,
    nullDigestOutcome,
    related: [],
  };
}

function readyState(
  digest: Partial<TaskDigest> = {},
): SectionState<TaskSectionData> {
  return {
    status: 'ready',
    data: taskData({
      task: TASK,
      truncated: false,
      truncatedReasons: [],
      entryCount: 17,
      lastModified: NOW - 60_000,
      documents: DOCUMENTS,
      counts: {
        carrier: 1,
        handoff: 0,
        requirements: 1,
        design: 1,
        plan: 1,
        batches: 1,
        decisions: 0,
        reviews: 0,
        reports: 1,
        other: 0,
      },
      ...digest,
    }),
  };
}

function review(
  file: string,
  verdict: NonNullable<TaskDigest['reviews']>[number]['verdict'],
) {
  return {
    file,
    verdict,
    subject: file,
    revision: 1,
    round: 1,
    serious: 2,
    moderate: 1,
    minor: 0,
    extraction: 'ok' as const,
  };
}

describe('InspectorTaskSectionComponent', () => {
  const state = signal<SectionState<TaskSectionData> | null>(null);
  const openError = signal<TaskDocumentOpenError | null>(null);
  const preview = signal<TaskDocumentPreview | null>(null);
  const rechecking = signal(false);
  const recheckError = signal<string | null>(null);
  const contextRevision = signal(1);
  let recheckTargetCurrent = true;
  const setCurrentView = jest.fn();
  const reader = {
    state,
    canOpen: true,
    openError,
    preview,
    rechecking,
    recheckError,
    contextRevision,
    previewDocument: jest.fn((file: string) => {
      preview.set({ file, status: 'ready', content: 'Preview text' });
    }),
    closePreview: jest.fn(() => preview.set(null)),
    bind: jest.fn(),
    retry: jest.fn(),
    recheck: jest.fn<Promise<TaskRecheckOutcome>, []>(() =>
      Promise.resolve('confirmed-missing'),
    ),
    openDocument: jest.fn(),
    isRecheckTargetCurrent: jest.fn(() => recheckTargetCurrent),
  };

  beforeEach(() => {
    recheckTargetCurrent = true;
    state.set(null);
    openError.set(null);
    preview.set(null);
    rechecking.set(false);
    recheckError.set(null);
    contextRevision.set(1);
    jest.clearAllMocks();
    TestBed.configureTestingModule({
      imports: [InspectorTaskSectionComponent],
      providers: [
        { provide: AppStateManager, useValue: { setCurrentView } },
        {
          provide: PTAH_CLOCK,
          useValue: {
            now: signal(NOW),
            acquire: () => () => undefined,
          } satisfies PtahClock,
        },
      ],
    });
    TestBed.overrideComponent(InspectorTaskSectionComponent, {
      set: { providers: [{ provide: SessionTaskReader, useValue: reader }] },
    });
  });

  /**
   * TASK_2026_2492 put the card behind a disclosure: closed the section is one
   * short row, open it is the card these tests assert. `mount` therefore opens
   * the section, so every existing test keeps asserting the same markup.
   * `mount(state, { closed: true })` leaves it closed for the row tests.
   */
  function mount(
    nextState: SectionState<TaskSectionData> | null = readyState(),
    options: { closed?: boolean } = {},
  ) {
    state.set(nextState);
    const fixture = TestBed.createComponent(InspectorTaskSectionComponent);
    fixture.componentRef.setInput('tabId', 'tab-1');
    fixture.detectChanges();
    if (!options.closed) {
      const root0: HTMLElement = fixture.nativeElement;
      root0.querySelector<HTMLButtonElement>('[data-testid="task-disclose"]')?.click();
      fixture.detectChanges();
    }
    const root: HTMLElement = fixture.nativeElement;
    const button = (selector: string) =>
      root.querySelector<HTMLButtonElement>(selector);
    const disclosure = (name: 'documents' | 'folders') =>
      button('.' + name + '-disclosure button[aria-expanded]');
    const click = (element: HTMLButtonElement | null) => {
      expect(element).not.toBeNull();
      element?.click();
      fixture.detectChanges();
    };
    return { fixture, root, button, disclosure, click };
  }

  it('renders nothing without a linked task', () => {
    const { root } = mount(null);
    expect(root.querySelector('ptah-surface-section')).toBeNull();
  });

  // TASK_2026_2492, concept "C closed + D opened".
  describe('compact closed state', () => {
    it('shows one short row and no card until it is opened', () => {
      const { root } = mount(readyState(), { closed: true });
      const row = root.querySelector('[data-testid="task-compact-row"]');
      expect(row).not.toBeNull();
      expect(row?.getAttribute('data-kind')).toBe('task');
      // The card's own controls are absent, not merely hidden by styling.
      expect(root.querySelector('[data-testid="task-recheck"]')).toBeNull();
      expect(root.querySelector('[data-testid="task-source"]')).toBeNull();
      // The header keeps Open board, so the board is reachable while closed.
      expect(root.querySelector('[data-testid="task-open-board"]')).not.toBeNull();
    });

    it('names the row and the disclosure, and wires aria-controls', () => {
      const { root } = mount(readyState(), { closed: true });
      const row = root.querySelector('[data-testid="task-compact-row"]');
      const disclose = root.querySelector('[data-testid="task-disclose"]');
      expect(row?.getAttribute('aria-label')).toMatch(/^Task .+, .+$/);
      expect(disclose?.getAttribute('aria-expanded')).toBe('false');
      expect(disclose?.getAttribute('aria-label')).toContain(
        'Show the full task detail',
      );
      const bodyId = disclose?.getAttribute('aria-controls') ?? '';
      expect(bodyId).not.toBe('');
      expect(root.querySelector(`#${bodyId}`)).not.toBeNull();
    });

    it('opens and closes from the row and from the disclosure', () => {
      const { root, fixture } = mount(readyState(), { closed: true });
      const click = (selector: string) => {
        root.querySelector<HTMLButtonElement>(selector)?.click();
        fixture.detectChanges();
      };
      click('[data-testid="task-compact-row"]');
      expect(root.querySelector('[data-testid="task-compact-row"]')).toBeNull();
      expect(
        root.querySelector('[data-testid="task-disclose"]')?.getAttribute('aria-expanded'),
      ).toBe('true');
      click('[data-testid="task-disclose"]');
      expect(root.querySelector('[data-testid="task-compact-row"]')).not.toBeNull();
    });

    it('puts no flow content inside the row and names every button', () => {
      const { root } = mount(readyState(), { closed: true });
      for (const button of root.querySelectorAll('button')) {
        const label = button.getAttribute('aria-label')?.trim() ?? '';
        const text = button.textContent?.trim() ?? '';
        expect(label.length > 0 || text.length > 0).toBe(true);
        expect(
          button.querySelector('div, p, section, ul, ol, li, h1, h2, h3, h4, h5, h6, table'),
        ).toBeNull();
      }
      const row = root.querySelector('[data-testid="task-compact-row"]');
      // The status word and the age repeat the accessible name, so they are
      // decorative; the name already carries both.
      for (const selector of ['.task-row-glyph', '.task-row-status', '.task-row-age']) {
        for (const node of row?.querySelectorAll(selector) ?? []) {
          // Hidden itself, or inside a hidden host: lucide copies its class
          // onto the inner svg, which the aria-hidden host already covers.
          expect(node.closest('[aria-hidden="true"]')).not.toBeNull();
        }
      }
    });

    it('summarises an absent task folder on the row', () => {
      const data = taskData(null);
      const { root } = mount(
        { status: 'unknown', data, error: null } as SectionState<TaskSectionData>,
        { closed: true },
      );
      const row = root.querySelector('[data-testid="task-compact-row"]');
      expect(row?.getAttribute('data-kind')).toBe('absent');
      expect(row?.getAttribute('aria-label')).toContain('Task: ');
    });
  });

  it('keeps the missing linked folder state', () => {
    const data = taskData(null);
    const { root } = mount({
      status: 'unknown',
      data: { ...data, lead: { ...data.lead, missing: true } },
    });
    expect(root.textContent).toContain('Task folder not found');
    expect(
      root.querySelector('[data-testid="task-id"]')?.textContent?.trim(),
    ).toBe(TASK.id);
  });

  describe('task source (TASK_2026_2412 0f-S1, design §3.5)', () => {
    const WORKTREE = 'C:/repo/.claude-worktrees/feature';
    function resolved(
      resolution: SessionTaskLinkResolution | null,
      missing = false,
    ): SectionState<TaskSectionData> {
      const ready = readyState();
      return {
        ...ready,
        data: ready.data && {
          ...ready.data,
          lead: { taskId: TASK.id, missing, resolution },
        },
      };
    }
    function absent(
      resolution: SessionTaskLinkResolution | null,
      missing: boolean,
      options?: {
        searchedWorktrees?: number;
        nullDigestOutcome?: TaskNullDigestOutcome | null;
        documents?: readonly string[];
      },
    ): SectionState<TaskSectionData> {
      const data = taskData(
        null,
        options?.documents ?? [],
        options?.nullDigestOutcome ?? 'listing-missing',
      );
      return {
        status: 'unknown',
        data: {
          ...data,
          lead: {
            taskId: TASK.id,
            missing,
            ...(options?.searchedWorktrees !== undefined
              ? { searchedWorktrees: options.searchedWorktrees }
              : {}),
            resolution,
          },
        },
      };
    }
    const source = (root: HTMLElement) =>
      root.querySelector<HTMLElement>('[data-testid="task-source"]');
    const absence = (root: HTMLElement) =>
      root
        .querySelector('[data-testid="task-absent"]')
        ?.textContent?.replace(/\s+/g, ' ')
        .trim();

    it('shows the worktree branch with the worktree path as tooltip', () => {
      const { root } = mount(
        resolved({
          resolvedFrom: 'worktree',
          root: WORKTREE,
          branch: 'feat/x',
          searchedWorktrees: 2,
        }),
      );
      expect(root.textContent).toContain(TASK.title);
      expect(source(root)?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
        'feat/x',
      );
      expect(source(root)?.getAttribute('title')).toBe(WORKTREE);
      expect(source(root)?.querySelector('lucide-angular')).not.toBeNull();
    });

    it('makes the worktree path reachable without hover and wraps without ellipsis (a11y)', () => {
      const { root, click } = mount(
        resolved({
          resolvedFrom: 'worktree',
          root: WORKTREE,
          branch: 'feat/x',
          searchedWorktrees: 2,
        }),
      );
      const pill = source(root) as HTMLButtonElement | null;
      const detail = root.querySelector<HTMLElement>(
        '[data-testid="task-source-detail"]',
      );
      expect(pill?.tagName).toBe('BUTTON');
      expect(pill?.getAttribute('aria-expanded')).toBe('false');
      expect(pill?.getAttribute('aria-controls')).toBe(detail?.id);
      expect(detail?.textContent?.trim()).toBe(`Worktree path: ${WORKTREE}`);
      expect(detail?.id).toBeTruthy();
      expect(pill?.getAttribute('aria-describedby')).toBe(detail?.id);
      // Hidden until keyboard focus or toggle, then wrapped cleanly with zero ellipsis.
      expect(detail?.classList).toContain('sr-only');
      expect(detail?.classList).toContain('peer-focus-visible:not-sr-only');
      expect(detail?.classList).toContain('whitespace-normal');
      expect(detail?.classList).toContain('break-all');
      expect(detail?.classList).not.toContain('truncate');
      expect(detail?.classList).not.toContain('peer-focus-visible:whitespace-nowrap');
      expect(pill?.classList).toContain('peer');

      click(pill);
      expect(pill?.getAttribute('aria-expanded')).toBe('true');
      expect(detail?.classList).not.toContain('sr-only');
    });

    it('describes a main-checkout source without making it focusable', () => {
      const { root } = mount(
        resolved({
          resolvedFrom: 'main-worktree-removed',
          root: 'C:/repo',
          branch: null,
          searchedWorktrees: 1,
        }),
      );
      expect(source(root)?.hasAttribute('tabindex')).toBe(false);
      // PR #1703 review: removal alone does not prove a merge, so neither the
      // detail nor its tooltip claims one.
      const detail = root.querySelector('[data-testid="task-source-detail"]');
      expect(detail?.textContent?.trim()).toBe("The session's worktree was removed.");
      expect(detail?.getAttribute('title')).toBe("The session's worktree was removed.");
      expect(root.textContent).not.toContain('after merge');
    });

    it('names a detached worktree by its folder', () => {
      const { root } = mount(
        resolved({
          resolvedFrom: 'worktree',
          root: WORKTREE + '/',
          branch: null,
          searchedWorktrees: 1,
        }),
      );
      expect(source(root)?.textContent).toContain('feature');
    });

    it('says the worktree was removed and the main checkout was read', () => {
      const { root } = mount(
        resolved({
          resolvedFrom: 'main-worktree-removed',
          root: 'C:/repo',
          branch: null,
          searchedWorktrees: 1,
        }),
      );
      expect(source(root)?.textContent?.trim()).toBe(
        'Worktree removed · read from the main checkout',
      );
      expect(source(root)?.getAttribute('title')).toBe(
        "The session's worktree was removed.",
      );
      expect(source(root)?.querySelector('lucide-angular')).toBeNull();
    });

    it('says worktrees were not checked when the worktree list failed', () => {
      const { root } = mount(
        resolved({
          resolvedFrom: 'main-worktrees-unchecked',
          root: 'C:/repo',
          branch: null,
          searchedWorktrees: 0,
        }),
      );
      expect(source(root)?.textContent?.trim()).toBe(
        'From the main checkout · worktrees not checked',
      );
      expect(source(root)?.getAttribute('title')).toBe(
        'git worktree list failed; only the main checkout was checked.',
      );
    });

    it('adds no line for a plain main checkout read', () => {
      expect(
        source(
          mount(
            resolved({
              resolvedFrom: 'main',
              root: 'C:/repo',
              branch: null,
              searchedWorktrees: 0,
            }),
          ).root,
        ),
      ).toBeNull();
    });

    it('adds no line for an unresolved link', () => {
      expect(source(mount(resolved(null)).root)).toBeNull();
    });

    it('says the folder exists nowhere only when the host reports it missing, honoring searchedWorktrees count', () => {
      // N > 0 eligible worktrees
      const withWorktrees = mount(
        absent(null, true, { searchedWorktrees: 3 }),
      ).root;
      expect(absence(withWorktrees)).toContain('Task folder not found');
      expect(absence(withWorktrees)).toContain('Open checkout (.ptah/specs)');
      expect(absence(withWorktrees)).toContain('3 eligible worktrees');
      expect(source(withWorktrees)).toBeNull();

      // 0 eligible worktrees registered
      const zeroWorktrees = mount(
        absent(null, true, { searchedWorktrees: 0 }),
      ).root;
      expect(absence(zeroWorktrees)).toContain(
        'Task folder not found in this checkout',
      );
      expect(absence(zeroWorktrees)).toContain(
        '0 eligible worktrees registered',
      );

      // Omitted count (older host / no resolver): never overclaims worktrees
      const omitted = mount(absent(null, true)).root;
      expect(absence(omitted)).toContain('Task folder not found');
      expect(absence(omitted)).not.toContain('any worktree');
      expect(omitted.querySelector('[data-testid="task-absence-context"]')).toBeNull();
    });

    // PR #1697 review: an unresolved link may come from a failed index read
    // (worktrees WERE searched) or a failed worktree listing (they were not),
    // so the copy claims neither, nor that this checkout was searched.
    it('does not claim an unresolved folder was or was not searched anywhere', () => {
      const { root } = mount(absent(null, false));
      expect(absence(root)).toContain('Task folder could not be located');
      expect(absence(root)).toContain(
        'The search did not complete, so the folder may still exist.',
      );
      expect(absence(root)).toContain('Search incomplete');
      expect(absence(root)).not.toContain('any worktree');
      expect(absence(root)).not.toContain('not checked');
      expect(absence(root)).not.toContain('not found in this checkout');
    });

    it('says a resolved folder could not be read when its digest is empty', () => {
      const { root } = mount(
        absent(
          {
            resolvedFrom: 'worktree',
            root: WORKTREE,
            branch: 'feat/x',
            searchedWorktrees: 1,
          },
          false,
        ),
      );
      expect(absence(root)).toContain('Task folder could not be read');
      expect(absence(root)).toContain(
        'It was found in worktree feat/x, and may have been moved or deleted since.',
      );
      expect(absence(root)).toContain('Last known location');
      expect(absence(root)).toContain(WORKTREE);
    });

    it('renders the duplicate worktree pill with non-hover detail reveal when otherWorktreeCount > 0', () => {
      const { root, click } = mount(
        resolved({
          resolvedFrom: 'worktree',
          root: WORKTREE,
          branch: 'feat/x',
          searchedWorktrees: 3,
          otherWorktreeCount: 2,
          otherWorktrees: ['feat/y', 'detached-dir'],
        }),
      );
      const pill = root.querySelector<HTMLButtonElement>(
        '[data-testid="task-other-worktrees"]',
      );
      const detail = root.querySelector<HTMLElement>(
        '[data-testid="task-other-worktrees-detail"]',
      );
      expect(pill?.textContent?.trim()).toBe('also in 2 worktrees');
      expect(pill?.getAttribute('aria-expanded')).toBe('false');
      expect(detail?.classList).toContain('sr-only');
      expect(detail?.textContent?.trim()).toBe('Also in: feat/y, detached-dir');

      click(pill);
      expect(pill?.getAttribute('aria-expanded')).toBe('true');
      expect(detail?.classList).not.toContain('sr-only');
    });
  });

  it('labels the section, shows one Open board header button, and renders untinted status + folder ID in the card', () => {
    const { root, click } = mount();
    const section = root.querySelector('ptah-surface-section');
    const id = root.querySelector('[data-testid="task-id"]');
    const status = root.querySelector('[data-testid="task-status"]');
    expect(section?.getAttribute('aria-labelledby')).toBe(
      root.querySelector('h3')?.id,
    );
    expect(root.querySelector('h3')?.textContent?.trim()).toBe('Task');
    expect(status?.textContent).toContain('In Progress');
    expect(status?.classList).toContain('bg-transparent');
    expect(status?.classList).toContain('text-state-run');
    expect(id?.textContent?.trim()).toBe(`${TASK.id}/`);
    expect(id?.classList.contains('font-mono')).toBe(true);

    // Exactly ONE Open board button in the section header; clicking navigates to tasks.
    const boardButtons = Array.from(root.querySelectorAll('button')).filter(
      (b) =>
        (b.getAttribute('aria-label') ?? b.textContent ?? '').includes(
          'Open board',
        ),
    );
    expect(boardButtons).toHaveLength(1);
    click(boardButtons[0]);
    expect(setCurrentView).toHaveBeenCalledWith('tasks');
  });

  it.each<[TaskStatus, string, string]>([
    ['in_progress', 'In Progress', 'text-state-run'],
    ['in_review', 'In Review', 'text-state-need'],
    ['blocked', 'Blocked', 'text-state-err'],
    ['done', 'Done', 'text-state-done'],
    ['backlog', 'Backlog', 'text-base-content-muted'],
    ['cancelled', 'Cancelled', 'text-base-content-muted'],
  ])(
    'renders an untinted outline status pill for %s (%s) with audited ink token %s',
    (statusValue, label, inkClass) => {
      const { root } = mount(
        readyState({
          task: { ...TASK, status: statusValue },
        }),
      );
      const pill = root.querySelector('[data-testid="task-status"]');
      expect(pill?.textContent?.trim()).toBe(label);
      expect(pill?.classList).toContain('bg-transparent');
      expect(pill?.classList).toContain(inkClass);
      expect(pill?.querySelector('lucide-angular')).not.toBeNull();
    },
  );

  it('reuses TaskCardBadgesComponent and renders labels, parent crumb and relations on the card', () => {
    const { root } = mount(
      readyState({
        task: {
          ...TASK,
          parent: 'TASK_2026_2412',
          estimate: 'M',
          executor: 'ui-ux-designer',
          labels: ['chat-ui', 'a11y', 'kanban-parity', 'extra-label'],
          dependsOn: ['TASK_2026_1'],
          relatesTo: ['TASK_2026_2', 'TASK_2026_3'],
          mergedEvidence: {
            sha: '16de8d0eb2abcdef',
            defaultBranch: 'main',
            committedAt: NOW,
            subject: 'feat: merge',
          },
        },
      }),
    );
    expect(root.querySelector('[data-testid="task-parent"]')?.textContent).toContain(
      'TASK_2026_2412',
    );
    expect(root.querySelector('ptah-task-card-badges')).not.toBeNull();
    expect(root.querySelector('[data-testid="task-card-type"]')?.textContent).toContain(
      'FEATURE',
    );
    expect(root.querySelector('[data-testid="task-card-estimate"]')?.textContent).toContain(
      'M',
    );
    expect(root.querySelector('[data-testid="task-card-executor"]')?.textContent).toContain(
      'ui-ux-designer',
    );
    expect(root.querySelector('[data-testid="task-card-merged"]')?.textContent).toContain(
      'merged (git)',
    );
    const labels = root.querySelector('[data-testid="task-labels"]');
    expect(labels?.textContent).toContain('chat-ui');
    expect(labels?.textContent).toContain('a11y');
    expect(labels?.textContent).toContain('kanban-parity');
    expect(labels?.textContent).toContain('+1');
    const relations = root.querySelector('[data-testid="task-relations"]');
    expect(relations?.textContent).toContain('1 dep');
    expect(relations?.textContent).toContain('2 related');
  });

  it('pins the literal label chip class map to every shared palette slot', () => {
    // One label per distinct palette entry, found by hashing candidate names.
    const bySlot = new Map<string, string>();
    for (let i = 0; i < 2000 && bySlot.size < 8; i++) {
      const label = `label-${i}`;
      const classes = labelChipClass(label);
      if (!bySlot.has(classes)) bySlot.set(classes, label);
    }
    expect(bySlot.size).toBe(8);
    for (const [classes, label] of bySlot) {
      const { root } = mount(readyState({ task: { ...TASK, labels: [label] } }));
      const chip = root.querySelector('[data-testid="task-label-chip"]');
      for (const token of classes.split(' ')) {
        expect(chip?.classList.contains(token)).toBe(true);
      }
    }
  });

  it.each([
    ['in_progress', 'text-state-run'],
    ['in_review', 'text-state-need'],
    ['blocked', 'text-state-err'],
    ['done', 'text-state-done'],
    ['backlog', 'text-base-content-muted'],
  ] as const)('gives the %s status pill its untinted %s ink', (status, ink) => {
    const { root } = mount(readyState({ task: { ...TASK, status } }));
    const pill = root.querySelector('[data-testid="task-status"]');
    expect(pill?.classList.contains(ink)).toBe(true);
    expect(pill?.classList.contains('bg-transparent')).toBe(true);
  });

  it('uses the digest progress and its source', () => {
    const { root } = mount(
      readyState({
        progress: { done: 3, total: 7, source: LEGACY_BATCHES_FILE },
      }),
    );
    const meter = root.querySelector('[role="progressbar"]');
    expect(meter?.getAttribute('aria-valuenow')).toBe('3');
    expect(meter?.getAttribute('aria-valuemax')).toBe('7');
    expect(meter?.getAttribute('aria-label')).toBe(
      '3 of 7 tasks complete, from ' + LEGACY_BATCHES_FILE,
    );
    expect(root.textContent).toContain('3/7 tasks');
  });

  it('marks progress from a capped batches read as incomplete', () => {
    const { root } = mount(
      readyState({
        documents: DOCUMENTS.map((doc) =>
          doc.name === BATCHES_FILE
            ? { ...doc, readable: true, extraction: 'capped' }
            : doc,
        ),
        progress: { done: 1, total: 1, source: BATCHES_FILE },
      }),
    );
    expect(root.querySelector('[role="progressbar"]')).toBeNull();
    expect(root.querySelector('ptah-meter[role="img"]')?.getAttribute('aria-label')).toBe(
      'Task progress incomplete: at least 1 of at least 1 tasks complete, ' +
        BATCHES_FILE +
        ' was read in part',
    );
    expect(root.textContent).toContain('≥1/≥1 tasks');
    expect(root.textContent).not.toContain(' 1/1 ');
  });

  it('renders an empty named meter when progress is unavailable', () => {
    const { root } = mount();
    const meter = root.querySelector('ptah-meter[role="img"]');
    expect(meter?.getAttribute('aria-label')).toBe(
      'Task progress not available',
    );
    expect(meter?.querySelector('[aria-valuenow]')).toBeNull();
    expect(root.textContent).toContain('—');
    expect(root.textContent).toContain(' tasks');
  });

  it('shows compact, captioned and correctly toned digest stat values', () => {
    const { root } = mount(
      readyState({ decisions: { rows: 12, pendingUser: 2 }, openQuestions: 3 }),
    );
    expect(
      root.querySelector('[role="group"][aria-label="Task statistics"]'),
    ).not.toBeNull();
    const check = (key: string, name: string, value: string, tone?: string) => {
      const tile = root.querySelector('[data-testid="task-stat-' + key + '"]');
      const number = tile?.querySelector('.tabular-nums.text-sm');
      expect(tile?.parentElement?.getAttribute('aria-label')).toBe(
        name + ': ' + value,
      );
      expect(tile?.getAttribute('aria-hidden')).toBe('true');
      expect(number?.textContent?.trim()).toBe(value);
      if (tone) expect(number?.classList.contains(tone)).toBe(true);
      else
        expect(number?.className).not.toMatch(
          /text-state-|text-base-content-muted/,
        );
    };
    check('decisions', 'Decisions', '12');
    check('pending', 'Pending you', '2', 'text-state-need');
    check('questions', 'Open questions', '3', 'text-state-run');
    check('entries', 'Entries', '17');
    expect(
      root.querySelector('[data-testid="task-stat-pending"] [ptahStatIcon]'),
    ).not.toBeNull();
    expect(root.querySelector('ptah-relative-time time')?.textContent).toBe(
      '1m ago',
    );
  });

  it('keeps zero and unavailable values distinct', () => {
    const { root, fixture } = mount(
      readyState({ decisions: { rows: 0, pendingUser: 0 }, openQuestions: 0 }),
    );
    const value = (key: string) =>
      root.querySelector('[data-testid="task-stat-' + key + '"] .tabular-nums');
    expect(value('decisions')?.textContent?.trim()).toBe('0');
    expect(
      value('pending')?.classList.contains('text-base-content-muted'),
    ).toBe(true);
    expect(
      value('questions')?.classList.contains('text-base-content-muted'),
    ).toBe(true);
    expect(
      root.querySelector('[data-testid="task-stat-pending"] [ptahStatIcon]'),
    ).toBeNull();
    state.set(readyState({ lastModified: null }));
    fixture.detectChanges();
    for (const [key, label] of [
      ['decisions', 'Decisions'],
      ['pending', 'Pending you'],
      ['questions', 'Open questions'],
    ]) {
      expect(value(key)?.textContent?.trim()).toBe('—');
      expect(value(key)?.classList.contains('text-base-content-muted')).toBe(
        true,
      );
      expect(
        root.querySelector('[aria-label="' + label + ': not available"]'),
      ).not.toBeNull();
    }
    expect(root.querySelector('ptah-relative-time')).toBeNull();
  });

  it('keeps Documents and Folders collapsed by default and toggles them independently', () => {
    const { root, click, disclosure } = mount(
      readyState({
        directories: [
          {
            name: 'prototype',
            counted: true,
            files: 20,
            markdown: 2,
            images: 17,
            directories: 1,
            symlinks: 0,
            truncated: false,
          },
        ],
      }),
    );
    const docs = disclosure('documents');
    const folders = disclosure('folders');
    expect(docs?.getAttribute('aria-expanded')).toBe('false');
    expect(docs?.textContent).toContain(
      '6 documents, no reviews. Show documents',
    );
    expect(folders?.getAttribute('aria-expanded')).toBe('false');
    expect(folders?.textContent).toContain('1 folder, 20 files. Show folders');
    expect(root.querySelector('[aria-label="Task documents"]')).toBeNull();
    expect(
      root.querySelector('[aria-label="Task folders, file counts only"]'),
    ).toBeNull();

    click(docs);
    click(folders);
    const foldersPanel = root.querySelector(
      '[aria-label="Task folders, file counts only"]',
    );
    expect(foldersPanel?.parentElement?.id).toBe(
      folders?.getAttribute('aria-controls'),
    );
    expect(foldersPanel?.textContent).toContain('prototype/');
    expect(foldersPanel?.textContent).toContain('20 files');
    expect(foldersPanel?.querySelector('button')).toBeNull();
    expect(
      root.querySelector('[aria-label="Task documents"]')?.parentElement?.id,
    ).toBe(docs?.getAttribute('aria-controls'));
    click(docs);
    expect(root.querySelector('[aria-label="Task documents"]')).toBeNull();
    expect(folders?.getAttribute('aria-expanded')).toBe('true');
    expect(folders?.textContent).toContain('Hide folders');
  });

  it('shows partial data and preserves the exact top-level entry count above 200', () => {
    const { root, click, disclosure } = mount(
      readyState({
        entryCount: 232,
        truncated: true,
        truncatedReasons: ['entries', 'nested'],
        directories: [
          {
            name: 'prototype',
            counted: true,
            files: 20,
            markdown: 2,
            images: 17,
            directories: 1,
            symlinks: 0,
            truncated: true,
          },
        ],
      }),
    );
    expect(root.querySelector('[role="status"]')).toBeNull();
    expect(root.querySelector('[aria-label="Entries: 232"]')).not.toBeNull();
    expect(
      root.querySelector('[title*="entries, nested"]')?.textContent,
    ).toContain('· partial');
    click(disclosure('folders'));
    expect(disclosure('folders')?.textContent).toContain(
      '1 folder, at least 20 files',
    );
    expect(
      root.querySelector('[aria-label="Task folders, file counts only"]')
        ?.textContent,
    ).toContain('≥20 files');
  });

  it('marks folder totals as lower bounds when the entry cap omits folders', () => {
    const { disclosure } = mount(
      readyState({
        entryCount: 600,
        truncated: true,
        truncatedReasons: ['entries'],
        directories: [
          {
            name: 'prototype',
            counted: true,
            files: 20,
            markdown: 2,
            images: 17,
            directories: 1,
            symlinks: 0,
            truncated: false,
          },
        ],
      }),
    );
    const folders = disclosure('folders');
    expect(folders?.textContent).toContain(
      'at least 1 folder, at least 20 files',
    );
    expect(folders?.textContent).toContain('≥1');
    expect(folders?.textContent).toContain('≥20 files');
  });

  it.each([
    [
      'a skipped listing',
      {
        name: 'unvisited',
        counted: false,
        files: 0,
        markdown: 0,
        images: 0,
        directories: 0,
        symlinks: 0,
        truncated: true,
      },
    ],
    [
      'an older payload with no count',
      {
        name: 'unvisited',
        truncated: true,
      } as NonNullable<TaskDigest['directories']>[number],
    ],
  ])('shows not counted for %s', (_label, unvisited) => {
    const { root, click, disclosure } = mount(
      readyState({
        truncated: true,
        truncatedReasons: ['nested'],
        directories: [unvisited],
      }),
    );
    click(disclosure('folders'));
    expect(disclosure('folders')?.textContent).toContain(
      'file count not available',
    );
    expect(
      root.querySelector('[aria-label="Task folders, file counts only"]')
        ?.textContent,
    ).toContain('not counted');
    expect(root.textContent).not.toContain('≥0');
  });

  it('preserves a real zero lower bound from a counted folder or older payload', () => {
    const oldFolder = {
      name: 'older-empty',
      files: 0,
      markdown: 0,
      images: 0,
      directories: 0,
      symlinks: 0,
      truncated: true,
    };
    const { root, click, disclosure } = mount(
      readyState({
        truncated: true,
        truncatedReasons: ['nested'],
        directories: [
          oldFolder as NonNullable<TaskDigest['directories']>[number],
          { ...oldFolder, name: 'empty', counted: true },
        ],
      }),
    );
    click(disclosure('folders'));
    const panel = root.querySelector(
      '[aria-label="Task folders, file counts only"]',
    );
    expect(panel?.textContent?.match(/≥0 files/g)).toHaveLength(2);
    expect(panel?.textContent).not.toContain('not counted');
  });

  it('shows shared skeletons while keeping documents usable during a digest refresh', () => {
    const { root, button, click, disclosure } = mount({
      status: 'loading',
      data: readyState().data,
    });
    expect(
      root.querySelector('ptah-surface-section')?.getAttribute('aria-busy'),
    ).toBe('true');
    expect(root.querySelectorAll('.task-stats ptah-skeleton')).toHaveLength(4);
    expect(root.querySelector('ptah-disclosure ptah-skeleton')).not.toBeNull();
    expect(button('button[aria-label="Folders loading"]')?.disabled).toBe(true);
    click(disclosure('documents'));
    expect(
      button('button[aria-label="Open ' + CARRIER_FILE + '"]'),
    ).not.toBeNull();
  });

  it('shows retry and opens fallback file chips when a digest fails without metadata', () => {
    const { root, button, click, disclosure } = mount({
      status: 'error',
      data: taskData(null, [CARRIER_FILE, BATCHES_FILE, 'review-1.md']),
      error: 'Untrusted provider text',
    });
    expect(root.querySelector('[role="status"]')?.textContent).toContain(
      'Task statistics unavailable',
    );
    expect(root.textContent).not.toContain('Untrusted provider text');
    expect(
      root.querySelector('[aria-label="Entries: not available"]'),
    ).not.toBeNull();
    expect(button('button[aria-label="Folders not available"]')?.disabled).toBe(
      true,
    );
    click(button('button[aria-label="Retry loading task statistics"]'));
    expect(reader.retry).toHaveBeenCalledTimes(1);
    expect(disclosure('documents')?.textContent).toContain(
      '3 documents, reviews not available',
    );
    click(disclosure('documents'));
    click(button('button[aria-label="Open ' + BATCHES_FILE + '"]'));
    expect(reader.previewDocument).toHaveBeenCalledWith(BATCHES_FILE);
    click(button('[aria-label="1 more task documents"]'));
    expect(button('[role="menuitem"]')?.getAttribute('aria-label')).toBe(
      'Open review-1.md',
    );
  });

  it('suppresses held verdicts after a refresh fails', () => {
    const data = readyState({
      documents: [taskDocument('review.md', 'reviews')],
      reviews: [review('review.md', 'APPROVED')],
    }).data;
    const { button, click, disclosure } = mount({
      status: 'error',
      data,
      error: 'Failed refresh',
    });
    click(disclosure('documents'));
    expect(
      button(
        'button[aria-label="Open review.md, review verdict not available"]',
      ),
    ).not.toBeNull();
    expect(button('button[aria-label*="Approved"]')).toBeNull();
  });

  it('renders review verdicts, findings, disabled unreadable chips, and no control for non-openable entries', () => {
    const { root, button, click, disclosure } = mount(
      readyState({
        documents: [
          ...DOCUMENTS,
          taskDocument('approved.md', 'reviews'),
          taskDocument('revise.md', 'reviews'),
          taskDocument('unknown.md', 'reviews'),
          taskDocument('unreadable.md', 'reviews', { readable: false }),
          taskDocument('directory.md', 'reviews', { openable: false }),
        ],
        reviews: [
          review('approved.md', 'APPROVED'),
          review('revise.md', 'REVISE'),
          { ...review('unknown.md', null), extraction: 'skipped' },
        ],
      }),
    );
    expect(disclosure('documents')?.textContent).toContain(
      '10 documents, 3 reviews, 1 revise. Show documents',
    );
    click(disclosure('documents'));
    const approved = button(
      'button[aria-label="Open approved.md, review verdict Approved, 2 serious, 1 moderate, 0 minor findings"]',
    );
    const revise = button(
      'button[aria-label="Open revise.md, review verdict Revise, 2 serious, 1 moderate, 0 minor findings"]',
    );
    expect(approved?.querySelector('.text-state-done')?.textContent).toContain(
      'Approved',
    );
    expect(revise?.querySelector('.text-state-need')?.textContent).toContain(
      'Revise',
    );
    expect(revise?.textContent).toContain('2·1·0');
    expect(
      button(
        'button[aria-label="Open unknown.md, review verdict not available"]',
      )?.textContent,
    ).toContain('—');
    expect(
      button('button[aria-label="unreadable.md, unreadable"]')?.disabled,
    ).toBe(true);
    expect(root.textContent).not.toContain('directory.md');
  });

  it('opens the more menu and restores focus on Escape, outside click and selection', () => {
    const { root, button, click, disclosure, fixture } = mount();
    click(disclosure('documents'));
    const trigger = button('button[aria-label="1 more task documents"]');
    expect(trigger?.getAttribute('aria-haspopup')).toBe('menu');
    click(trigger);
    const item = button('button[role="menuitem"]');
    expect(item?.getAttribute('aria-label')).toBe('Open test-report.md');
    expect(item?.closest('[role="menu"]')?.id).toBe(
      trigger?.getAttribute('aria-controls'),
    );
    item?.focus();
    item?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    fixture.detectChanges();
    expect(trigger?.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
    click(trigger);
    button('button[role="menuitem"]')?.focus();
    root.querySelector('h3')?.click();
    fixture.detectChanges();
    expect(document.activeElement).toBe(trigger);
    click(trigger);
    click(button('button[role="menuitem"]'));
    expect(document.activeElement).toBe(trigger);
    expect(reader.previewDocument).toHaveBeenCalledWith('test-report.md');
  });

  it('keeps menu items out of the Tab sequence and closes when focus leaves', () => {
    const { root, button, click, disclosure, fixture } = mount();
    click(disclosure('documents'));
    const trigger = button('button[aria-label="1 more task documents"]');
    click(trigger);
    const item = button('button[role="menuitem"]');
    expect(item?.getAttribute('tabindex')).toBe('-1');
    item?.focus();
    const outside = button('button[aria-label="Open ' + CARRIER_FILE + '"]');
    item?.dispatchEvent(
      new FocusEvent('focusout', { bubbles: true, relatedTarget: outside }),
    );
    fixture.detectChanges();
    expect(trigger?.getAttribute('aria-expanded')).toBe('false');
    expect(root.querySelector('[role="menuitem"]')).toBeNull();
    expect(document.activeElement).not.toBe(trigger);
  });

  it('preserves preview toggle, Escape, and forwarding the Open action and error', () => {
    const { root, button, click, disclosure, fixture } = mount();
    click(disclosure('documents'));
    const doc = button('button[aria-label="Open ' + CARRIER_FILE + '"]');
    click(doc);
    const card = root.querySelector(
      '[aria-label="Preview of ' + CARRIER_FILE + '"]',
    );
    const open = card?.querySelector<HTMLButtonElement>('button') ?? null;
    expect(card?.id).toBe(doc?.getAttribute('aria-controls'));
    expect(doc?.getAttribute('aria-pressed')).toBe('true');
    expect(card?.textContent).toContain('Preview text');
    click(open);
    expect(reader.openDocument).toHaveBeenCalledWith(CARRIER_FILE, open);

    openError.set({ file: CARRIER_FILE, reason: 'missing' });
    fixture.detectChanges();
    const alert = card?.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Could not open ' + CARRIER_FILE);
    expect(open?.getAttribute('aria-describedby')).toBe(alert?.id);
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    fixture.detectChanges();
    expect(doc?.getAttribute('aria-pressed')).toBe('false');
    click(doc);
    click(doc);
    expect(doc?.getAttribute('aria-pressed')).toBe('false');
  });

  it('shows preview loading and error with retry and offers Open only on success', () => {
    const { root, click, disclosure, fixture } = mount();
    click(disclosure('documents'));
    preview.set({ file: CARRIER_FILE, status: 'loading', content: '' });
    fixture.detectChanges();
    expect(
      root.querySelector(
        '[aria-label="Loading document preview"] ptah-skeleton',
      ),
    ).not.toBeNull();
    preview.set({
      file: CARRIER_FILE,
      status: 'error',
      content: '',
      reason: 'binary',
    });
    fixture.detectChanges();
    const panel = root.querySelector(
      '[aria-label="Preview of ' + CARRIER_FILE + '"]',
    );
    const actions = Array.from(panel?.querySelectorAll('button') ?? []);
    expect(panel?.textContent).toContain('binary');
    expect(
      actions.some((button) => button.textContent?.trim() === 'Open'),
    ).toBe(false);
    click(
      actions.find((button) => button.textContent?.trim() === 'Retry') ?? null,
    );
    expect(reader.previewDocument).toHaveBeenCalledWith(CARRIER_FILE);
  });

  it('keeps the related task toggle on the card with a present-but-hidden controlled list', () => {
    const data = readyState().data;
    if (!data) throw new Error('Expected a ready fixture');
    const { root, button, click } = mount({
      status: 'ready',
      data: {
        ...data,
        related: [
          { taskId: 'TASK_2026_99', title: 'Related task', status: null },
        ],
      },
    });
    const toggle = button('button[aria-label="Show 1 related task"]');
    const list = root.querySelector<HTMLElement>('[aria-label="Other linked tasks"]');
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    expect(list).not.toBeNull();
    expect(list?.hidden).toBe(true);
    expect(list?.classList).toContain('hidden');
    expect(list?.classList).not.toContain('flex');
    expect(list ? getComputedStyle(list).display : null).toBe('none');
    expect(list?.id).toBe(toggle?.getAttribute('aria-controls'));

    click(toggle);
    expect(list?.hidden).toBe(false);
    expect(list?.classList).toContain('flex');
    expect(list?.classList).not.toContain('hidden');
    expect(list?.textContent).toContain('Related task');
    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
  });

  describe('carrierless folder, R2-3 precedence and Re-check (TASK_2026_2435)', () => {
    it('renders the carrierless folder card (Bug B) with previewable/openable Documents drawer and one Open board button', () => {
      const { root, button, click, disclosure } = mount({
        status: 'unknown',
        data: {
          ...taskData(
            null,
            [IMPLEMENTATION_PLAN_FILE, 'context.md', 'notes.md'],
            'carrier-missing',
          ),
          lead: {
            taskId: TASK.id,
            missing: false,
            resolution: {
              resolvedFrom: 'worktree',
              root: 'C:/repo/.claude-worktrees/wt-1',
              branch: 'feat/wt-1',
              searchedWorktrees: 1,
            },
          },
        },
      });
      const card = root.querySelector('[data-testid="task-carrier-missing"]');
      expect(card).not.toBeNull();
      expect(card?.textContent).toContain('No task.md');
      expect(card?.textContent).toContain('Task folder found · task.md missing');
      expect(card?.textContent).toContain('feat/wt-1');
      expect(root.querySelectorAll('[data-testid="task-open-board"]')).toHaveLength(1);

      click(disclosure('documents'));
      click(button('button[aria-label="Open ' + IMPLEMENTATION_PLAN_FILE + '"]'));
      expect(reader.previewDocument).toHaveBeenCalledWith(IMPLEMENTATION_PLAN_FILE);

      click(button('[aria-label="2 more task documents"]'));
      click(button('button[role="menuitem"][aria-label="Open context.md"]'));
      expect(reader.previewDocument).toHaveBeenCalledWith('context.md');
    });

    it('renders folder-present-digest-null with Documents drawer', () => {
      const { root, disclosure } = mount({
        status: 'unknown',
        data: {
          ...taskData(null, ['task.md', 'context.md'], 'folder-present-digest-null'),
          lead: {
            taskId: TASK.id,
            missing: false,
            resolution: {
              resolvedFrom: 'main',
              root: 'C:/repo',
              branch: 'main',
              searchedWorktrees: 1,
            },
          },
        },
      });
      const card = root.querySelector('[data-testid="task-absent"]');
      expect(card?.textContent).toContain('Task folder could not be read');
      expect(card?.textContent).toContain('the main checkout');
      expect(disclosure('documents')).not.toBeNull();
    });

    it.each<
      [string, boolean, number | undefined, TaskNullDigestOutcome, string]
    >([
      [
        'confirmed-miss lead + rejected listing',
        true,
        2,
        'listing-rejected',
        'blocked by workspace containment',
      ],
      [
        'confirmed-miss lead + transport failure',
        true,
        2,
        'listing-failed',
        'host could not check the folder',
      ],
      [
        'unresolved lead + rejected listing',
        false,
        undefined,
        'listing-rejected',
        'blocked by workspace containment',
      ],
      [
        'unresolved lead + transport failure',
        false,
        undefined,
        'listing-failed',
        'host could not check the folder',
      ],
    ])(
      'enforces R2-3 precedence for %s without missing or search-incomplete claims',
      (_name, missing, searchedWorktrees, outcome, expectedDetail) => {
        const { root } = mount({
          status: 'unknown',
          data: {
            ...taskData(null, [], outcome),
            lead: {
              taskId: TASK.id,
              missing,
              ...(searchedWorktrees !== undefined ? { searchedWorktrees } : {}),
              resolution: null,
            },
          },
        });
        const card = root.querySelector('[data-testid="task-absent"]');
        expect(card?.textContent).toContain('Task folder could not be read');
        expect(card?.textContent).toContain(expectedDetail);
        expect(card?.textContent).not.toContain('Task folder not found');
        expect(card?.textContent).not.toContain('Search incomplete');
        expect(card?.textContent).not.toContain('Searched');
        expect(card?.textContent).not.toContain('task.md missing');
      },
    );

    it('lets a validated ready carrierless listing beat a stale missing lead (R2-3 rule 1)', () => {
      const { root } = mount({
        status: 'unknown',
        data: {
          ...taskData(null, ['context.md'], 'carrier-missing'),
          lead: { taskId: TASK.id, missing: true, searchedWorktrees: 2, resolution: null },
        },
      });
      expect(root.querySelector('[data-testid="task-carrier-missing"]')).not.toBeNull();
      expect(root.textContent).toContain('Task folder found · task.md missing');
    });

    it('announces Re-check lifecycle, uses aria-disabled while in flight, and moves focus to heading on load', async () => {
      let resolveRecheck: (outcome: TaskRecheckOutcome) => void = () => undefined;
      reader.recheck.mockImplementationOnce(
        () =>
          new Promise<TaskRecheckOutcome>((resolve) => {
            rechecking.set(true);
            resolveRecheck = resolve;
          }),
      );
      const { root, fixture, button } = mount({
        status: 'unknown',
        data: {
          ...taskData(null, [], 'listing-missing'),
          lead: { taskId: TASK.id, missing: true, searchedWorktrees: 1, resolution: null },
        },
      });
      const recheckBtn = button('[data-testid="task-recheck"]');
      recheckBtn?.focus();
      recheckBtn?.click();
      fixture.detectChanges();

      expect(
        root.querySelector('ptah-surface-section')?.getAttribute('aria-busy'),
      ).toBe('true');
      expect(recheckBtn?.disabled).toBe(false);
      expect(recheckBtn?.getAttribute('aria-disabled')).toBe('true');
      expect(
        root.querySelector('[data-testid="task-recheck-status"]')?.textContent?.trim(),
      ).toBe('Re-checking task folder…');

      rechecking.set(false);
      state.set(readyState());
      resolveRecheck('loaded');
      await Promise.resolve();
      fixture.detectChanges();

      const statusEl = root.querySelector('[data-testid="task-recheck-status"]');
      expect(statusEl?.getAttribute('role')).toBe('status');
      expect(statusEl?.textContent?.trim()).toBe('Task folder loaded');
      expect(document.activeElement).toBe(root.querySelector('h3'));
    });

    it('renders inline retry feedback and announces failure when Re-check fails', async () => {
      reader.recheck.mockImplementationOnce(async () => {
        recheckError.set('Could not re-check task folder. Try again.');
        return 'failed';
      });
      const { root, fixture, button } = mount({
        status: 'unknown',
        data: {
          ...taskData(null, [], 'listing-missing'),
          lead: { taskId: TASK.id, missing: false, resolution: null },
        },
      });
      button('[data-testid="task-recheck"]')?.click();
      await Promise.resolve();
      fixture.detectChanges();

      expect(
        root.querySelector('[data-testid="task-recheck-error"]')?.textContent?.trim(),
      ).toBe('Could not re-check task folder. Try again.');
      expect(
        root.querySelector('[data-testid="task-recheck-status"]')?.textContent?.trim(),
      ).toBe('Could not re-check task folder. Try again.');
    });

    it('announces folder-present, search-incomplete, last-known-location, and confirmed-miss Re-check outcomes using the same classification as the card (F5)', async () => {
      const cases: Array<{
        readonly label: string;
        readonly nextState: SectionState<TaskSectionData>;
        readonly outcome: TaskRecheckOutcome;
        readonly expectContain: string;
        readonly forbidNotFound: boolean;
      }> = [
        {
          label: 'folder-present-digest-null',
          nextState: {
            status: 'unknown',
            data: {
              ...taskData(null, ['task.md', 'context.md'], 'folder-present-digest-null'),
              lead: {
                taskId: TASK.id,
                missing: false,
                resolution: {
                  resolvedFrom: 'main',
                  root: 'C:/repo',
                  branch: 'main',
                  searchedWorktrees: 1,
                },
              },
            },
          },
          outcome: 'folder-present-digest-null',
          expectContain: 'Task folder could not be read',
          forbidNotFound: true,
        },
        {
          label: 'search-incomplete',
          nextState: {
            status: 'unknown',
            data: {
              ...taskData(null, [], 'listing-missing'),
              lead: { taskId: TASK.id, missing: false, resolution: null },
            },
          },
          outcome: 'search-incomplete',
          expectContain: 'Task folder could not be located',
          forbidNotFound: true,
        },
        {
          label: 'last-known-location (stale-positive)',
          nextState: {
            status: 'unknown',
            data: {
              ...taskData(null, [], 'listing-missing'),
              lead: {
                taskId: TASK.id,
                missing: false,
                resolution: {
                  resolvedFrom: 'worktree',
                  root: 'C:/repo/.claude-worktrees/feat',
                  branch: 'feat/wt',
                  searchedWorktrees: 1,
                },
              },
            },
          },
          outcome: 'stale-positive',
          expectContain: 'found in worktree feat/wt',
          forbidNotFound: true,
        },
        {
          label: 'confirmed-missing',
          nextState: {
            status: 'unknown',
            data: {
              ...taskData(null, [], 'listing-missing'),
              lead: { taskId: TASK.id, missing: true, searchedWorktrees: 2, resolution: null },
            },
          },
          outcome: 'confirmed-missing',
          expectContain: 'Task folder still not found',
          forbidNotFound: false,
        },
      ];

      const { root, fixture, button } = mount(cases[0].nextState);
      for (const item of cases) {
        state.set(item.nextState);
        fixture.detectChanges();
        reader.recheck.mockImplementationOnce(async () => {
          state.set(item.nextState);
          return item.outcome;
        });
        button('[data-testid="task-recheck"]')?.click();
        await Promise.resolve();
        fixture.detectChanges();

        const live =
          root.querySelector('[data-testid="task-recheck-status"]')?.textContent?.trim() ?? '';
        expect(live).toContain(item.expectContain);
        if (item.forbidNotFound) {
          expect(live).not.toContain('still not found');
        }
      }
    });

    it.each<
      [string, boolean, number | undefined, TaskNullDigestOutcome, string]
    >([
      [
        'confirmed-miss lead + rejected listing',
        true,
        2,
        'listing-rejected',
        'blocked by workspace containment',
      ],
      [
        'confirmed-miss lead + transport failure',
        true,
        2,
        'listing-failed',
        'host could not check the folder',
      ],
      [
        'unresolved lead + rejected listing',
        false,
        undefined,
        'listing-rejected',
        'blocked by workspace containment',
      ],
      [
        'unresolved lead + transport failure',
        false,
        undefined,
        'listing-failed',
        'host could not check the folder',
      ],
    ])(
      'announces the specific listing-failure copy on Re-check for %s without claiming a confirmed miss (F5)',
      async (_name, missing, searchedWorktrees, nullOutcome, expectedDetail) => {
        const failedState: SectionState<TaskSectionData> = {
          status: 'unknown',
          data: {
            ...taskData(null, [], nullOutcome),
            lead: {
              taskId: TASK.id,
              missing,
              ...(searchedWorktrees !== undefined ? { searchedWorktrees } : {}),
              resolution: null,
            },
          },
        };
        reader.recheck.mockImplementationOnce(async () => {
          state.set(failedState);
          return 'listing-error';
        });
        const { root, fixture, button } = mount(failedState);
        button('[data-testid="task-recheck"]')?.click();
        await Promise.resolve();
        fixture.detectChanges();

        const live =
          root.querySelector('[data-testid="task-recheck-status"]')?.textContent?.trim() ?? '';
        expect(live).toContain('Task folder could not be read');
        expect(live).toContain(expectedDetail);
        expect(live).not.toContain('still not found');
      },
    );

    it('says nothing when the target moved after the Re-check outcome was classified (r3 F5)', async () => {
      reader.recheck.mockImplementationOnce(() => {
        // The outcome was classified for the old root; the target then moved.
        recheckTargetCurrent = false;
        return Promise.resolve('loaded');
      });
      const absentState: SectionState<TaskSectionData> = {
        status: 'unknown',
        data: {
          ...taskData(null, [], 'listing-missing'),
          lead: { taskId: TASK.id, missing: true, searchedWorktrees: 1, resolution: null },
        },
      };
      const { root, fixture, button } = mount(absentState);
      button('[data-testid="task-recheck"]')?.click();
      await Promise.resolve();
      await Promise.resolve();
      fixture.detectChanges();
      const status = root
        .querySelector('[data-testid="task-recheck-status"]')
        ?.textContent?.trim();
      expect(status ?? '').toBe('');
      expect(status).not.toBe('Task folder loaded');
    });

    it('guards live announcement and deferred heading focus against a superseded Re-check handler (F5)', async () => {
      let resolveFirst: (outcome: TaskRecheckOutcome) => void = () => undefined;
      let resolveSecond: (outcome: TaskRecheckOutcome) => void = () => undefined;
      reader.recheck
        .mockImplementationOnce(
          () =>
            new Promise<TaskRecheckOutcome>((resolve) => {
              rechecking.set(true);
              resolveFirst = resolve;
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise<TaskRecheckOutcome>((resolve) => {
              rechecking.set(true);
              resolveSecond = resolve;
            }),
        );

      const absentState: SectionState<TaskSectionData> = {
        status: 'unknown',
        data: {
          ...taskData(null, [], 'listing-missing'),
          lead: { taskId: TASK.id, missing: true, searchedWorktrees: 1, resolution: null },
        },
      };
      const { root, fixture, button } = mount(absentState);
      button('[data-testid="task-recheck"]')?.click();
      fixture.detectChanges();

      // Switch to tab-2 and start a newer Re-check before the first resolves.
      rechecking.set(false);
      fixture.componentRef.setInput('tabId', 'tab-2');
      fixture.detectChanges();
      // Expansion is keyed per tab, so the new tab opens closed (V5). Open it
      // again to reach the card's Re-check control.
      root.querySelector<HTMLButtonElement>('[data-testid="task-disclose"]')?.click();
      fixture.detectChanges();

      const secondBtn = button('[data-testid="task-recheck"]');
      secondBtn?.focus();
      secondBtn?.click();
      fixture.detectChanges();
      expect(
        root.querySelector('[data-testid="task-recheck-status"]')?.textContent?.trim(),
      ).toBe('Re-checking task folder…');

      // First (superseded) Re-check settles now — must NOT clear tab-2's live message or steal focus.
      resolveFirst('superseded');
      await Promise.resolve();
      fixture.detectChanges();
      expect(
        root.querySelector('[data-testid="task-recheck-status"]')?.textContent?.trim(),
      ).toBe('Re-checking task folder…');
      expect(document.activeElement).toBe(secondBtn);

      // Second Re-check finishes cleanly.
      rechecking.set(false);
      resolveSecond('confirmed-missing');
      await Promise.resolve();
      fixture.detectChanges();
      expect(
        root.querySelector('[data-testid="task-recheck-status"]')?.textContent?.trim(),
      ).toBe('Task folder still not found');
    });

    it('preserves mounted Re-check button focus across absence -> pending forced digest -> absence and carrierless, and keeps carrierless controls mounted (F6)', async () => {
      let resolveAttempt: (outcome: TaskRecheckOutcome) => void = () => undefined;
      reader.recheck.mockImplementation(
        () =>
          new Promise<TaskRecheckOutcome>((resolve) => {
            rechecking.set(true);
            resolveAttempt = resolve;
          }),
      );

      const confirmedMissingState: SectionState<TaskSectionData> = {
        status: 'unknown',
        data: {
          ...taskData(null, [], 'listing-missing'),
          lead: { taskId: TASK.id, missing: true, searchedWorktrees: 1, resolution: null },
        },
      };
      const carrierlessState: SectionState<TaskSectionData> = {
        status: 'unknown',
        data: {
          ...taskData(null, [IMPLEMENTATION_PLAN_FILE, 'context.md'], 'carrier-missing'),
          lead: { taskId: TASK.id, missing: false, resolution: null },
        },
      };

      // 1. absence -> pending forced digest (stays mounted) -> absence
      const { root, fixture, button, disclosure, click } = mount(confirmedMissingState);
      const initialBtn = button('[data-testid="task-recheck"]');
      initialBtn?.focus();
      initialBtn?.click();
      fixture.detectChanges();

      expect(button('[data-testid="task-recheck"]')).toBe(initialBtn);
      expect(document.activeElement).toBe(initialBtn);

      rechecking.set(false);
      resolveAttempt('confirmed-missing');
      await Promise.resolve();
      fixture.detectChanges();

      expect(button('[data-testid="task-recheck"]')).toBe(initialBtn);
      expect(document.activeElement).toBe(initialBtn);

      // 2. absence -> pending forced digest -> carrierless (same button stays mounted & focused)
      initialBtn?.click();
      fixture.detectChanges();
      rechecking.set(false);
      state.set(carrierlessState);
      resolveAttempt('carrier-missing');
      await Promise.resolve();
      fixture.detectChanges();

      expect(root.querySelector('[data-testid="task-carrier-missing"]')).not.toBeNull();
      expect(button('[data-testid="task-recheck"]')).toBe(initialBtn);
      expect(document.activeElement).toBe(initialBtn);

      // 3. carrierless with Documents disclosure open -> pending forced digest -> carrierless keeps disclosure open
      click(disclosure('documents'));
      expect(disclosure('documents')?.getAttribute('aria-expanded')).toBe('true');
      const chipBefore = button('button[aria-label="Open ' + IMPLEMENTATION_PLAN_FILE + '"]');
      expect(chipBefore).not.toBeNull();

      initialBtn?.focus();
      initialBtn?.click();
      fixture.detectChanges();
      expect(button('button[aria-label="Open ' + IMPLEMENTATION_PLAN_FILE + '"]')).toBe(chipBefore);

      rechecking.set(false);
      resolveAttempt('carrier-missing');
      await Promise.resolve();
      fixture.detectChanges();

      expect(disclosure('documents')?.getAttribute('aria-expanded')).toBe('true');
      expect(button('button[aria-label="Open ' + IMPLEMENTATION_PLAN_FILE + '"]')).toBe(chipBefore);
      expect(document.activeElement).toBe(initialBtn);

      // 4. Cross-root loading transition that unmounts and remounts absence restores focus to Re-check
      initialBtn?.focus();
      initialBtn?.click();
      fixture.detectChanges();
      state.set({ status: 'loading', data: taskData(null) });
      fixture.detectChanges();
      expect(button('[data-testid="task-recheck"]')).toBeNull();

      rechecking.set(false);
      state.set(confirmedMissingState);
      resolveAttempt('confirmed-missing');
      await Promise.resolve();
      fixture.detectChanges();

      const restoredBtn = button('[data-testid="task-recheck"]');
      expect(restoredBtn).not.toBeNull();
      expect(document.activeElement).toBe(restoredBtn);
    });

    it('drops a queued loaded-handler heading focus callback when the reader context revision advances on the same tab (Note 2)', async () => {
      let resolveAttempt: (outcome: TaskRecheckOutcome) => void = () => undefined;
      reader.recheck.mockImplementationOnce(
        () =>
          new Promise<TaskRecheckOutcome>((resolve) => {
            rechecking.set(true);
            resolveAttempt = resolve;
          }),
      );

      const absentState: SectionState<TaskSectionData> = {
        status: 'unknown',
        data: {
          ...taskData(null, [], 'listing-missing'),
          lead: { taskId: TASK.id, missing: true, searchedWorktrees: 1, resolution: null },
        },
      };
      const { root, fixture, button } = mount(absentState);
      const outside = document.createElement('button');
      document.body.appendChild(outside);
      try {
        const recheckBtn = button('[data-testid="task-recheck"]');
        recheckBtn?.focus();
        recheckBtn?.click();
        fixture.detectChanges();

        // Loaded handler settles and queues afterNextRender heading focus.
        rechecking.set(false);
        state.set(readyState());
        resolveAttempt('loaded');
        await Promise.resolve();

        // Before the queued focus callback runs, the same tab switches to another session
        // whose section is also ready by callback time.
        outside.focus();
        contextRevision.set(2);
        fixture.detectChanges();

        const heading = root.querySelector('h3');
        expect(heading).not.toBeNull();
        expect(document.activeElement).toBe(outside);
        expect(document.activeElement).not.toBe(heading);
        expect(
          root.querySelector('[data-testid="task-recheck-status"]')?.textContent?.trim(),
        ).toBe('');
      } finally {
        outside.remove();
      }
    });

    it('keeps the last known worktree location visible when folder listing fails on a resolved lead (PR #1747 thread 2)', () => {
      const worktreeRoot = 'C:/repo/.claude-worktrees/feat-x';
      const { root } = mount({
        status: 'unknown',
        data: {
          ...taskData(null, [], 'listing-unreadable'),
          lead: {
            taskId: TASK.id,
            missing: false,
            resolution: {
              resolvedFrom: 'worktree',
              root: worktreeRoot,
              branch: 'feat/x',
              searchedWorktrees: 2,
            },
          },
        },
      });
      const card = root.querySelector('[data-testid="task-absent"]');
      expect(card?.textContent).toContain('Task folder could not be read');
      expect(card?.textContent).toContain('permission or filesystem error');
      expect(card?.textContent).toContain('Last known location');
      expect(card?.textContent).toContain(worktreeRoot);
      expect(card?.textContent).not.toContain('task.md missing');
      expect(root.querySelector('.documents-disclosure')).toBeNull();
    });

    it('does not steal focus to the section heading when the user tabs away from Re-check before load completes (PR #1747 thread 3)', async () => {
      let resolveAttempt: (outcome: TaskRecheckOutcome) => void = () => undefined;
      reader.recheck.mockImplementationOnce(
        () =>
          new Promise<TaskRecheckOutcome>((resolve) => {
            rechecking.set(true);
            resolveAttempt = resolve;
          }),
      );

      const absentState: SectionState<TaskSectionData> = {
        status: 'unknown',
        data: {
          ...taskData(null, [], 'listing-missing'),
          lead: { taskId: TASK.id, missing: true, searchedWorktrees: 1, resolution: null },
        },
      };
      const { root, fixture, button } = mount(absentState);
      const recheckBtn = button('[data-testid="task-recheck"]');
      const openBoardBtn = button('[data-testid="task-open-board"]');
      expect(recheckBtn).not.toBeNull();
      expect(openBoardBtn).not.toBeNull();

      // User activates Re-check via keyboard, then tabs to Open board while Re-check runs.
      recheckBtn?.focus();
      recheckBtn?.click();
      fixture.detectChanges();
      openBoardBtn?.focus();
      expect(document.activeElement).toBe(openBoardBtn);

      // Task loads and removes Re-check — focus must stay on Open board rather than jumping to h3.
      rechecking.set(false);
      state.set(readyState());
      resolveAttempt('loaded');
      await Promise.resolve();
      fixture.detectChanges();

      expect(
        root.querySelector('[data-testid="task-recheck-status"]')?.textContent?.trim(),
      ).toBe('Task folder loaded');
      expect(document.activeElement).toBe(openBoardBtn);
      expect(document.activeElement).not.toBe(root.querySelector('h3'));
    });
  });

  describe('visual review fixes (V1, V4, V5, V6, V7, revision-2 specificity)', () => {
    // jest-preset-angular strips inline component styles from the rendered DOM;
    // read the component source's styles block directly per repo convention.
    function componentStyleText(): string {
      const source = readFileSync(
        join(__dirname, 'inspector-task-section.component.ts'),
        'utf8',
      );
      const marker = '\n  styles: `';
      const start = source.indexOf(marker);
      return start >= 0 ? source.slice(start) : '';
    }

    it('hides the collapsed document overflow menu with display none while keeping aria-controls in the DOM (V1)', () => {
      const { root, button, click, disclosure } = mount(readyState());
      click(disclosure('documents'));
      const toggle = button('button[aria-label="1 more task documents"]');
      const menu = root.querySelector<HTMLElement>('ul[role="menu"]');
      expect(toggle?.getAttribute('aria-expanded')).toBe('false');
      expect(menu).not.toBeNull();
      expect(menu?.id).toBe(toggle?.getAttribute('aria-controls'));
      expect(menu?.hidden).toBe(true);
      expect(menu?.classList).toContain('hidden');
      expect(menu ? getComputedStyle(menu).display : null).toBe('none');

      click(toggle);
      expect(toggle?.getAttribute('aria-expanded')).toBe('true');
      expect(menu?.hidden).toBe(false);
      expect(menu?.classList).not.toContain('hidden');
    });

    it('keeps the task card opaque on hover for either preference (revision-2 specificity)', () => {
      expect(componentStyleText()).toMatch(
        /@media\s*\(prefers-reduced-transparency:\s*reduce\),\s*\(prefers-contrast:\s*more\)\s*\{\s*\.task-block-card,\s*\.task-block-card:hover\s*\{\s*background:\s*var\(--surface-2\)/,
      );
    });

    it('overrides the base shadows through 380px, including keyboard focus (revision-2 specificity)', () => {
      const css = componentStyleText();
      const container = css.search(/@container\s*\(max-width:\s*380px\)/);
      expect(container).toBeGreaterThan(0);
      const base = css.slice(0, container);
      expect(base).toMatch(/\.task-block-card\s*\{[^}]*box-shadow:\s*var\(--elev-block-shadow\)/);
      expect(base).toMatch(
        /\.task-block-card:has\(:focus-visible\)\s*\{[^}]*box-shadow:\s*var\(--elev-block-shadow-strong\)/,
      );
      expect(css).toMatch(
        /@container\s*\(max-width:\s*380px\)\s*\{\s*\.task-block-card\s*\{[^}]*box-shadow:\s*var\(--elev-block-shadow-sm\)/,
      );
      expect(css).toMatch(
        /@container\s*\(max-width:\s*380px\)\s*\{[^{}]*\{[^}]*\}[^{}]*\.task-block-card:has\(:focus-visible\)\s*\{[^}]*box-shadow:\s*var\(--elev-block-shadow-strong-sm\)/,
      );
    });

    it('uses a higher-specificity odd-cell reset in the 2x2 narrow stats container query (V4)', () => {
      mount(readyState());
      const css = componentStyleText();
      expect(css).toMatch(
        /@container\s*\(max-width:\s*380px\)[\s\S]*?\.task-stat(?:\[[^\]]+\])?\s*\+\s*\.task-stat(?:\[[^\]]+\])?:nth-child\(odd\)\s*\{[^}]*border-inline-start:\s*0/,
      );
    });

    it('resets disclosures, worktree details, related list, menu, and live announcement across session and tab switches (V5)', async () => {
      const base = readyState({
        directories: [
          { name: 'prototype', files: 2, markdown: 0, images: 1, directories: 0, symlinks: 0, truncated: false, counted: true },
        ],
      }).data;
      if (!base) throw new Error('Expected ready fixture');
      const fullState: SectionState<TaskSectionData> = {
        status: 'ready',
        data: {
          ...base,
          lead: {
            taskId: TASK.id,
            missing: false,
            resolution: {
              resolvedFrom: 'worktree',
              root: 'C:/repo/.claude-worktrees/feat-x',
              branch: 'feat/x',
              searchedWorktrees: 2,
              otherWorktreeCount: 1,
              otherWorktrees: ['feat/other'],
            },
          },
          related: [
            { taskId: 'TASK_2026_99', title: 'Related task', status: null },
          ],
        },
      };
      reader.recheck.mockResolvedValueOnce('loaded');
      const { root, fixture, button, click, disclosure } = mount(fullState);

      // Open every disclosure / detail / menu (menu last so outside clicks don't dismiss it)
      // and populate the live announcement.
      click(button('[data-testid="task-source"]'));
      click(button('[data-testid="task-other-worktrees"]'));
      click(button('button[aria-label="Show 1 related task"]'));
      click(disclosure('folders'));
      click(disclosure('documents'));
      click(button('button[aria-label="1 more task documents"]'));
      expect(button('[data-testid="task-source"]')?.getAttribute('aria-expanded')).toBe('true');
      expect(button('[data-testid="task-other-worktrees"]')?.getAttribute('aria-expanded')).toBe('true');
      expect(button('button[aria-label="Hide 1 related task"]')?.getAttribute('aria-expanded')).toBe('true');
      expect(disclosure('folders')?.getAttribute('aria-expanded')).toBe('true');
      expect(disclosure('documents')?.getAttribute('aria-expanded')).toBe('true');
      expect(button('button[aria-label="1 more task documents"]')?.getAttribute('aria-expanded')).toBe('true');

      // Populate live announcement via an explicit Re-check on the current session.
      await (fixture.componentInstance as unknown as { onRecheck: () => Promise<void> }).onRecheck();
      fixture.detectChanges();
      expect(
        root.querySelector('[data-testid="task-recheck-status"]')?.textContent?.trim(),
      ).toBe('Task folder loaded');

      // Same-tab session switch (reader.contextRevision advances while tabId stays 'tab-1').
      contextRevision.set(2);
      fixture.detectChanges();

      expect(button('[data-testid="task-source"]')?.getAttribute('aria-expanded')).toBe('false');
      expect(root.querySelector('[data-testid="task-source-detail"]')?.classList).toContain('sr-only');
      expect(button('[data-testid="task-other-worktrees"]')?.getAttribute('aria-expanded')).toBe('false');
      expect(root.querySelector('[data-testid="task-other-worktrees-detail"]')?.classList).toContain('sr-only');
      expect(button('button[aria-label="Show 1 related task"]')?.getAttribute('aria-expanded')).toBe('false');
      expect(root.querySelector('[aria-label="Other linked tasks"]')?.classList).toContain('hidden');
      expect(disclosure('documents')?.getAttribute('aria-expanded')).toBe('false');
      expect(disclosure('folders')?.getAttribute('aria-expanded')).toBe('false');
      expect(
        root.querySelector('[data-testid="task-recheck-status"]')?.textContent?.trim(),
      ).toBe('');

      // Re-open controls and switch tabId -> also resets cleanly.
      click(button('[data-testid="task-source"]'));
      click(disclosure('documents'));
      expect(disclosure('documents')?.getAttribute('aria-expanded')).toBe('true');

      fixture.componentRef.setInput('tabId', 'tab-2');
      fixture.detectChanges();

      // The section itself is keyed per tab too, so the new tab starts on the
      // compact row; re-open it to read the inner disclosures.
      expect(root.querySelector('[data-testid="task-compact-row"]')).not.toBeNull();
      root.querySelector<HTMLButtonElement>('[data-testid="task-disclose"]')?.click();
      fixture.detectChanges();

      expect(button('[data-testid="task-source"]')?.getAttribute('aria-expanded')).toBe('false');
      expect(disclosure('documents')?.getAttribute('aria-expanded')).toBe('false');
    });

    it('applies tabular-nums to +N related, +N more, and review summary counts (V6)', () => {
      const base = readyState({
        reviews: [review('code-logic-review.md', 'REVISE')],
      }).data;
      if (!base) throw new Error('Expected ready fixture');
      const { root, button, click, disclosure } = mount({
        status: 'ready',
        data: {
          ...base,
          related: [
            { taskId: 'TASK_2026_99', title: 'Related task', status: null },
          ],
        },
      });
      click(disclosure('documents'));

      const relatedBadge = button('button[aria-label="Show 1 related task"]')?.querySelector('span');
      const moreBadge = button('button[aria-label="1 more task documents"]')?.querySelector('span');
      const reviewSummaryEl = root.querySelector<HTMLElement>('.documents-disclosure .tile-sub');
      const reviseEl = reviewSummaryEl?.querySelector('span');

      expect(relatedBadge?.classList).toContain('tabular-nums');
      expect(moreBadge?.classList).toContain('tabular-nums');
      expect(reviewSummaryEl?.classList).toContain('tabular-nums');
      expect(reviseEl?.classList).toContain('tabular-nums');
      expect(componentStyleText()).toMatch(
        /\.tile-sub(?:\[[^\]]+\])?\s*\{[^}]*font-variant-numeric:\s*tabular-nums/,
      );
    });

    it('preserves padding and border on peer-focus-visible worktree detail reveals (V7)', () => {
      const base = readyState().data;
      if (!base) throw new Error('Expected ready fixture');
      const { root } = mount({
        status: 'ready',
        data: {
          ...base,
          lead: {
            taskId: TASK.id,
            missing: false,
            resolution: {
              resolvedFrom: 'worktree',
              root: 'C:/repo/.claude-worktrees/feat-x',
              branch: 'feat/x',
              searchedWorktrees: 2,
              otherWorktreeCount: 1,
              otherWorktrees: ['feat/other'],
            },
          },
        },
      });

      const sourceBtn = root.querySelector('[data-testid="task-source"]');
      const sourceDetail = root.querySelector('[data-testid="task-source-detail"]');
      const otherBtn = root.querySelector('[data-testid="task-other-worktrees"]');
      const otherDetail = root.querySelector('[data-testid="task-other-worktrees-detail"]');

      expect(sourceBtn?.classList).toContain('task-source');
      expect(sourceDetail?.classList).toContain('task-source-detail');
      expect(otherBtn?.classList).toContain('task-other-worktrees');
      expect(otherDetail?.classList).toContain('task-other-worktrees-detail');

      const css = componentStyleText();
      expect(css).toMatch(
        /\.task-source(?:\[[^\]]+\])?:focus-visible\s*~\s*\.task-source-detail(?:\[[^\]]+\])?[\s\S]*?padding:\s*0\.25rem\s+0\.375rem/,
      );
      expect(css).toMatch(
        /\.task-other-worktrees(?:\[[^\]]+\])?:focus-visible\s*~\s*\.task-other-worktrees-detail(?:\[[^\]]+\])?\s*\{[^}]*border:\s*1px\s+solid\s+var\(--surface-border\)/,
      );
    });
  });
});

describe('task document helpers', () => {
  it('groups fallback names case-insensitively by basename and prefers batches', () => {
    const carrier = 'docs/' + CARRIER_FILE.toUpperCase();
    const current = BATCHES_FILE.toUpperCase();
    const description = 'x/' + TASK_DESCRIPTION_FILE.toUpperCase();
    const plan = IMPLEMENTATION_PLAN_FILE.toUpperCase();
    expect(
      groupTaskDocuments([
        carrier,
        LEGACY_BATCHES_FILE,
        current,
        description,
        plan,
        'note.md',
      ]),
    ).toEqual({
      primary: [carrier, description, plan, current],
      other: [LEGACY_BATCHES_FILE, 'note.md'],
    });
  });

  it('partitions latest openable documents, ranks and caps review chips, and excludes unreadable overflow', () => {
    const planOld = taskDocument('plan-old.md', 'plan', { latest: false });
    const plan = taskDocument(IMPLEMENTATION_PLAN_FILE, 'plan');
    const newest = taskDocument('c-review.md', 'reviews', { mtime: 3 });
    const earlier = ['a', 'b', 'c', 'd'].map((name) =>
      taskDocument(name + '.md', 'reviews', { mtime: 1 }),
    );
    const entries = [
      ...earlier.slice().reverse(),
      newest,
      planOld,
      plan,
      taskDocument('non-openable.md', 'reviews', {
        mtime: 20,
        openable: false,
      }),
      taskDocument('old-unreadable.md', 'reviews', {
        latest: false,
        readable: false,
      }),
    ];
    expect(groupTaskDocuments(entries)).toEqual({
      primary: [plan, newest, ...earlier.slice(0, 3)],
      other: [earlier[3], planOld],
    });
  });

  it('strips front matter and limits excerpts to 12 lines and 1500 characters', () => {
    expect(
      documentExcerpt('---\ntitle: Example\n---\nFirst line\nSecond line'),
    ).toBe('First line\nSecond line');
    expect(documentExcerpt('---\ntitle: Example\n---\n')).toBe('No content');
    const lines = Array.from({ length: 13 }, (_, i) => 'line ' + (i + 1));
    expect(documentExcerpt(lines.join('\n'))).toBe(
      lines.slice(0, 12).join('\n') + '…',
    );
    expect(documentExcerpt('x'.repeat(1501))).toBe('x'.repeat(1500) + '…');
    expect(documentExcerpt('one\ntwo')).toBe('one\ntwo');
  });
});
