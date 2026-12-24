import { By } from '@angular/platform-browser';
import { CircleDollarSign } from 'lucide-angular';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ComposerRestoreService } from '@ptah-extension/chat';
import { TabManagerService } from '@ptah-extension/chat-state';
import { ClaudeRpcService } from '@ptah-extension/core';
import type {
  ProjectDecision,
  ProjectPart,
  ProjectState,
} from '@ptah-extension/shared';
import { ProjectOutboxService } from '../state/project-outbox.service';
import { ProjectStateStore } from '../state/project-state.store';
import { DecisionViewComponent } from './decision-view.component';

const STATE_ID = '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const ROOT = '/work/app';

function option(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    label: `Option ${id}`,
    description: `Describes ${id}.`,
    costNow: `Now ${id}`,
    costLater: `Later ${id}`,
    ...over,
  };
}

function decision(over: Partial<ProjectDecision> = {}): ProjectDecision {
  return {
    id: 'auth',
    title: 'How do people sign in to the community platform?',
    explain: 'A sign-in service checks who a person is.',
    expensive: false,
    affects: [],
    options: [
      option('a', {
        recommended: true,
        scoreNow: 2,
        scoreLater: 4,
        simple: { label: 'Ready made', meaning: 'Members use one account.' },
      }),
      option('b', { scoreNow: 4, scoreLater: 3 }),
    ],
    status: 'open',
    source: 'agent',
    ...over,
  } as ProjectDecision;
}

function buildPath(): ProjectDecision {
  return decision({
    id: 'build-path',
    kind: 'build-path',
    title: 'How do you want to build it?',
    expensive: true,
    affects: ['files'],
    options: [
      option('supabase', {
        label: 'Supabase',
        recommended: true,
        scoreNow: 2,
        scoreLater: 3,
        examples: [{ name: 'Supabase', type: 'Hosted database platform' }],
        profile: {
          cost: 'Pro from $25 a month.',
          limits: 'Upload cap 50 MB.',
          lockIn: 'Open source.',
          leave: 'Download a database dump.',
        },
      }),
      option('convex', {
        label: 'Convex',
        scoreNow: 2,
        scoreLater: 4,
        profile: {
          leave: 'Export a zip. Whether the zip holds files is not confirmed.',
        },
      }),
      option('custom', { label: 'Custom application' }),
    ],
  });
}

const FILES = {
  id: 'files',
  name: 'File storage',
  class: 'adopt',
  role: 'Keeps uploads.',
  talksTo: [],
  removable: false,
  included: true,
  color: 'c1',
  glyph: 'F',
  source: 'text',
  pathMap: {
    supabase: { how: 'covered', note: 'Storage comes ready.' },
    convex: { how: 'partly', note: 'File limits are not confirmed.' },
    custom: { how: 'custom', note: 'You build uploads.' },
  },
} as unknown as ProjectPart;

function makeState(
  decisions: ProjectDecision[],
  over: Partial<ProjectState> = {},
): ProjectState {
  return {
    schemaVersion: 1,
    stateId: STATE_ID,
    revision: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    stage: { index: 3, total: 6, label: 'Choosing how to build it' },
    status: 'waiting',
    facts: [],
    groups: [],
    parts: [FILES],
    decisions,
    questions: [],
    roadmap: [],
    gate: { briefConfirmed: true, created: false },
    ...over,
  };
}

