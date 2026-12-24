import { TestBed } from '@angular/core/testing';
import { ComposerRestoreService } from '@ptah-extension/chat';
import type { ProjectState } from '@ptah-extension/shared';
import { emptyOutboxRecord } from '../state/apply-outbox';
import {
  CREATE_GATE_SENTENCE,
  CreateGateComponent,
} from './create-gate.component';
import {
  confirmedRecord,
  makeDecision,
  makeState,
  STATE_ID,
  viewOf,
} from './section-test-data';

const TAB = 'tab-1';

function render(
  state: ProjectState,
  confirmations: Record<string, string> = {},
) {
  const fixture = TestBed.createComponent(CreateGateComponent);
  fixture.componentRef.setInput(
    'view',
    viewOf(state, confirmedRecord(state, confirmations)),
  );
  fixture.componentRef.setInput('tabId', TAB);
  fixture.detectChanges();
  const filled = jest.fn();
  const blocker = jest.fn();
  fixture.componentInstance.composerFilled.subscribe(filled);
  fixture.componentInstance.blockerRequested.subscribe(blocker);
  const root = fixture.nativeElement as HTMLElement;
  return {
    fixture,
    root,
    filled,
    blocker,
    button: root.querySelector(
      '[data-testid="gate-create"]',
    ) as HTMLButtonElement | null,
  };
}

const decided = makeDecision({ status: 'decided', answer: 'sso' });

