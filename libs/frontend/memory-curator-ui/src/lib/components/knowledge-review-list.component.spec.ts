import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import type { KnowledgeReviewDocument } from '@ptah-extension/shared';

import {
  KnowledgeReviewListComponent,
  type KnowledgeReviewVerdict,
} from './knowledge-review-list.component';

const doc = (
  overrides: Partial<KnowledgeReviewDocument> = {},
): KnowledgeReviewDocument => ({
  id: 'd1',
  relativePath: 'docs/intro.md',
  title: 'Introduction',
  qualityStatus: 'pass',
  qualityReason: null,
  origin: 'user-authored',
  language: 'en',
  chunkCount: 4,
  duplicateOfDocumentId: null,
  containmentRatio: null,
  redactedSecretCount: 0,
  hiddenCharacterCount: 0,
  decision: null,
  preview: 'A short extract.',
  ...overrides,
});

function render(
  documents: readonly KnowledgeReviewDocument[],
  inputs: Record<string, unknown> = {},
): ComponentFixture<KnowledgeReviewListComponent> {
  TestBed.configureTestingModule({ imports: [KnowledgeReviewListComponent] });
  const fixture = TestBed.createComponent(KnowledgeReviewListComponent);
  fixture.componentRef.setInput('documents', documents);
  for (const [name, value] of Object.entries(inputs)) {
    fixture.componentRef.setInput(name, value);
  }
  fixture.detectChanges();
  return fixture;
}

describe('KnowledgeReviewListComponent', () => {
  it('shows a loading panel while the review is being read', () => {
    const fixture = render([], { loading: true });

    const panel = fixture.nativeElement.querySelector('ptah-state-panel');
    expect(panel?.textContent).toContain('Reading the prepared documents');
  });

  it('explains an empty review instead of showing a blank list', () => {
    const fixture = render([]);

    expect(fixture.nativeElement.textContent).toContain('Nothing to review');
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="knowledge-review-list"]',
      ),
    ).toBeNull();
  });

  it('renders one row per document with its path and passage count', () => {
    const fixture = render([doc(), doc({ id: 'd2', title: 'Pricing' })]);

    const rows = fixture.nativeElement.querySelectorAll('li');
    expect(rows).toHaveLength(2);
    const first = fixture.nativeElement.querySelector(
      '[data-testid="knowledge-review-row-d1"]',
    ) as HTMLElement;
    expect(first.textContent).toContain('Introduction');
    expect(first.textContent).toContain('docs/intro.md');
    expect(first.textContent).toContain('4 passages');
    expect(first.textContent).toContain('written by you');
  });

  it('says one passage in the singular', () => {
    const fixture = render([doc({ chunkCount: 1 })]);

    expect(fixture.nativeElement.textContent).toContain('1 passage ·');
  });

  it.each([
    ['pass', 'Ready'],
    ['flagged', 'Needs a look'],
    ['rejected', 'Rejected'],
  ])('labels a %s document as %s', (status, label) => {
    const fixture = render([
      doc({
        qualityStatus: status as KnowledgeReviewDocument['qualityStatus'],
      }),
    ]);

    expect(fixture.nativeElement.textContent).toContain(label);
  });

  it('shows the reason a document is flagged', () => {
    const fixture = render([
      doc({
        qualityStatus: 'flagged',
        qualityReason: 'Mostly a table of links',
      }),
    ]);

    expect(fixture.nativeElement.textContent).toContain(
      'Mostly a table of links',
    );
  });

  it('marks redacted secrets and duplicates', () => {
    const fixture = render([
      doc({ redactedSecretCount: 2, duplicateOfDocumentId: 'd9' }),
    ]);

    expect(fixture.nativeElement.textContent).toContain('2 redacted');
    expect(fixture.nativeElement.textContent).toContain('Duplicate');
  });

  it('shows no hidden-character warning when there are none', () => {
    const none = render([doc({ hiddenCharacterCount: 0 })]);
    expect(
      none.nativeElement.querySelector(
        '[data-testid="knowledge-review-hidden-d1"]',
      ),
    ).toBeNull();
    expect(none.nativeElement.textContent).not.toContain('hidden characters');
  });

  it('warns about hidden characters and says how to read them', () => {
    const some = render([doc({ hiddenCharacterCount: 3 })]);
    const badge = some.nativeElement.querySelector(
      '[data-testid="knowledge-review-hidden-d1"]',
    ) as HTMLElement;
    expect(badge.textContent).toContain('3 hidden characters');
    expect(badge.getAttribute('title')).toBe(
      'Invisible characters were shown as codes. Read the preview before you store this source.',
    );
    expect(badge.textContent).toContain(
      'Invisible characters were shown as codes.',
    );
  });

  it('marks an excluded row and presses its Exclude button', () => {
    const fixture = render([doc({ decision: 'exclude' })]);

    const row = fixture.nativeElement.querySelector(
      '[data-testid="knowledge-review-row-d1"]',
    ) as HTMLElement;
    expect(row.getAttribute('data-decision')).toBe('exclude');
    expect(row.textContent).toContain('Excluded');
    expect(
      row
        .querySelector('[data-testid="knowledge-review-exclude-d1"]')
        ?.getAttribute('aria-pressed'),
    ).toBe('true');
  });

  it('emits a keep and an exclude verdict for the clicked document', () => {
    const fixture = render([doc()]);
    const emitted: KnowledgeReviewVerdict[] = [];
    fixture.componentInstance.verdict.subscribe((v) => emitted.push(v));

    (
      fixture.nativeElement.querySelector(
        '[data-testid="knowledge-review-exclude-d1"]',
      ) as HTMLButtonElement
    ).click();
    (
      fixture.nativeElement.querySelector(
        '[data-testid="knowledge-review-keep-d1"]',
      ) as HTMLButtonElement
    ).click();

    expect(emitted).toEqual([
      { documentId: 'd1', decision: 'exclude' },
      { documentId: 'd1', decision: 'keep' },
    ]);
  });

  it('summarises what is ready, excluded, flagged, rejected and queued', () => {
    const fixture = render([doc(), doc({ id: 'd2', decision: 'exclude' })], {
      flaggedCount: 3,
      rejectedCount: 2,
      pendingChunkCount: 7,
    });

    const summary = fixture.nativeElement.querySelector(
      '[data-testid="knowledge-review-summary"]',
    ) as HTMLElement;
    expect(summary.textContent?.trim()).toBe(
      '2 documents ready · 1 excluded · 3 flagged · 2 rejected by Ptah · 7 passages still queued',
    );
  });

  it('leaves the optional counts out of the summary when they are zero', () => {
    const fixture = render([doc()]);

    const summary = fixture.nativeElement.querySelector(
      '[data-testid="knowledge-review-summary"]',
    ) as HTMLElement;
    expect(summary.textContent?.trim()).toBe('1 document ready · 0 excluded');
  });
});
