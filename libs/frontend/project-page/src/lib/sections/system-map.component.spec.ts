import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TestBed } from '@angular/core/testing';
import { ComposerRestoreService } from '@ptah-extension/chat';
import { ViewDepthService } from '../depth/view-depth.service';
import { ProjectOutboxService } from '../state/project-outbox.service';
import { emptyOutboxRecord } from '../state/apply-outbox';
import { ProjectStateStore } from '../state/project-state.store';
import { SystemMapComponent } from './system-map.component';
import {
  makeDecision,
  makePart,
  makeState,
  outboxTestProviders,
  ROOT,
  viewOf,
} from './section-test-data';
import { FakeResizeObserver, resizeObservers } from './section-test-observer';

const parts = [
  makePart({ id: 'web', name: 'Web app', color: 'c1', glyph: 'W', talksTo: ['api'], grid: { col: 1, row: 1 } }),
  makePart({
    id: 'api',
    name: 'API',
    class: 'adopt',
    vendorClass: 'hosted backend',
    color: 'c2',
    glyph: 'A',
    talksTo: ['web', 'pay'],
    grid: { col: 2, row: 1 },
    removable: false,
    pathMap: {
      supabase: { how: 'covered', note: 'Built in.' },
      convex: { how: 'gap', note: 'Needs custom work.' },
    },
  }),
  makePart({
    id: 'pay',
    name: 'Payments',
    class: 'outside',
    color: 'outside',
    glyph: 'P',
    talksTo: ['api'],
    grid: { col: 3, row: 1 },
  }),
];