describe('CreateGateComponent', () => {
  describe('costly means expensive or costly after launch (isCostlyDecision)', () => {
    const lateCostly = makeDecision({
      id: 'payouts',
      title: 'How does money reach creators?',
      expensive: false,
      expensiveAfter: 'first-users',
    });

    it('lists a decision with expensiveAfter as a blocker while it is open', () => {
      const { button, root } = render(makeState({ decisions: [lateCostly] }));
      expect(button?.getAttribute('aria-disabled')).toBe('true');
      expect(
        root.querySelector('[data-check="decision-payouts"]')?.textContent,
      ).toContain('Blocks create');
    });

    it('blocks a decided expensiveAfter decision until the user confirmed the same option', () => {
      const done = { ...lateCostly, status: 'decided' as const, answer: 'sso' };
      const unconfirmed = render(makeState({ decisions: [done] }));
      expect(unconfirmed.button?.getAttribute('aria-disabled')).toBe('true');
      expect(
        unconfirmed.root.querySelector('[data-check="decision-payouts"]')
          ?.textContent,
      ).toContain('Recorded by Ptah');
      const confirmed = render(makeState({ decisions: [done] }), {
        payouts: 'sso',
      });
      expect(confirmed.button?.getAttribute('aria-disabled')).toBe('false');
    });

    it('does not count a plain decision as a blocker', () => {
      const plain = makeDecision({
        id: 'color',
        title: 'Which color?',
        expensive: false,
      });
      const { button, root } = render(makeState({ decisions: [plain] }));
      expect(button?.getAttribute('aria-disabled')).toBe('false');
      expect(root.querySelector('[data-check="decision-color"]')).toBeNull();
      expect(
        root.querySelector('[data-testid="gate-other-open"]'),
      ).not.toBeNull();
    });
  });

  it('blocks while the brief is not confirmed', () => {
    const { button, root } = render(
      makeState({
        decisions: [decided],
        gate: { briefConfirmed: false, created: false },
      }),
      { auth: 'sso' },
    );
    expect(button?.getAttribute('aria-disabled')).toBe('true');
    expect(
      root.querySelector('[data-check="brief"]')?.hasAttribute('data-done'),
    ).toBe(false);
  });

  it('words a costly decision as a short question, not the title with "decided" glued on', () => {
    const { root } = render(makeState());
    const label = root
      .querySelector('[data-check="decision-auth"] .check-label')
      ?.textContent?.trim();
    expect(label).toBe('Decide: How do people sign in?');
  });

  it('blocks a blueprint project that has no build-path decision', () => {
    const { button, root } = render(
      makeState({
        decisions: [decided],
        blueprint: { id: 'community', version: '1.0.0', status: 'draft' },
      }),
      { auth: 'sso' },
    );
    expect(button?.getAttribute('aria-disabled')).toBe('true');
    expect(
      root.querySelector('[data-check="build-path"]')?.textContent,
    ).toContain('Blocks create');
  });

  it('blocks while a costly decision is not decided', () => {
    const { button, root } = render(makeState());
    expect(button?.getAttribute('aria-disabled')).toBe('true');
    expect(
      root.querySelector('[data-check="decision-auth"]')?.textContent,
    ).toContain('Blocks create');
  });

  it('blocks a decided costly decision the user did not confirm', () => {
    const { button, root } = render(makeState({ decisions: [decided] }));
    expect(button?.getAttribute('aria-disabled')).toBe('true');
    expect(
      root.querySelector('[data-check="decision-auth"]')?.textContent,
    ).toContain('Recorded by Ptah. Confirm it is your choice');
  });

  it('blocks when the user confirmed another option', () => {
    const { button } = render(makeState({ decisions: [decided] }), {
      auth: 'pw',
    });
    expect(button?.getAttribute('aria-disabled')).toBe('true');
  });

  it('is enabled when the brief and every costly decision are confirmed', () => {
    const { button, root } = render(makeState({ decisions: [decided] }), {
      auth: 'sso',
    });
    expect(button?.getAttribute('aria-disabled')).toBe('false');
    expect(root.querySelectorAll('[data-done]')).toHaveLength(2);
  });

  it('notes other open decisions as recorded open, not blocking', () => {
    const cheap = makeDecision({
      id: 'theme',
      title: 'Which theme?',
      expensive: false,
    });
    const { button, root } = render(
      makeState({ decisions: [decided, cheap] }),
      { auth: 'sso' },
    );
    expect(button?.getAttribute('aria-disabled')).toBe('false');
    expect(
      root.querySelector('[data-testid="gate-other-open"]')?.textContent,
    ).toContain('1 other decision stays open');
  });

  it('shows "Project created" and no button once created', () => {
    const { root, button } = render(
      makeState({
        decisions: [decided],
        gate: { briefConfirmed: true, created: true },
      }),
      { auth: 'sso' },
    );
    expect(button).toBeNull();
    expect(
      root.querySelector('[data-testid="gate-created"]')?.textContent,
    ).toContain('Project created');
  });

  it('pressing the disabled button focuses the first blocker and puts nothing in the chat box', () => {
    const composer = TestBed.inject(ComposerRestoreService);
    const { fixture, root, button, filled, blocker } = render(makeState());
    document.body.appendChild(root);
    button?.click();
    fixture.detectChanges();
    expect(document.activeElement).toBe(
      root.querySelector('[data-check="decision-auth"]'),
    );
    expect(blocker).toHaveBeenCalledWith({
      kind: 'decision',
      decisionId: 'auth',
    });
    expect(composer.pendingFor(TAB)).toBeNull();
    expect(filled).not.toHaveBeenCalled();
    root.remove();
  });

  it('reports the brief as the first blocker when it is not confirmed', () => {
    const { button, blocker } = render(
      makeState({
        decisions: [decided],
        gate: { briefConfirmed: false, created: false },
      }),
      { auth: 'sso' },
    );
    button?.click();
    expect(blocker).toHaveBeenCalledWith({ kind: 'brief' });
  });

  it('reports the build-path check as its own blocker, not as a decision id', () => {
    const { button, blocker } = render(
      makeState({
        decisions: [decided],
        blueprint: { id: 'community', version: '1.0.0', status: 'draft' },
      }),
      { auth: 'sso' },
    );
    button?.click();
    expect(blocker).toHaveBeenCalledTimes(1);
    expect(blocker).toHaveBeenCalledWith({ kind: 'build-path' });
  });

  it('reports the real id of a costly decision, whatever its spelling', () => {
    const { button, blocker } = render(
      makeState({
        decisions: [makeDecision({ id: 'decision-auth', title: 'Auth?' })],
      }),
    );
    button?.click();
    expect(blocker).toHaveBeenCalledWith({
      kind: 'decision',
      decisionId: 'decision-auth',
    });
  });

  it('pressing the enabled button restores the fixed sentence once and never sends', () => {
    // The gate gets a composer double that records every member it touches and
    // throws on anything that sends. `Object.keys` cannot see prototype methods,
    // so the prototype chain is checked too.
    const real = new ComposerRestoreService();
    const sends = (name: string) => /^(send|submit|post)/i.test(name);
    const touched: string[] = [];
    const composer = new Proxy(real, {
      get(target, prop, receiver) {
        if (typeof prop === 'string') {
          touched.push(prop);
          if (sends(prop)) throw new Error(`composer.${prop} must not be used`);
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    TestBed.overrideProvider(ComposerRestoreService, { useValue: composer });
    const members = new Set<string>();
    for (
      let proto: object | null = Object.getPrototypeOf(real);
      proto && proto !== Object.prototype;
      proto = Object.getPrototypeOf(proto)
    ) {
      Object.getOwnPropertyNames(proto).forEach((name) => members.add(name));
    }
    expect([...members].filter(sends)).toEqual([]);
    const restore = jest.spyOn(composer, 'restore');
    const { fixture, root, button, filled } = render(
      makeState({ decisions: [decided] }),
      { auth: 'sso' },
    );
    button?.click();
    button?.click();
    fixture.detectChanges();
    expect(restore).toHaveBeenCalledTimes(1);
    expect(restore).toHaveBeenCalledWith(TAB, [CREATE_GATE_SENTENCE]);
    expect(composer.pendingFor(TAB)).toBe(CREATE_GATE_SENTENCE);
    expect(filled).toHaveBeenCalledTimes(2);
    expect(
      root.querySelector('[data-testid="gate-status"]')?.textContent,
    ).toContain('Nothing was sent');
    expect(touched).toContain('restore');
    expect(touched.filter(sends)).toEqual([]);
  });

  it('forgets "Put in your chat box" when the gate changes after the press', () => {
    const { fixture, root, button } = render(
      makeState({ decisions: [decided] }),
      { auth: 'sso' },
    );
    const status = () =>
      root.querySelector('[data-testid="gate-status"]')?.textContent ?? '';
    button?.click();
    fixture.detectChanges();
    expect(status()).toContain('Nothing was sent');
    // The user changed their mind: the decision is open again, the gate blocks.
    fixture.componentRef.setInput(
      'view',
      viewOf(makeState({ decisions: [makeDecision()] }), {
        ...emptyOutboxRecord(STATE_ID),
      }),
    );
    fixture.detectChanges();
    expect(status().trim()).toBe('');
    // Ready again: the old press does not come back.
    fixture.componentRef.setInput(
      'view',
      viewOf(
        makeState({ decisions: [decided] }),
        confirmedRecord(makeState({ decisions: [decided] }), { auth: 'sso' }),
      ),
    );
    fixture.detectChanges();
    expect(status().trim()).toBe('');
  });

  it('does not count a decision the user put on hold as one that stays open', () => {
    const plain = makeDecision({
      id: 'color',
      title: 'Which color?',
      expensive: false,
    });
    const state = makeState({ decisions: [plain] });
    const open = render(state);
    expect(
      open.root.querySelector('[data-testid="gate-other-open"]'),
    ).not.toBeNull();
    const onHold = TestBed.createComponent(CreateGateComponent);
    onHold.componentRef.setInput(
      'view',
      viewOf(state, { ...emptyOutboxRecord(STATE_ID), deferred: ['color'] }),
    );
    onHold.componentRef.setInput('tabId', TAB);
    onHold.detectChanges();
    expect(
      (onHold.nativeElement as HTMLElement).querySelector(
        '[data-testid="gate-other-open"]',
      ),
    ).toBeNull();
  });

  it('gives two instances distinct heading and description ids', () => {
    const first = render(makeState());
    const second = render(makeState());
    const h1 = first.root.querySelector('h2') as HTMLElement;
    const h2 = second.root.querySelector('h2') as HTMLElement;
    expect(h1.id).toBeTruthy();
    expect(h2.id).toBeTruthy();
    expect(h1.id).not.toBe(h2.id);
    expect(first.root.querySelector('section')?.getAttribute('aria-labelledby')).toBe(h1.id);
    expect(second.root.querySelector('section')?.getAttribute('aria-labelledby')).toBe(h2.id);

    const w1 = first.root.querySelector('[data-testid="gate-why"]') as HTMLElement;
    const w2 = second.root.querySelector('[data-testid="gate-why"]') as HTMLElement;
    expect(w1.id).not.toBe(w2.id);
    expect(first.button?.getAttribute('aria-describedby')).toBe(w1.id);
    expect(second.button?.getAttribute('aria-describedby')).toBe(w2.id);
  });
});
