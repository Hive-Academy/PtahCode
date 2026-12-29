/**
 * The "Knowledge used" turn strip (U9 limit 5).
 *
 * What this suite pins:
 *   - Nothing renders without injections; the strip is not an empty row.
 *   - Expanding shows each passage with its SOURCE, which is the whole point
 *     of the limit: the user can check what was read.
 *   - A `mixed` passage carries the same `compares X and Y` sentence the model
 *     saw, never a stronger one.
 *   - The copy makes no claim about Ptah declining to answer.
 */
import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import type { KnowledgeInjectionRecord } from '../../../services/knowledge-injection.store';
import { KnowledgeUsedStripComponent } from './knowledge-used-strip.component';

const citation = (overrides: Record<string, unknown> = {}) => ({
  kind: 'document' as const,
  chunkId: 'c1',
  title: 'Pricing',
  url: null,
  relativePath: 'docs/pricing.md',
  anchor: null,
  startLine: null,
  endLine: null,
  commitSha: null,
  language: null,
  origin: 'user-authored' as const,
  extractedAt: 1,
  ...overrides,
});

const passage = (overrides: Record<string, unknown> = {}) => ({
  chunkId: 'c1',
  conceptSlug: 'billing-model',
  heading: 'Charging per seat',
  excerpt: 'Seats are counted at the end of the period.',
  score: 0.8,
  vendors: [],
  classes: [],
  citation: citation(),
  ...overrides,
});

const record = (
  overrides: Partial<KnowledgeInjectionRecord> = {},
): KnowledgeInjectionRecord =>
  ({
    sessionId: 's1',
    baseId: 'b1',
    decisionArea: 'billing-model',
    toolName: 'AskUserQuestion',
    passages: [passage()],
    tokenCount: 120,
    injectedAt: 1_000,
    ...overrides,
  }) as KnowledgeInjectionRecord;