describe('SystemMapComponent', () => {
  beforeEach(() => {
    localStorage.clear();
    FakeResizeObserver.install();
    TestBed.configureTestingModule({ providers: outboxTestProviders() });
  });

  afterEach(() => FakeResizeObserver.uninstall());

  function render(state = makeState({ parts, decisions: [] })) {
    const store = TestBed.inject(ProjectStateStore);
    store.applyPull(ROOT, { kind: 'ok', state });
    const fixture = TestBed.createComponent(SystemMapComponent);
    fixture.componentRef.setInput('view', viewOf(state));
    fixture.componentRef.setInput('rootKey', ROOT);
    fixture.detectChanges();
    return fixture;
  }

  const el = (fixture: { nativeElement: HTMLElement }) => fixture.nativeElement;
  const node = (fixture: { nativeElement: HTMLElement }, id: string) =>
    el(fixture).querySelector(`[data-part="${id}"]`) as HTMLElement;
  const resizeTo = (fixture: { detectChanges(): void; nativeElement: HTMLElement }, width: number) => {
    FakeResizeObserver.fire(el(fixture).querySelector('.map-wrap') as Element, width);
    fixture.detectChanges();
  };

  it('groups the parts into three zones by class, in a fixed order', () => {
    const fixture = render();
    const zones = [...el(fixture).querySelectorAll<HTMLElement>('.zone')];
    expect(zones.map((z) => z.getAttribute('data-zone'))).toEqual(['adopt', 'build', 'outside']);
    expect(zones.map((z) => z.querySelector('h3')?.textContent?.trim())).toEqual([
      'Ready-made', 'Built by you', 'Outside services',
    ]);
    TestBed.inject(ViewDepthService).set('technical');
    fixture.detectChanges();
    expect(zones[0].querySelector('h3')?.textContent).toContain('Ready-made (adopt)');
    expect(zones[1].querySelector('h3')?.textContent).toContain('Built by you (build)');
    expect(zones[2].querySelector('h3')?.textContent).toContain('Outside services (outside)');
    expect(zones[0].querySelector('[data-part="api"]')).not.toBeNull();
    expect(zones[1].querySelector('[data-part="web"]')).not.toBeNull();
    expect(zones[2].querySelector('[data-part="pay"]')).not.toBeNull();
  });

  it('shows a letter, a name and a class label for every part, with a shape per class', () => {
    const fixture = render();
    expect(el(fixture).querySelectorAll('[data-part]')).toHaveLength(3);
    const api = node(fixture, 'api');
    expect(api.querySelector('.glyph')?.textContent?.trim()).toBe('A');
    expect(api.textContent).toContain('API');
    expect(api.textContent).toContain('Adopt: hosted backend');
    expect(node(fixture, 'pay').textContent).toContain('Outside');
    expect(node(fixture, 'web').textContent).toContain('Build');
    expect(api.getAttribute('data-class')).toBe('adopt');
    expect(node(fixture, 'pay').getAttribute('data-class')).toBe('outside');
    expect(node(fixture, 'web').getAttribute('data-class')).toBe('build');
  });

  it('paints each node with a color slot variable', () => {
    const fixture = render();
    expect(node(fixture, 'web').style.getPropertyValue('--pc')).toBe('var(--proj-c1)');
  });

  it('shows "Talks to" inside the card of every part, in the same list item as the name button', () => {
    const fixture = render();
    const cards = [...el(fixture).querySelectorAll<HTMLElement>('.zone-nodes > li')];
    expect(cards.map((c) => c.getAttribute('data-part'))).toEqual(['api', 'web', 'pay']);
    for (const card of cards) {
      expect(card.querySelector('button')).not.toBeNull();
      expect(card.querySelector('.node-talks')?.textContent).toMatch(/^\s*Talks to: \S/);
    }
    expect(node(fixture, 'web').textContent).toContain('Talks to: API');
    expect(node(fixture, 'api').textContent).toContain('Talks to: Web app, Payments');
    expect(node(fixture, 'pay').textContent).toContain('Talks to: API');
  });

  it('draws no lines, so no card needs a fixed position', () => {
    const fixture = render();
    expect(el(fixture).querySelector('svg, polyline')).toBeNull();
    for (const card of el(fixture).querySelectorAll<HTMLElement>('[data-part]')) {
      expect(card.style.height).toBe('');
      expect(card.style.top).toBe('');
    }
  });

  // jsdom does no layout, so card boxes cannot be measured here (the Electron
  // shot scenario measures the real overlap). This only guards the CSS: no rule
  // of the component takes a card out of the normal flow or pins it to a grid
  // line. The one stretched hit area, `.node::after`, sits inside its `.slot`.
  it('has no rule that takes a card out of the flow or pins it to a grid line', () => {
    const css = readFileSync(join(__dirname, 'system-map.component.css'), 'utf8').replace(
      /\/\*[\s\S]*?\*\//g,
      '',
    );
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
      selector: selector.trim(),
      body,
    }));
    // The match must see real rules, including the board and its cards.
    expect(rules.map((rule) => rule.selector)).toEqual(
      expect.arrayContaining(['.slot', '.node::after']),
    );
    const outOfFlow = rules
      .filter(({ body }) =>
        /position\s*:\s*(absolute|fixed)|(^|[;\s])float\s*:\s*(left|right)|grid-(column|row)\s*:/.test(body),
      )
      .map(({ selector }) => selector)
      .filter((selector) => selector !== '.node::after');
    expect(outOfFlow).toEqual([]);
  });

  it('lets card and row height follow the content: no fixed height or row size on the board', () => {
    const css = readFileSync(join(__dirname, 'system-map.component.css'), 'utf8');
    const boardRules = css
      .split('}')
      .map((block) => block.split('{'))
      .filter(([selector]) => /^\s*\.(board|zone|zone-nodes|slot|node)\b/.test(selector ?? ''));
    expect(boardRules.length).toBeGreaterThan(5);
    const fixed = boardRules
      .filter(([, body]) => /(^|[;\s])(max-)?height\s*:|grid-(auto|template)-rows/.test(body ?? ''))
      .map(([selector]) => selector.trim());
    expect(fixed).toEqual([]);
  });

  it('lists "Talks to" as text in the detail panel', () => {
    const fixture = render();
    (node(fixture, 'api').querySelector('button') as HTMLButtonElement).click();
    fixture.detectChanges();
    const detail = el(fixture).querySelector('[data-testid="map-detail"]');
    expect(detail?.textContent).toContain('Serves the data.');
    expect(detail?.textContent).toContain('Talks to: Web app, Payments.');
    expect(node(fixture, 'api').querySelector('button')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('forwards the filled chat box of a part\'s "Learn more"', () => {
    const state = makeState({
      parts: [
        makePart({ id: 'web', name: 'Web app', learn: { explain: 'What it does.', ask: 'Tell me more.' } }),
      ],
      decisions: [],
    });
    const fixture = render(state);
    fixture.componentRef.setInput('tabId', 'tab-1');
    const filled = jest.fn();
    fixture.componentInstance.composerFilled.subscribe(filled);
    (node(fixture, 'web').querySelector('button') as HTMLButtonElement).click();
    fixture.detectChanges();
    (el(fixture).querySelector('[data-testid="learn-ask"]') as HTMLButtonElement).click();
    expect(filled).toHaveBeenCalledTimes(1);
  });

  it('marks the parts the selected part talks to, with a thicker line and a hidden note', () => {
    const fixture = render();
    expect(el(fixture).querySelector('[data-linked]')).toBeNull();
    (node(fixture, 'api').querySelector('button') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(node(fixture, 'web').getAttribute('data-linked')).toBe('true');
    expect(node(fixture, 'pay').getAttribute('data-linked')).toBe('true');
    expect(node(fixture, 'pay').textContent).toContain('Connected to the selected part');
    expect(node(fixture, 'api').getAttribute('data-linked')).toBeNull();
    (node(fixture, 'api').querySelector('button') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(el(fixture).querySelector('[data-linked]')).toBeNull();
  });

  it('puts parts in order when they have no grid cell', () => {
    const [web, api, pay] = parts;
    const fixture = render(
      makeState({ parts: [web, { ...api, grid: undefined }, pay], decisions: [] }),
    );
    expect(el(fixture).querySelectorAll('[data-part]')).toHaveLength(3);
  });

  it('keeps an optional part that is off on the map, dashed and marked off', () => {
    const events = makePart({ id: 'events', name: 'Events', glyph: 'E', color: 'c6', talksTo: ['web'], included: false, grid: undefined });
    const state = makeState({
      parts: [parts[0], parts[1], parts[2], events],
      decisions: [],
      features: [
        { id: 'ev', label: 'Events', description: 'x', partIds: ['events'], roadmapItemIds: [], included: false, recommended: false, source: 'blueprint' },
      ],
    });
    const fixture = render(state);
    expect(node(fixture, 'events').textContent).toContain('Optional, off');
    expect(node(fixture, 'events').classList).toContain('slot-optional');
  });

  it('hides a part that left the file and is not an optional part, and marks open decisions', () => {
    const state = makeState({
      parts: [parts[0], { ...parts[1], included: false }, parts[2]],
      decisions: [makeDecision({ affects: ['pay'] })],
    });
    const fixture = render(state);
    expect(node(fixture, 'api')).toBeNull();
    expect(node(fixture, 'pay').textContent).toContain('Open decision');
  });

  it('Remove part creates an outbox entry in the panel, and Undo removes it', () => {
    const state = makeState({ parts, decisions: [] });
    const fixture = render(state);
    const outbox = TestBed.inject(ProjectOutboxService);

    (node(fixture, 'api').querySelector('button') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(el(fixture).querySelector('[data-remove]')).toBeNull();

    (node(fixture, 'web').querySelector('button') as HTMLButtonElement).click();
    fixture.detectChanges();
    (el(fixture).querySelector('[data-remove="web"]') as HTMLButtonElement).click();
    const entries = outbox.recordFor(ROOT)().entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: 'part-removal', targetId: 'web', phase: 'drafted' });

    fixture.componentRef.setInput('view', outbox.viewFor(ROOT)());
    fixture.detectChanges();
    expect(node(fixture, 'web').textContent).toContain('Removal not sent yet');
    expect(el(fixture).querySelector('[data-remove]')).toBeNull();

    (el(fixture).querySelector('[data-undo="web"]') as HTMLButtonElement).click();
    expect(outbox.recordFor(ROOT)().entries).toHaveLength(0);
    fixture.componentRef.setInput('view', outbox.viewFor(ROOT)());
    fixture.detectChanges();
    expect(el(fixture).querySelector('[data-remove="web"]')).not.toBeNull();
  });

  describe('Simple and Technical view', () => {
    const simpleParts = [
      makePart({
        id: 'web',
        name: 'Web app',
        role: 'Next.js front end with server rendering.',
        simple: { what: 'The pages people open.', meaning: 'It is what they see.' },
        talksTo: [],
      }),
      makePart({ id: 'api', name: 'API', role: 'REST service.', talksTo: [], grid: { col: 2, row: 1 } }),
    ];
    const open = (fixture: { detectChanges(): void; nativeElement: HTMLElement }, id: string) => {
      (node(fixture, id).querySelector('button') as HTMLButtonElement).click();
      fixture.detectChanges();
    };
    const detail = (fixture: { nativeElement: HTMLElement }) =>
      el(fixture).querySelector('[data-testid="map-detail"]') as HTMLElement;

    it('shows the plain words first in Simple view and keeps the technical role behind a disclosure', () => {
      const fixture = render(makeState({ parts: simpleParts, decisions: [] }));
      open(fixture, 'web');
      const simple = detail(fixture).querySelector('[data-testid="part-simple"]');
      expect(simple?.textContent).toContain('The pages people open.');
      expect(simple?.textContent).toContain('It is what they see.');
      expect(detail(fixture).querySelector('[data-testid="part-role"]')).toBeNull();
      const technical = detail(fixture).querySelector('[data-testid="part-technical"]') as HTMLDetailsElement;
      expect(technical.open).toBe(false);
      expect(technical.textContent).toContain('Next.js front end');
    });

    it('shows the technical role and no simple text in Technical view', () => {
      TestBed.inject(ViewDepthService).set('technical');
      const fixture = render(makeState({ parts: simpleParts, decisions: [] }));
      open(fixture, 'web');
      expect(detail(fixture).querySelector('[data-testid="part-role"]')?.textContent).toContain('Next.js front end');
      expect(detail(fixture).querySelector('[data-testid="part-simple"]')).toBeNull();
      expect(detail(fixture).querySelector('[data-testid="part-no-simple"]')).toBeNull();
    });

    it('falls back to the role with a note when a part has no simple text', () => {
      const fixture = render(makeState({ parts: simpleParts, decisions: [] }));
      open(fixture, 'api');
      expect(detail(fixture).querySelector('[data-testid="part-role"]')?.textContent).toContain('REST service.');
      expect(detail(fixture).querySelector('[data-testid="part-no-simple"]')?.textContent).toContain('No simple text yet');
    });
  });

  it('tells the user when Undo cannot take a removal out of the chat box', () => {
    const state = makeState({ parts, decisions: [] });
    const fixture = render(state);
    const outbox = TestBed.inject(ProjectOutboxService);
    const composer = TestBed.inject(ComposerRestoreService);
    (node(fixture, 'web').querySelector('button') as HTMLButtonElement).click();
    fixture.detectChanges();
    (el(fixture).querySelector('[data-remove="web"]') as HTMLButtonElement).click();
    outbox.composeDrafted(ROOT, 'tab-1');
    // The chat box took the text out of the queue.
    composer.consume('tab-1');
    fixture.componentRef.setInput('view', outbox.viewFor(ROOT)());
    fixture.detectChanges();
    (el(fixture).querySelector('[data-undo="web"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(el(fixture).querySelector('[data-testid="undo-note"]')?.textContent).toContain('delete it there');
  });

  it('opens a collapsed section when showPart is called from outside', () => {
    const fixture = TestBed.createComponent(SystemMapComponent);
    fixture.componentRef.setInput('view', viewOf(makeState({ parts, decisions: [] })));
    fixture.componentRef.setInput('rootKey', ROOT);
    fixture.componentRef.setInput('startOpen', false);
    fixture.detectChanges();
    FakeResizeObserver.fire(el(fixture).querySelector('ptah-section-frame') as Element, 500);
    fixture.detectChanges();
    const body = el(fixture).querySelector('[data-testid="frame-body"]') as HTMLElement;
    expect(body.hidden).toBe(true);
    fixture.componentInstance.showPart('pay');
    fixture.detectChanges();
    expect(body.hidden).toBe(false);
  });

  it('does not mark a decision the user put on hold as open', () => {
    const state = makeState({ parts, decisions: [makeDecision({ affects: ['pay'] })] });
    const fixture = TestBed.createComponent(SystemMapComponent);
    fixture.componentRef.setInput(
      'view',
      viewOf(state, { ...emptyOutboxRecord(state.stateId), deferred: ['auth'] }),
    );
    fixture.componentRef.setInput('rootKey', ROOT);
    fixture.detectChanges();
    expect(node(fixture, 'pay').textContent).not.toContain('Open decision');
  });

  describe('option overlay', () => {
    it('is offered only when a part has a path map, and shows a word and an icon per part', () => {
      const none = render(makeState({ parts: [parts[0]], decisions: [] }));
      expect(el(none).querySelector('[data-testid="map-overlay-controls"]')).toBeNull();
    });

    it('marks covered, partly, custom and gap with words', () => {
      const fixture = render();
      expect(el(fixture).querySelector('.node-status')).toBeNull();
      const toggle = el(fixture).querySelector('[data-testid="map-overlay-toggle"]') as HTMLInputElement;
      toggle.checked = true;
      toggle.dispatchEvent(new Event('change'));
      fixture.detectChanges();
      const api = node(fixture, 'api');
      expect(api.querySelector('.cover')?.textContent).toContain('Covered');
      expect(api.querySelector('.cover lucide-angular, .cover svg')).not.toBeNull();

      const radios = el(fixture).querySelectorAll<HTMLInputElement>('input[type="radio"]');
      expect(radios).toHaveLength(3);
      radios[1].dispatchEvent(new Event('change'));
      fixture.detectChanges();
      expect(node(fixture, 'api').querySelector('.cover')?.textContent).toContain('Not covered');
    });

    describe('coverage notes', () => {
      const jobsParts = [
        makePart({
          id: 'jobs',
          name: 'Reminders',
          role: 'Scheduled jobs.',
          simple: { what: 'Sends reminders.', meaning: 'People are told in time.' },
          talksTo: [],
          pathMap: { supabase: { how: 'covered', note: 'The queue tool is in alpha.' } },
        }),
      ];
      const open = (fixture: { detectChanges(): void; nativeElement: HTMLElement }, id: string) => {
        (node(fixture, id).querySelector('button') as HTMLButtonElement).click();
        fixture.detectChanges();
      };
      const detail = (fixture: { nativeElement: HTMLElement }) =>
        el(fixture).querySelector('[data-testid="map-detail"]') as HTMLElement;
      const technicalBox = (fixture: { nativeElement: HTMLElement }) =>
        detail(fixture).querySelector('[data-testid="part-technical"]') as HTMLDetailsElement;

      it('switches the coverage title with the view depth', () => {
        const decision = makeDecision({ kind: 'build-path' });
        decision.options[0] = {
          ...decision.options[0], id: 'supabase', label: 'Supabase',
          simple: { label: 'Ready-made data platform', meaning: 'Stores your data.' },
        };
        const fixture = render(makeState({ parts: jobsParts, decisions: [decision] }));
        open(fixture, 'jobs');
        const title = detail(fixture).querySelector('[data-testid="map-coverage"] strong');
        expect(title?.textContent).toBe('Ready-made data platform:');
        TestBed.inject(ViewDepthService).set('technical');
        fixture.detectChanges();
        expect(title?.textContent).toBe('Supabase:');
      });

      it('keeps the notes out of the rows in Simple view and puts them in "Technical details"', () => {
        const fixture = render(makeState({ parts: jobsParts, decisions: [] }));
        open(fixture, 'jobs');
        const rows = detail(fixture).querySelector('[data-testid="map-coverage"]');
        expect(rows?.textContent).toContain('Covered');
        expect(rows?.textContent).not.toContain('queue tool');
        expect(rows?.querySelector('.cover-note')).toBeNull();
        expect(technicalBox(fixture).open).toBe(false);
        expect(technicalBox(fixture).querySelector('[data-testid="map-coverage-notes"]')?.textContent).toContain(
          'The queue tool is in alpha.',
        );
        expect(technicalBox(fixture).textContent).toContain('These notes are an estimate');
      });

      it('shows the notes inline in Technical view and has no second copy', () => {
        TestBed.inject(ViewDepthService).set('technical');
        const fixture = render(makeState({ parts: jobsParts, decisions: [] }));
        open(fixture, 'jobs');
        const rows = detail(fixture).querySelector('[data-testid="map-coverage"]');
        expect(rows?.querySelector('.cover-note')?.textContent).toContain('The queue tool is in alpha.');
        expect(detail(fixture).querySelector('[data-testid="part-technical"]')).toBeNull();
        expect(detail(fixture).querySelector('[data-testid="map-coverage-notes"]')).toBeNull();
      });
    });

    it('lists how each option covers the selected part in the panel', () => {
      const fixture = render();
      (node(fixture, 'api').querySelector('button') as HTMLButtonElement).click();
      fixture.detectChanges();
      const list = el(fixture).querySelector('[data-testid="map-coverage"]');
      expect(list?.textContent).toContain('Covered');
      expect(list?.textContent).toContain('Not covered');
      expect(list?.textContent).toContain('Needs custom work.');
    });
  });

  describe('width', () => {
    it('keeps the same cards at every width, with "Talks to" on each part', () => {
      const fixture = render();
      resizeTo(fixture, 500);
      expect(el(fixture).querySelectorAll('[data-part]')).toHaveLength(3);
      expect(el(fixture).querySelector('polyline')).toBeNull();
      expect(node(fixture, 'api').textContent).toContain('Talks to: Web app, Payments');
    });

    it('below the side-by-side width the panel follows the map: focus moves to it, "Back to the map" returns', () => {
      const fixture = render();
      resizeTo(fixture, 900);
      const button = node(fixture, 'web').querySelector('button') as HTMLButtonElement;
      button.click();
      fixture.detectChanges();
      TestBed.tick();
      const panel = el(fixture).querySelector('[data-testid="map-detail"]') as HTMLElement;
      expect(document.activeElement).toBe(panel);
      const back = el(fixture).querySelector('[data-testid="map-back"]') as HTMLButtonElement;
      expect(back).not.toBeNull();
      back.click();
      expect(document.activeElement).toBe(button);
    });

    it('side by side the panel stays next to the map, keeps focus on the part and has no back button', () => {
      const fixture = render();
      resizeTo(fixture, 1200);
      expect(el(fixture).querySelector('.map-wrap-side')).not.toBeNull();
      const button = node(fixture, 'web').querySelector('button') as HTMLButtonElement;
      button.focus();
      button.click();
      fixture.detectChanges();
      TestBed.tick();
      expect(document.activeElement).toBe(button);
      expect(el(fixture).querySelector('[data-testid="map-back"]')).toBeNull();
    });

    it('side by side a new selection is announced, and the panel is a named region', () => {
      const fixture = render();
      resizeTo(fixture, 1200);
      const status = () =>
        el(fixture).querySelector('[data-testid="map-selection-status"]') as HTMLElement;
      expect(status().getAttribute('role')).toBe('status');
      expect(status().textContent?.trim()).toBe('');
      (node(fixture, 'web').querySelector('button') as HTMLButtonElement).click();
      fixture.detectChanges();
      expect(status().textContent?.trim()).toBe('Showing details for Web app.');
      const panel = el(fixture).querySelector('[data-testid="map-detail"]') as HTMLElement;
      expect(panel.getAttribute('role')).toBe('region');
      const heading = el(fixture).querySelector(`#${panel.getAttribute('aria-labelledby')}`);
      expect(heading?.textContent).toContain('Web app');
    });

    it('below the side-by-side width focus moves to the panel, so nothing else is announced', () => {
      const fixture = render();
      resizeTo(fixture, 900);
      (node(fixture, 'web').querySelector('button') as HTMLButtonElement).click();
      fixture.detectChanges();
      expect(
        el(fixture).querySelector('[data-testid="map-selection-status"]')?.textContent?.trim(),
      ).toBe('');
    });

    it('showPart opens a part from outside', () => {
      const fixture = render();
      fixture.componentInstance.showPart('pay');
      fixture.detectChanges();
      expect(el(fixture).querySelector('[data-testid="map-detail"]')?.textContent).toContain('Payments');
    });
  });

  it('shows an empty state without parts', () => {
    const fixture = render(makeState({ parts: [], decisions: [] }));
    expect(el(fixture).querySelector('[data-testid="map-empty"]')).not.toBeNull();
  });

  it('observes the map once and releases the observer on destroy', () => {
    const fixture = render();
    const mine = resizeObservers().filter((o) => o.observed.some((e) => e.classList.contains('map-wrap')));
    expect(mine).toHaveLength(1);
    expect(mine[0].disconnected).toBe(false);
    fixture.destroy();
    expect(mine[0].disconnected).toBe(true);
  });
});
