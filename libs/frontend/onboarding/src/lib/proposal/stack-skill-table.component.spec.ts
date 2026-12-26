import { Component, TemplateRef, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { PtahTableComponent } from '@ptah-extension/ui';
import type {
  SkillCandidateView,
  StackSkillRowView,
} from './stack-skill-table.adapters';
import { StackSkillTableComponent } from './stack-skill-table.component';

const skill: SkillCandidateView = {
  candidateId: 'example/types',
  selectionKey: 'Example/Types',
  name: 'Typescript Advanced Types',
  repo: 'Example',
  skillId: 'Types',
  fullId: 'registry/Example/Types',
  installs: 103700,
  outcome: 'chosen',
  stage: 'decision',
  reason: null,
  covers: ['TypeScript'],
  rawEvidence: null,
  url: null,
  installed: false,
  description: '',
  matchedByName: false,
};

const first: StackSkillRowView = {
  itemId: 'language:typescript',
  name: 'TypeScript',
  version: '6.0.3',
  kind: 'language',
  evidence: 'tsconfig.json',
  verdicts: ['install', 'build'],
  primary: skill,
  extraChosen: 0,
  coverage: 'covered',
  registry: 'matched',
  selectedCount: 1,
  totalCount: 1,
  originalSearchFailed: false,
  rationale: null,
  candidates: [skill],
  proposalIds: [],
};

const secondSkill = {
  ...skill,
  candidateId: 'example/patterns',
  selectionKey: 'Example/Patterns',
  name: 'Typescript Advanced Patterns',
};

const second: StackSkillRowView = {
  ...first,
  itemId: 'pattern:typescript',
  kind: 'pattern',
  verdicts: ['install'],
  primary: secondSkill,
  candidates: [secondSkill],
};

@Component({
  template:
    '<ng-template #draft><textarea aria-label="Draft"></textarea></ng-template>',
})
class DraftTemplate {
  public readonly draft =
    viewChild.required<TemplateRef<{ $implicit: StackSkillRowView }>>('draft');
}

/** Records what each table observes so the test can drive the header's resize. */
class FakeResizeObserver implements ResizeObserver {
  public static readonly instances: FakeResizeObserver[] = [];
  public readonly observed: Element[] = [];

  public constructor(private readonly callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this);
  }

  public observe(target: Element): void {
    this.observed.push(target);
  }

  public unobserve(): void {}

  public disconnect(): void {}

  public resize(target: Element, height: number): void {
    this.callback(
      [{ target, contentRect: { height } } as ResizeObserverEntry],
      this,
    );
  }
}

function setup() {
  const fixture = TestBed.createComponent(StackSkillTableComponent);
  fixture.componentRef.setInput('mode', 'judged');
  fixture.componentRef.setInput('rows', [first, second]);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const table = fixture.debugElement.query(By.directive(PtahTableComponent))
    .componentInstance as PtahTableComponent;
  return { fixture, root, table };
}