describe('KnowledgeUsedStripComponent', () => {
  let fixture: ComponentFixture<KnowledgeUsedStripComponent>;

  function render(
    injections: readonly KnowledgeInjectionRecord[],
  ): HTMLElement {
    TestBed.configureTestingModule({ imports: [KnowledgeUsedStripComponent] });
    fixture = TestBed.createComponent(KnowledgeUsedStripComponent);
    fixture.componentRef.setInput('injections', injections);
    fixture.componentRef.setInput('panelId', 'turn-knowledge-t1');
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  function query<T extends Element = HTMLElement>(testId: string): T | null {
    return (fixture.nativeElement as HTMLElement).querySelector<T>(
      `[data-testid="${testId}"]`,
    );
  }

  function toggle(): void {
    query<HTMLButtonElement>('knowledge-used-toggle')?.click();
    fixture.detectChanges();
  }

  it('renders nothing without injections', () => {
    render([]);

    expect(query('knowledge-used-strip')).toBeNull();
  });

  it('renders nothing when an injection carries no passages', () => {
    render([record({ passages: [] })]);

    expect(query('knowledge-used-strip')).toBeNull();
  });

  it('counts the passages in the collapsed label', () => {
    render([
      record({ passages: [passage(), passage({ chunkId: 'c2' })] }),
      record({ injectedAt: 2_000, passages: [passage({ chunkId: 'c3' })] }),
    ]);

    expect(query('knowledge-used-toggle')?.textContent).toContain(
      'Knowledge used · 3 passages',
    );
  });

  it('says one passage in the singular', () => {
    render([record()]);

    expect(query('knowledge-used-toggle')?.textContent).toContain('1 passage');
  });

  it('starts collapsed and opens on click', () => {
    render([record()]);
    const button = query<HTMLButtonElement>('knowledge-used-toggle');
    expect(button?.getAttribute('aria-expanded')).toBe('false');
    expect(query('knowledge-used-panel')).toBeNull();

    toggle();

    expect(
      query<HTMLButtonElement>('knowledge-used-toggle')?.getAttribute(
        'aria-expanded',
      ),
    ).toBe('true');
    expect(query('knowledge-used-panel')).not.toBeNull();
  });

  it('controls the panel it names', () => {
    render([record()]);

    expect(
      query('knowledge-used-toggle')?.getAttribute('aria-controls'),
    ).toBe('turn-knowledge-t1');
    toggle();
    expect(query('knowledge-used-panel')?.getAttribute('id')).toBe(
      'turn-knowledge-t1',
    );
  });

  it('shows each passage with its heading, excerpt and source', () => {
    render([record()]);
    toggle();

    const panel = query('knowledge-used-panel');
    expect(panel?.textContent).toContain('Charging per seat');
    expect(panel?.textContent).toContain('Seats are counted');
    expect(panel?.textContent).toContain('docs/pricing.md');
  });

  it('names a code citation with its line range', () => {
    render([
      record({
        passages: [
          passage({
            citation: citation({
              kind: 'code',
              relativePath: 'src/billing.ts',
              startLine: 40,
              endLine: 72,
            }),
          }),
        ],
      }),
    ]);
    toggle();

    expect(query('knowledge-used-panel')?.textContent).toContain(
      'src/billing.ts:40-72',
    );
  });

  it('collapses a single-line code citation to one number on both sides', () => {
    render([
      record({
        passages: [
          passage({
            citation: citation({
              kind: 'code',
              relativePath: 'src/billing.ts',
              startLine: 40,
              endLine: null,
            }),
          }),
        ],
      }),
    ]);
    toggle();

    expect(query('knowledge-used-panel')?.textContent).toContain(
      'src/billing.ts:40-40',
    );
  });

  it('links a source that had a URL and leaves a local one as text', () => {
    render([
      record({
        passages: [
          passage({ citation: citation({ url: 'https://example.test/pricing' }) }),
          passage({ chunkId: 'c2' }),
        ],
      }),
    ]);
    toggle();

    const links = (
      query('knowledge-used-panel') as HTMLElement
    ).querySelectorAll('a');
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute('href')).toBe('https://example.test/pricing');
    expect(links[0].getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('shows the comparison label a mixed passage carried', () => {
    render([
      record({ passages: [passage({ vendors: ['Stripe', 'Paddle'] })] }),
    ]);
    toggle();

    expect(query('knowledge-used-panel')?.textContent).toContain(
      'compares Stripe and Paddle',
    );
  });

  it('lists three or more compared options with the serial comma order', () => {
    render([
      record({
        passages: [passage({ vendors: ['Stripe', 'Paddle', 'Lemon Squeezy'] })],
      }),
    ]);
    toggle();

    expect(query('knowledge-used-panel')?.textContent).toContain(
      'compares Stripe, Paddle and Lemon Squeezy',
    );
  });

  it('shows no comparison label for a single or absent vendor', () => {
    render([
      record({
        passages: [passage({ vendors: ['Stripe'] }), passage({ chunkId: 'c2' })],
      }),
    ]);
    toggle();

    expect(query('knowledge-used-panel')?.textContent).not.toContain('compares');
  });

  it('shows the scope label a class-bound passage carried', () => {
    // The gate now releases class-bound material while the choice is still
    // open, so the strip has to show the same `applies to:` scope the model
    // read. The user must never see a stronger claim than the model got.
    render([
      record({ passages: [passage({ classes: ['managed auth'] })] }),
    ]);
    toggle();

    expect(query('knowledge-used-panel')?.textContent).toContain(
      'applies to: managed auth',
    );
  });

  it('shows no scope label when preparation tagged no class', () => {
    render([record({ passages: [passage({ classes: [] })] })]);
    toggle();

    expect(query('knowledge-used-panel')?.textContent).not.toContain(
      'applies to',
    );
  });

  it('claims nothing about Ptah declining to answer', () => {
    // Retrieval cannot tell "nothing scored high enough" from "nothing is
    // relevant", so the strip must not imply a refusal capability it lacks.
    const host = render([record()]);
    toggle();

    const text = (host.textContent ?? '').toLowerCase();
    for (const claim of ['refus', 'declin', "didn't answer", 'only from']) {
      expect(text).not.toContain(claim);
    }
  });

  it('names the strip for a screen reader without the chevron', () => {
    render([record()]);

    expect(
      query('knowledge-used-toggle')?.getAttribute('aria-label'),
    ).toBe('Knowledge used · 1 passage, from your own documents and code');
  });
});