describe('DecisionViewComponent', () => {
  const restore = jest.fn();
  let fixture: ComponentFixture<DecisionViewComponent>;
  let el: HTMLElement;
  let outbox: ProjectOutboxService;

  function setup(
    decisions: ProjectDecision[],
    id = decisions[0].id,
    tabId: string | null = 'tab-1',
  ): void {
    TestBed.configureTestingModule({
      providers: [
        { provide: ClaudeRpcService, useValue: { call: jest.fn() } },
        {
          provide: ComposerRestoreService,
          // Nothing waits in the queue: the chat box already took the text.
          useValue: { restore, pendingFor: () => null, consume: () => null },
        },
        {
          provide: TabManagerService,
          useValue: {
            tabs: signal<unknown[]>([]).asReadonly(),
            findTabByIdAcrossWorkspaces: jest.fn(),
          },
        },
      ],
    });
    outbox = TestBed.inject(ProjectOutboxService);
    TestBed.inject(ProjectStateStore).applyPull(ROOT, {
      kind: 'ok',
      state: makeState(decisions),
    });
    fixture = TestBed.createComponent(DecisionViewComponent);
    outbox.recordFor(ROOT);
    fixture.componentRef.setInput('rootKey', ROOT);
    fixture.componentRef.setInput('decisionId', id);
    fixture.componentRef.setInput('tabId', tabId);
    bind();
  }

  function bind(): void {
    fixture.componentRef.setInput('view', outbox.viewFor(ROOT)());
    fixture.detectChanges();
    el = fixture.nativeElement as HTMLElement;
  }

  const button = (
    text: string,
    root: ParentNode = el,
  ): HTMLButtonElement | undefined =>
    Array.from(root.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').includes(text),
    );
  const record = () => outbox.recordFor(ROOT)();

  beforeEach(() => {
    localStorage.clear();
    restore.mockReset();
  });

  afterEach(() => fixture.destroy());

  it('explains a refused stale choice and stages the updated answer on retry', () => {
    setup([decision()]);
    const draft = jest.spyOn(outbox, 'draftDecision');
    const staged = jest.fn();
    fixture.componentInstance.staged.subscribe(staged);
    const updated = decision({ title: 'Updated sign-in choice?' });
    TestBed.inject(ProjectStateStore).applyPull(ROOT, {
      kind: 'ok',
      state: makeState([updated], { revision: 2 }),
    });

    button('Choose this option')?.click();
    fixture.detectChanges();
    expect(
      el.querySelector('[data-testid="choice-changed"]')?.textContent,
    ).toContain(
      'The choice changed on the page. Check the new text and choose again.',
    );
    expect(record().entries).toEqual([]);
    expect(staged).not.toHaveBeenCalled();
    expect(restore).not.toHaveBeenCalled();
    expect(draft.mock.results[0].value).toBe(false);

    bind();
    expect(el.querySelector('h2')?.textContent).toContain(updated.title);
    expect(el.querySelector('[data-testid="choice-changed"]')).toBeNull();
    button('Choose this option')?.click();
    bind();
    expect(record().entries).toHaveLength(1);
    expect(record().entries[0]).toMatchObject({ value: 'a' });
    expect(record().entries[0].text).toContain(
      updated.title.replace(/\?$/, ''),
    );
    expect(draft).toHaveBeenCalledTimes(2);
    expect(draft).toHaveBeenLastCalledWith(ROOT, updated, 'a');
    expect(draft.mock.results[1].value).toBe(true);
    expect(staged).toHaveBeenCalledTimes(1);
    expect(restore).toHaveBeenCalledTimes(1);
    expect(el.querySelector('[data-testid="choice-changed"]')).toBeNull();
  });

  it('shows the heading, the options side by side and a Choose button named like the option title', () => {
    setup([decision()]);
    expect(el.querySelector('h2')?.textContent).toContain(
      'How do people sign in',
    );
    expect(el.querySelector('h2')?.className).toContain('text-balance');
    const group = el.querySelector('[role="group"]') as HTMLElement;
    expect(group.getAttribute('aria-label')).toBe('Options side by side');
    expect(group.querySelectorAll('article')).toHaveLength(2);
    expect(button('Choose this option')?.getAttribute('aria-label')).toBe(
      'Choose this option: Ready made',
    );
    expect(el.textContent).toContain('Members use one account.');
  });

  describe('Simple and Technical wording', () => {
    const tenancy = () =>
      decision({
        id: 'tenancy',
        title: 'How are communities kept apart?',
        explain: 'A tenant is one community. Shared tables need a tenant id.',
        simple: {
          what: 'Decide how one community stays apart.',
          meaning: 'A mistake can show one community to another.',
          why: 'Keeping everyone in one shared store is the usual choice.',
        },
        options: [
          option('shared', {
            label: 'Shared tables, a community id on every row',
            description: 'All communities share the same tables.',
            recommended: true,
            simple: {
              label: 'Everyone in one shared store',
              meaning: 'Cheaper to run.',
            },
          }),
          option('separate', {
            label: 'A separate database for each community',
          }),
        ],
      });
    const titles = () =>
      Array.from(el.querySelectorAll('article h3')).map((h) =>
        h.textContent?.trim(),
      );

    it('shows the plain option title and meaning in Simple view, never the technical label', () => {
      setup([tenancy()]);
      expect(titles()).toEqual([
        'Everyone in one shared store',
        'A separate database for each community',
      ]);
      expect(el.textContent).not.toContain('community id on every row');
      expect(el.textContent).toContain('Cheaper to run.');
      expect(button('Choose this option')?.getAttribute('aria-label')).toBe(
        'Choose this option: Everyone in one shared store',
      );
      expect(
        el.querySelector('#decision-view-suggest')?.parentElement?.textContent,
      ).toContain('Keeping everyone in one shared store is the usual choice.');
    });

    it('shows the real label and description in Technical view and names the suggested option', () => {
      localStorage.setItem('ptah.projectView.v1', 'technical');
      TestBed.resetTestingModule();
      setup([tenancy()]);
      expect(titles()[0]).toBe('Shared tables, a community id on every row');
      expect(el.textContent).toContain(
        'All communities share the same tables.',
      );
      expect(el.textContent).not.toContain('Cheaper to run.');
      expect(
        el.querySelector('#decision-view-suggest')?.parentElement?.textContent,
      ).toContain(
        'Suggested option: Shared tables, a community id on every row.',
      );
    });
  });

  it('hosts "Learn more" only when the decision has learn text', () => {
    setup([decision()]);
    expect(el.querySelector('[data-testid="decision-learn"]')).toBeNull();
    fixture.destroy();
    TestBed.resetTestingModule();
    setup([
      decision({
        learn: { explain: 'Why this choice matters.', ask: 'Tell me more.' },
      }),
    ]);
    const learn = el.querySelector('[data-testid="decision-learn"]');
    expect(learn?.textContent).toContain('Why this choice matters.');
    expect(learn?.querySelector('summary')?.textContent).toContain(
      'Learn more',
    );
  });

  it('forwards the filled chat box of "Learn more"', () => {
    setup([
      decision({
        learn: { explain: 'Why this choice matters.', ask: 'Tell me more.' },
      }),
    ]);
    const filled = jest.fn();
    fixture.componentInstance.composerFilled.subscribe(filled);
    (
      el.querySelector('[data-testid="learn-ask"]') as HTMLButtonElement
    ).click();
    expect(restore).toHaveBeenCalledWith('tab-1', ['Tell me more.']);
    expect(filled).toHaveBeenCalledTimes(1);
  });

  it('uses only the Ptah type scale: no large or raw text size classes', () => {
    setup([decision()]);
    const classes = Array.from(el.querySelectorAll('[class]'))
      .map((node) => node.getAttribute('class') ?? '')
      .join(' ');
    expect(classes).not.toMatch(/(^|\s)text-(xs|sm|base|lg|xl|[2-6]xl)(\s|$)/);
    expect(el.querySelector('h2')?.className).toContain('np-title');
  });

  it('marks the suggested option with an icon and the words "Ptah suggests this"', () => {
    setup([decision()]);
    const mark = el.querySelector('[data-testid="suggested"]') as HTMLElement;
    expect(mark.textContent).toContain('Ptah suggests this');
    expect(mark.querySelector('svg')?.getAttribute('fill')).toBe(
      'currentColor',
    );
    expect(el.querySelectorAll('[data-testid="suggested"]')).toHaveLength(1);
  });

  it('shows cost now against cost later as bars with scores, text and the word estimate', () => {
    setup([decision()]);
    const text = el.textContent ?? '';
    expect(text).toContain('Cost now (estimate)');
    expect(text).toContain('Cost later (estimate)');
    expect(text).toContain('2 of 5');
    expect(text).toContain('4 of 5');
    expect(text).toContain('Now a');
    expect(text).toContain('Later a');
    expect(text).toContain(
      'Costs more later than now: 2 steps more (estimate)',
    );
    expect(text).toContain('Cheaper later than now: 1 step less (estimate)');
    expect(el.querySelectorAll('ptah-cost-bar')).toHaveLength(4);
  });

  it('shows the words only when an option has no score', () => {
    setup([decision({ options: [option('a'), option('b')] })]);
    expect(el.textContent).toContain('Now a');
    expect(el.textContent).not.toContain(' of 5');
  });

  it('stages a cheap answer in the chat box and never sends', () => {
    setup([decision()]);
    button('Choose this option')?.click();
    bind();
    expect(restore).toHaveBeenCalledWith('tab-1', [
      'How do people sign in to the community platform: Option a.',
    ]);
    expect(record().entries.map((e) => e.phase)).toEqual(['in-composer']);
    expect(el.textContent).toContain('Press Send there');
    expect(el.querySelector('[role="status"]')?.textContent).toContain(
      'Not sent yet',
    );
  });

  it('clears an answer the chat box already took, and says the text may remain', () => {
    setup([decision()]);
    button('Choose this option')?.click();
    bind();
    button('Clear my answer')?.click();
    fixture.detectChanges();
    expect(record().entries).toEqual([]);
    expect(
      el.querySelector('[data-testid="clear-blocked"]')?.textContent,
    ).toContain('If the text is still in your chat box');
  });

  it('keeps the answer on the page without a wizard tab', () => {
    setup([decision()], 'auth', null);
    button('Choose this option')?.click();
    bind();
    expect(restore).not.toHaveBeenCalled();
    expect(record().entries.map((e) => e.phase)).toEqual(['drafted']);
  });

  it('opens the costly dialog first for a costly decision; closing it never answers', async () => {
    setup([decision({ expensive: true })]);
    const choose = button('Choose this option') as HTMLButtonElement;
    choose.click();
    fixture.detectChanges();
    await fixture.whenStable();
    const dialog = document.querySelector(
      '.cdk-dialog-container',
    ) as HTMLElement;
    expect(dialog).not.toBeNull();
    expect(record().entries).toEqual([]);
    expect(
      (dialog.querySelectorAll('input[type="radio"]')[0] as HTMLInputElement)
        .checked,
    ).toBe(true);
    button('Decide later', dialog)?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(record().entries).toEqual([]);
    expect(record().deferred).toEqual(['auth']);
    expect(restore).not.toHaveBeenCalled();
  });

  it('treats `expensiveAfter` as costly: marker in words, dialog before staging', async () => {
    setup([decision({ expensiveAfter: 'first-users' })]);
    expect(
      el.querySelector('[data-testid="costly-marker"]')?.textContent,
    ).toContain('Costly to change after the first users');
    const icon = fixture.debugElement.query(By.css('[data-testid="costly-marker"] lucide-angular'));
    expect(icon.componentInstance.img).toBe(CircleDollarSign);
    expect(icon.nativeElement.getAttribute('aria-hidden')).toBe('true');
    button('Choose this option')?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.querySelector('.cdk-dialog-container')).not.toBeNull();
    expect(restore).not.toHaveBeenCalled();
  });

  it('shows no costly marker and no dialog for a decision with neither flag', () => {
    setup([decision()]);
    expect(el.querySelector('[data-testid="costly-marker"]')).toBeNull();
    button('Choose this option')?.click();
    expect(document.querySelector('.cdk-dialog-container')).toBeNull();
  });

  it('saves the costly answer from the dialog only after Save answer', async () => {
    setup([decision({ expensive: true })]);
    button('Choose this option')?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    const dialog = document.querySelector(
      '.cdk-dialog-container',
    ) as HTMLElement;
    button('Save answer', dialog)?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    bind();
    expect(record().entries.map((e) => e.value)).toEqual(['a']);
    expect(restore).toHaveBeenCalledTimes(1);
  });

  it('keeps Decide later as a plain "not now"', () => {
    setup([decision()]);
    button('Decide later')?.click();
    expect(record().deferred).toEqual(['auth']);
    expect(record().entries).toEqual([]);
  });

  it('shows the tax and legal line from the data as its own callout', () => {
    setup([
      decision({
        explain:
          'It owes the tax. Ptah gives no tax or legal advice. Confirm this with a tax adviser or a lawyer before you decide.',
      }),
    ]);
    const callout = el.querySelector(
      '[data-testid="tax-callout"]',
    ) as HTMLElement;
    expect(callout.textContent).toContain('Ptah gives no tax or legal advice.');
    expect(callout.textContent).toContain('tax adviser or a lawyer');
    expect(callout.querySelector('lucide-angular, svg')).not.toBeNull();
  });

  it('shows no tax callout for a decision without that line', () => {
    setup([decision()]);
    expect(el.querySelector('[data-testid="tax-callout"]')).toBeNull();
  });

  describe('build path', () => {
    it('shows what each option covers with words, notes and screen-reader headers', () => {
      setup([buildPath()]);
      const table = el.querySelector('table') as HTMLTableElement;
      const headers = Array.from(table.querySelectorAll('th[scope="col"]')).map(
        (h) => h.textContent?.trim(),
      );
      expect(headers).toEqual([
        'Part',
        'Supabase',
        'Convex',
        'Custom application',
      ]);
      const cells = Array.from(table.querySelectorAll('tbody td'));
      expect(cells[0].textContent).toContain('Covered');
      expect(cells[0].getAttribute('data-label')).toBe('Supabase');
      expect(cells[1].textContent).toContain('Partly covered');
      expect(cells[1].textContent).toContain('File limits are not confirmed.');
      expect(cells[2].textContent).toContain('You build it');
      expect(table.querySelector('tbody th')?.textContent).toContain(
        'File storage',
      );
    });

    it('uses the simple option title in the coverage table and profile headings in Simple view, and the technical label in Technical view', () => {
      const simpleBuildPath = buildPath();
      simpleBuildPath.options[0] = {
        ...simpleBuildPath.options[0],
        simple: {
          label: 'Ready-made data platform',
          meaning: 'Sign-in, data and files come ready.',
        },
      };
      simpleBuildPath.options[1] = {
        ...simpleBuildPath.options[1],
        simple: {
          label: 'Ready-made live-data platform',
          meaning: 'Screens update live.',
        },
      };
      setup([simpleBuildPath]);
      const colHeaders = () =>
        Array.from(el.querySelectorAll('table th[scope="col"]')).map((h) =>
          h.textContent?.trim(),
        );
      const profileHeadings = () =>
        Array.from(el.querySelectorAll('[data-testid="profile"] h4')).map((h) =>
          h.textContent?.trim(),
        );

      expect(colHeaders()).toEqual([
        'Part',
        'Ready-made data platform',
        'Ready-made live-data platform',
        'Custom application',
      ]);
      expect(
        el.querySelector('table tbody td')?.getAttribute('data-label'),
      ).toBe('Ready-made data platform');
      expect(profileHeadings()).toEqual([
        'Ready-made data platform',
        'Ready-made live-data platform',
        'Custom application',
      ]);

      localStorage.setItem('ptah.projectView.v1', 'technical');
      fixture.destroy();
      TestBed.resetTestingModule();
      setup([simpleBuildPath]);
      expect(colHeaders()).toEqual([
        'Part',
        'Supabase',
        'Convex',
        'Custom application',
      ]);
      expect(
        el.querySelector('table tbody td')?.getAttribute('data-label'),
      ).toBe('Supabase');
      expect(profileHeadings()).toEqual([
        'Supabase',
        'Convex',
        'Custom application',
      ]);
    });

    it('shows the profile lines and "not confirmed" visibly by default', () => {
      setup([buildPath()]);
      const profile = el.querySelector(
        '[data-testid="profile"]',
      ) as HTMLDetailsElement;
      expect(profile.open).toBe(true);
      expect(profile.textContent).toContain('Pro from $25 a month.');
      expect(profile.textContent).toContain('Download a database dump.');
      const unconfirmed = el.querySelector(
        '[data-testid="not-confirmed"]',
      ) as HTMLElement;
      expect(unconfirmed.textContent).toContain('Not confirmed');
      expect(unconfirmed.textContent).toContain(
        'Whether the zip holds files is not confirmed.',
      );
      expect(unconfirmed.textContent).toContain(
        'File limits are not confirmed.',
      );
      expect(
        (el.querySelector('[data-testid="matrix"]') as HTMLDetailsElement).open,
      ).toBe(true);
    });

    it('shows product names with "Example only. Check current terms." only in this decision', () => {
      setup([buildPath()]);
      expect(el.textContent).toContain('Example: Supabase');
      expect(el.textContent).toContain('Example only. Check current terms.');
      TestBed.resetTestingModule();
      setup([decision()]);
      expect(el.textContent).not.toContain('Example only');
      expect(el.querySelector('table')).toBeNull();
      expect(el.querySelector('[data-testid="profile"]')).toBeNull();
    });

    it('says which step the decision holds up', () => {
      setup([{ ...buildPath(), blocksStage: true }]);
      expect(el.textContent).toContain('Holds up step 4');
    });
  });

  it('shows nothing for an unknown decision id', () => {
    setup([decision()], 'missing');
    expect(el.querySelector('h2')).toBeNull();
  });

  it('asks for the user own word when the file holds a costly answer, and records it', () => {
    setup([decision({ expensive: true, status: 'decided', answer: 'b' })]);
    expect(el.textContent).toContain(
      'Recorded by Ptah, not answered on the page',
    );
    button('Yes, this is my choice')?.click();
    expect(record().confirmations).toEqual({ auth: 'b' });
  });

  it('reports back to the page', () => {
    setup([decision()]);
    const spy = jest.fn();
    fixture.componentInstance.back.subscribe(spy);
    button('Back to the page')?.click();
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