describe('StackSkillTableComponent', () => {
  afterEach(() => jest.restoreAllMocks());

  it('keeps distinct long skill names, selection and verdict in the closed narrow rows', () => {
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class implements ResizeObserver {
      public constructor(private readonly resized: ResizeObserverCallback) {}
      public observe(target: Element): void {
        if (target.tagName === 'PTAH-TABLE') {
          this.resized(
            [{ target, contentRect: { width: 400 } } as ResizeObserverEntry],
            this,
          );
        }
      }
      public unobserve = jest.fn();
      public disconnect = jest.fn();
    };
    let mount: ReturnType<typeof setup>;
    try {
      mount = setup();
    } finally {
      globalThis.ResizeObserver = original;
    }
    const { fixture, root, table } = mount;
    expect(table.collapseBelow()).toBe(640);
    expect(table.collapsed()).toBe(true);
    expect(table.visibleColumnCount()).toBe(4);
    const checkboxes = [
      ...root.querySelectorAll<HTMLInputElement>(
        'td[data-column="skill"] input',
      ),
    ];
    expect(checkboxes.map((box) => box.getAttribute('aria-label'))).toEqual([
      'Select Typescript Advanced Types',
      'Select Typescript Advanced Patterns',
    ]);
    expect(
      checkboxes.map((box) => box.nextElementSibling?.textContent?.trim()),
    ).toEqual(['Typescript Advanced Types', 'Typescript Advanced Patterns']);
    expect(
      checkboxes.every((box) =>
        box.nextElementSibling?.classList.contains('stack-skill-name'),
      ),
    ).toBe(true);
    expect(
      root.querySelector('th[scope="row"] .stack-inline-verdict')?.textContent,
    ).toContain('Install');
    expect(
      root.querySelector('th[scope="row"] .stack-inline-verdict')?.textContent,
    ).toContain('Build');
    expect(
      root
        .querySelector('button[aria-expanded]')
        ?.getAttribute('aria-expanded'),
    ).toBe('false');
    expect(root.querySelector('ptah-stack-skill-row-detail')).toBeNull();

    const toggle = jest.fn();
    fixture.componentInstance.toggleSkill.subscribe(toggle);
    checkboxes[1].click();
    expect(toggle).toHaveBeenCalledWith('Example/Patterns');
    fixture.componentRef.setInput(
      'selectedCandidateIds',
      new Set(['Example/Patterns']),
    );
    fixture.detectChanges();
    expect(root.querySelectorAll('input')[1]).toBe(checkboxes[1]);
    expect(checkboxes[1].checked).toBe(true);
  });

  it('renders the four unjudged columns and their per-item selection count', () => {
    const { fixture, root, table } = setup();
    fixture.componentRef.setInput('mode', 'unjudged');
    fixture.detectChanges();
    expect(table.columns().map(({ id }) => id)).toEqual([
      'item',
      'coverage',
      'skills',
      'expand',
    ]);
    expect(
      root.querySelector('td[data-column="skills"]')?.textContent,
    ).toContain('1 of 1 selected');
  });

  it('keeps the controlled expander open for a refused close and uses table counts for colspan', () => {
    const { fixture, root, table } = setup();
    jest.spyOn(table, 'visibleColumnCount').mockReturnValue(5);
    fixture.componentRef.setInput('pinnedItemId', first.itemId);
    fixture.detectChanges();
    const opener = root.querySelector<HTMLButtonElement>(
      'button[aria-expanded]',
    );
    const detail = root.querySelector<HTMLElement>('tr.ptah-table-detail-row');
    const toggled = jest.fn();
    fixture.componentInstance.rowToggled.subscribe(toggled);
    opener?.click();
    fixture.detectChanges();
    expect(toggled).toHaveBeenCalledTimes(1);
    expect(toggled).toHaveBeenCalledWith({
      itemId: first.itemId,
      expanded: false,
      opener,
    });
    expect(opener?.getAttribute('aria-expanded')).toBe('true');
    expect(detail?.hidden).toBe(false);
    expect(detail?.firstElementChild?.getAttribute('colspan')).toBe('5');
    expect(
      root.querySelector(
        '.ptah-table-detail-row[hidden] ptah-stack-skill-row-detail',
      ),
    ).toBeNull();
  });

  it('keeps draft textarea Escape editor-first and returns focus when another control closes a detail', () => {
    const templateFixture = TestBed.createComponent(DraftTemplate);
    templateFixture.detectChanges();
    const { fixture, root } = setup();
    fixture.componentRef.setInput('openRowIds', new Set([first.itemId]));
    fixture.componentRef.setInput(
      'draftPreview',
      templateFixture.componentInstance.draft(),
    );
    fixture.detectChanges();
    const opener = root.querySelector('button[aria-expanded]');
    const escaped = jest.fn(() =>
      fixture.componentRef.setInput('openRowIds', new Set()),
    );
    fixture.componentInstance.escapeRequested.subscribe(escaped);

    root
      .querySelector('textarea')
      ?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    expect(escaped).not.toHaveBeenCalled();
    expect(root.querySelector('textarea')).toBeTruthy();

    const action = root.querySelector<HTMLButtonElement>(
      'ptah-stack-skill-row-detail button',
    );
    action?.focus();
    action?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    fixture.detectChanges();
    expect(escaped).toHaveBeenCalledWith({ itemId: first.itemId, opener });
    expect(document.activeElement).toBe(opener);
    expect(root.querySelector('textarea')).toBeNull();
  });

  it('scopes metadata and detail IDs to the instance and row', () => {
    const firstMount = setup().root;
    const secondMount = setup().root;
    const ids = [firstMount, secondMount].flatMap((root) =>
      [...root.querySelectorAll<HTMLElement>('[id]')].map(
        (element) => element.id,
      ),
    );
    expect(new Set(ids).size).toBe(ids.length);
    for (const button of firstMount.querySelectorAll('button[aria-controls]')) {
      const detailId = button.getAttribute('aria-controls');
      expect(firstMount.querySelector(`tr[id="${detailId}"]`)).not.toBeNull();
    }
  });

  it('reserves the sticky header height on the page scroller and restores it', () => {
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = FakeResizeObserver;
    const scroller = document.createElement('div');
    scroller.style.overflowY = 'auto';
    document.body.append(scroller);
    try {
      const fixture = TestBed.createComponent(StackSkillTableComponent);
      fixture.componentRef.setInput('mode', 'judged');
      fixture.componentRef.setInput('rows', [first, second]);
      scroller.append(fixture.nativeElement);
      fixture.detectChanges();
      const header = fixture.nativeElement.querySelector(
        'thead',
      ) as HTMLElement;
      const observer = FakeResizeObserver.instances.find((instance) =>
        instance.observed.includes(header),
      );
      expect(observer).toBeDefined();
      expect(scroller.style.scrollPaddingBlockStart).toBe('');

      observer?.resize(header, 36);

      // Header height plus the focus ring (2 px offset + 2 px width).
      expect(scroller.style.scrollPaddingBlockStart).toBe('40px');

      fixture.destroy();
      expect(scroller.style.scrollPaddingBlockStart).toBe('');
    } finally {
      scroller.remove();
      globalThis.ResizeObserver = original;
      FakeResizeObserver.instances.length = 0;
    }
  });

  it('uses the visible column count for loading, skeleton and error rows', () => {
    const { fixture, root, table } = setup();
    jest.spyOn(table, 'visibleColumnCount').mockReturnValue(4);
    fixture.componentRef.setInput('message', {
      kind: 'loading',
      text: 'Finding skills for your stack…',
    });
    fixture.detectChanges();
    expect(root.querySelectorAll('td[colspan="4"]')).toHaveLength(7);
    expect(
      root.querySelector('[aria-busy="true"] [role="status"]')?.textContent,
    ).toContain('Finding skills');
    fixture.componentRef.setInput('message', {
      kind: 'error',
      text: 'Could not load the skill review.',
    });
    fixture.detectChanges();
    expect(
      root.querySelector('td[colspan="4"] [role="alert"]')?.textContent,
    ).toContain('Could not load');
  });
});
