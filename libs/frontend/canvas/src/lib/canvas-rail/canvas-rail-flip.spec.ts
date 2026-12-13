import { CanvasRailFlip, visualOpacity } from './canvas-rail-flip';
import { RAIL_HAND_MOTION } from './canvas-rail-motion';

describe('visualOpacity', () => {
  it('keeps 0 from a fade that just started, and falls back to 1 only for no value', () => {
    // One element per case: jsdom caches an element's computed style.
    const withOpacity = (value: string): HTMLElement => {
      const element = document.createElement('div');
      element.style.opacity = value;
      return element;
    };
    expect(visualOpacity(withOpacity('0'))).toBe(0);
    expect(visualOpacity(withOpacity('0.4'))).toBeCloseTo(0.4);
    expect(visualOpacity(withOpacity(''))).toBe(1);
  });
});

/** jsdom lays nothing out: give an element one client rect, as a rendered box has. */
function rendered<T extends HTMLElement>(element: T, top = 0): T {
  Object.defineProperty(element, 'getClientRects', { value: () => ({ length: 1 }) });
  element.getBoundingClientRect = () => ({ top, height: 0 }) as DOMRect;
  return element;
}

function card(tabId: string, top = 0): HTMLLIElement {
  const element = rendered(document.createElement('li'), top);
  element.dataset['railCard'] = '';
  element.dataset['tabId'] = tabId;
  return element;
}

function animationMock(): Animation {
  const animation = {} as Animation;
  animation.cancel = () => queueMicrotask(() => animation.oncancel?.({} as AnimationPlaybackEvent));
  return animation;
}

describe('CanvasRailFlip', () => {
  it('carries the card with the largest delta and delays displaced cards and headers', () => {
    const container = document.createElement('div');
    const short = card('short');
    const long = card('long');
    const header = rendered(document.createElement('h2'));
    container.append(short, long, header);
    const calls: Array<{ element: Element; frames: Keyframe[]; options: KeyframeAnimationOptions }> = [];
    const original = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      calls.push({ element: this, frames: frames as Keyframe[], options: options as KeyframeAnimationOptions });
      return animationMock();
    };
    try {
      const flip = new CanvasRailFlip(container);
      flip.play([
        { element: short, key: 'card:test', delta: 20, kind: 'moved', opacity: 1 },
        { element: long, key: 'card:test', delta: -80, kind: 'moved', opacity: 0.4 },
        { element: header, key: 'group:test', delta: 35, kind: 'moved', opacity: 1 },
      ]);
      expect(long.classList.contains('rail-card-carried')).toBe(true);
      expect(long.style.willChange).toBe('transform');
      expect(short.classList.contains('rail-card-carried')).toBe(false);
      expect(Number(calls[1].options.duration)).toBeGreaterThan(Number(calls[0].options.duration));
      expect(calls[0].options).toMatchObject({ delay: RAIL_HAND_MOTION.displacedDelayMs, fill: 'backwards' });
      expect(calls[3].options).toMatchObject({ delay: RAIL_HAND_MOTION.displacedDelayMs, fill: 'backwards' });
      expect(calls[1].frames.map((frame) => frame.offset)).toEqual([0, 0.15, 0.82, 0.9, 1]);
      expect(calls[1].frames[0]['opacity']).toBe(0.4);
      expect(calls[1].frames[0]['easing']).toBe(RAIL_HAND_MOTION.travelEasing);
      expect(calls[1].frames[2]['easing']).toBe(RAIL_HAND_MOTION.overshootEasing);
      expect(calls[1].frames[3]['easing']).toBe(RAIL_HAND_MOTION.settleEasing);
      expect(calls[2].options).toMatchObject({ pseudoElement: '::after', duration: calls[1].options.duration, fill: 'both' });
      expect(calls[2].frames.map((frame) => frame['opacity'])).toEqual([0, 1, 1, 0]);
      flip.cancel();
    } finally {
      Element.prototype.animate = original;
    }
  });

  it('drops fresh cards in and only fades them under reduced motion', () => {
    const element = card('fresh');
    const container = document.createElement('div');
    container.append(element);
    const calls: Array<{ frames: Keyframe[]; options: KeyframeAnimationOptions }> = [];
    const originalAnimate = Element.prototype.animate;
    const originalMatchMedia = window.matchMedia;
    Element.prototype.animate = function (frames, options) {
      calls.push({ frames: frames as Keyframe[], options: options as KeyframeAnimationOptions });
      return animationMock();
    };
    try {
      const flip = new CanvasRailFlip(container);
      flip.play([{ element, key: 'card:test', delta: 0, kind: 'inserted', opacity: 0.3 }]);
      expect(calls[0].frames[0]).toMatchObject({ transform: 'translateY(-12px) scale(0.97)', opacity: 0.3 });
      expect(calls[0].options.duration).toBe(RAIL_HAND_MOTION.freshMs);
      flip.cancel();
      Object.defineProperty(window, 'matchMedia', { value: () => ({ matches: true }), configurable: true });
      flip.play([{ element, key: 'card:test', delta: 0, kind: 'inserted', opacity: 0.3 }, { element, key: 'card:test', delta: 20, kind: 'moved', opacity: 1 }]);
      expect(calls).toHaveLength(2);
      expect(calls[1].frames).toEqual([{ opacity: 0.3 }, { opacity: 1 }]);
      expect(calls[1].options.duration).toBe(RAIL_HAND_MOTION.reducedFreshMs);
      flip.cancel();
    } finally {
      Element.prototype.animate = originalAnimate;
      Object.defineProperty(window, 'matchMedia', { value: originalMatchMedia, configurable: true });
    }
  });

  it.each(['finish', 'cancel'] as const)('cleans lifted state on %s', (event) => {
    const element = card('lift');
    const animation = animationMock();
    const original = Element.prototype.animate;
    const shadow = animationMock();
    Element.prototype.animate = (_frames, options) => (options as KeyframeAnimationOptions).pseudoElement ? shadow : animation;
    try {
      const flip = new CanvasRailFlip(document.createElement('div'));
      flip.play([{ element, key: 'card:test', delta: 40, kind: 'moved', opacity: 1 }]);
      expect(element.classList.contains('rail-card-carried')).toBe(true);
      if (event === 'finish') animation.onfinish?.({} as AnimationPlaybackEvent);
      else animation.oncancel?.({} as AnimationPlaybackEvent);
      expect(element.classList.contains('rail-card-carried')).toBe(false);
      expect(element.style.willChange).toBe('');
      expect(element.style.zIndex).toBe('');
    } finally {
      Element.prototype.animate = original;
    }
  });
  it('matches a recreated card by tab id and slides by its on-screen delta', () => {
    const container = document.createElement('div');
    const firstCard = card('session-1', 140);
    container.append(firstCard);
    const flip = new CanvasRailFlip(container);
    const first = flip.capture();

    // A clamped or anchored scroll between capture and measure is part of
    // the on-screen move, so the delta is in viewport space.
    const replacement = card('session-1', 180);
    firstCard.replaceWith(replacement);

    expect(first.get('card:session-1')).toEqual({ top: 140, opacity: 1, scale: 1 });
    expect(flip.measure(first)).toEqual([
      { element: replacement, key: 'card:session-1', delta: -40, kind: 'moved', opacity: 1, scale: 1 },
    ]);
  });

  it('cancels both running animations and ignores a late old cancel event', async () => {
    const container = document.createElement('div');
    const element = card('session-1', 0);
    container.append(element);
    const animations: Animation[] = [];
    const original = Element.prototype.animate;
    Element.prototype.animate = () => {
      const animation = animationMock();
      animations.push(animation);
      return animation;
    };
    try {
      const flip = new CanvasRailFlip(container);
      flip.play([{ element, key: 'card:test', delta: 30, kind: 'moved', opacity: 1 }]);
      flip.play([{ element, key: 'card:test', delta: 10, kind: 'moved', opacity: 1 }]);
      expect(animations).toHaveLength(4);
      await Promise.resolve(); // old main oncancel arrives after the new lift starts
      expect(element.classList.contains('rail-card-carried')).toBe(true);
      expect(element.style.zIndex).toBe('1');
      flip.cancel();
      await Promise.resolve();
      expect(element.classList.contains('rail-card-carried')).toBe(false);
    } finally {
      Element.prototype.animate = original;
    }
  });

  it('resumes a scaled mid-lift card at the same visual top and size', () => {
    const container = document.createElement('div');
    const element = card('lifted');
    container.append(element);
    let top = 200;
    let scale = 1.03;
    element.getBoundingClientRect = () => ({ top, height: 100 }) as DOMRect;
    const originalStyle = window.getComputedStyle;
    const originalAnimate = Element.prototype.animate;
    const calls: Keyframe[][] = [];
    window.getComputedStyle = ((target: Element) => {
      const style = originalStyle(target);
      return { ...style, opacity: '1', transform: `matrix(${scale}, 0, 0, ${scale}, 0, 0)` } as CSSStyleDeclaration;
    }) as typeof getComputedStyle;
    Element.prototype.animate = (frames) => { calls.push(frames as Keyframe[]); return animationMock(); };
    try {
      const flip = new CanvasRailFlip(container);
      flip.play([{ element, key: 'card:test', delta: 40, kind: 'moved', opacity: 1 }]);
      const snapshot = flip.capture();
      expect(snapshot.get('card:lifted')).toEqual({ top: 200, opacity: 1, scale: 1.03 });
      scale = 1;
      top = 240;
      const [move] = flip.measure(snapshot);
      expect(move.delta).toBeCloseTo(-38.5); // -40 minus centered scale's -1.5px top shift
      flip.play([move]);
      expect(calls[2][0]['transform']).toBe('translateY(-38.5px) scale(1.03)');
      expect(calls[2][1]['transform']).toBe('translateY(-38.5px) scale(1.03)');
      flip.cancel();
    } finally {
      window.getComputedStyle = originalStyle;
      Element.prototype.animate = originalAnimate;
    }
  });

  it('marks new cards for entry and tolerates browsers without animate', () => {
    const container = document.createElement('div');
    container.append(card('new'));
    const flip = new CanvasRailFlip(container);
    const moves = flip.measure(new Map());
    expect(moves[0].kind).toBe('inserted');
    expect(() => flip.play(moves)).not.toThrow();
  });

  it('captures hidden identity and skips its geometry until a fold opens', () => {
    const container = document.createElement('div');
    const hidden = document.createElement('li');
    hidden.dataset['railCard'] = '';
    hidden.dataset['tabId'] = 'folded';
    // No mock: jsdom, like display: none, returns an empty rect list.
    container.append(hidden);
    const flip = new CanvasRailFlip(container);
    const first = flip.capture();
    expect(first.get('card:folded')).toMatchObject({ hidden: true });
    expect(flip.measure(first)).toEqual([]);
    rendered(hidden, 80);
    expect(flip.measure(first)).toEqual([
      { element: hidden, key: 'card:folded', delta: 0, kind: 'revealed', opacity: 0, scale: 1 },
    ]);
  });

  it('animates only a section header, never a button nested in a card', () => {
    const container = document.createElement('div');
    const section = document.createElement('section');
    section.dataset['railGroup'] = 'running';
    const list = document.createElement('ul');
    const item = card('session-1');
    item.append(rendered(document.createElement('button')));
    list.append(item);
    section.append(list);
    container.append(section);
    const flip = new CanvasRailFlip(container);

    expect([...flip.capture().keys()]).toEqual(['card:session-1']);

    const header = rendered(document.createElement('h2'));
    section.prepend(header);
    const moves = flip.measure(new Map());
    expect(moves.map((move) => move.element)).toEqual([item, header]);
  });
});

function treeBlock(id: string, top = 0): HTMLElement {
  const element = rendered(document.createElement('li'), top);
  element.dataset['railTreeBlock'] = '';
  element.dataset['rootId'] = id;
  return element;
}

function statusGroup(key: string): HTMLElement {
  const section = document.createElement('section');
  section.dataset['railGroup'] = key;
  return section;
}

describe('CanvasRailFlip tree blocks', () => {
  const calls: Array<{ element: Element; frames: Keyframe[]; options: KeyframeAnimationOptions }> = [];
  let originalAnimate: typeof Element.prototype.animate;
  let matchMediaDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    calls.length = 0;
    originalAnimate = Element.prototype.animate;
    matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia');
    Object.defineProperty(window, 'matchMedia', { value: () => ({ matches: false }), configurable: true });
    Element.prototype.animate = function (frames, options) {
      calls.push({ element: this, frames: frames as Keyframe[], options: options as KeyframeAnimationOptions });
      return animationMock();
    };
  });

  afterEach(() => {
    Element.prototype.animate = originalAnimate;
    if (matchMediaDescriptor) Object.defineProperty(window, 'matchMedia', matchMediaDescriptor);
    else Reflect.deleteProperty(window, 'matchMedia');
  });

  it('measures a promoted child from its old card position and carries its new block', () => {
    const container = document.createElement('div');
    const parent = treeBlock('parent', 0);
    const child = card('child', 70);
    parent.append(child);
    container.append(parent);
    const flip = new CanvasRailFlip(container);
    const first = flip.capture();
    const promoted = treeBlock('child', 140);
    const rootCard = card('child', 140);
    promoted.append(rootCard);
    container.append(promoted);
    child.remove();

    const moves = flip.measure(first);
    expect(moves.find((move) => move.key === 'tree:child')).toMatchObject({ kind: 'moved', delta: -70, opacity: 1 });
    flip.play(moves);
    expect(calls.map((call) => call.element)).toEqual([promoted, promoted]);
    expect(calls[0].frames[0]['transform']).toBe('translateY(-70px) scale(1)');
    flip.cancel();
  });

  it('carries the regrouped block over a larger displacement and suppresses nested moves and inserts', () => {
    const container = document.createElement('div');
    const waiting = statusGroup('waiting');
    const running = statusGroup('running');
    const stationary = treeBlock('stationary', 400);
    const sibling = treeBlock('sibling', 10);
    const root = treeBlock('family', 200);
    root.append(card('family', 200), card('first-child', 250), card('second-child', 300));
    const swapped = card('swapped', 500);
    stationary.append(card('stationary', 400), swapped);
    waiting.append(root, stationary);
    running.append(sibling);
    container.append(running, waiting);
    const flip = new CanvasRailFlip(container);
    const first = flip.capture();
    const movedRoot = treeBlock('family', 160);
    // The new child order can change in the same render as the regroup.
    const finalChildren = [card('second-child', 210), card('new', 260), card('first-child', 310)];
    movedRoot.append(card('family', 160), ...finalChildren);
    running.append(movedRoot);
    root.remove();
    sibling.getBoundingClientRect = () => ({ top: 120, height: 0 }) as DOMRect;
    swapped.getBoundingClientRect = () => ({ top: 450, height: 0 }) as DOMRect;

    flip.play(flip.measure(first));
    expect(movedRoot.classList.contains('rail-card-carried')).toBe(true);
    expect(sibling.classList.contains('rail-card-carried')).toBe(false);
    expect(calls.map((call) => call.element)).toEqual([sibling, movedRoot, movedRoot, swapped]);
    expect(calls[1].frames[0]['transform']).toBe('translateY(40px) scale(1)');
    expect([...movedRoot.querySelectorAll<HTMLElement>('[data-tab-id]')].map((item) => item.dataset['tabId']))
      .toEqual(['family', 'second-child', 'new', 'first-child']);
    flip.cancel();
  });

  it('animates an inserted block once and reveals a folded family instantly in reduced motion', () => {
    const container = document.createElement('div');
    const existing = treeBlock('existing', 50);
    existing.append(card('existing'), card('folded-child'));
    existing.hidden = true;
    container.append(existing);
    const flip = new CanvasRailFlip(container);
    const first = flip.capture();
    existing.hidden = false;
    const added = treeBlock('new', 100);
    added.append(card('new', 100), card('new-child', 150));
    container.append(added);
    const moves = flip.measure(first);
    expect(moves.find((move) => move.key === 'tree:existing')?.kind).toBe('revealed');
    expect(moves.find((move) => move.key === 'card:folded-child')?.kind).toBe('revealed');

    flip.play(moves);
    expect(calls.map((call) => call.element)).toEqual([existing, added]);
    expect(calls[1].options.duration).toBe(RAIL_HAND_MOTION.freshMs);
    flip.cancel();
    calls.length = 0;

    Object.defineProperty(window, 'matchMedia', { value: () => ({ matches: true }), configurable: true });
    flip.play(moves);
    expect(calls).toEqual([
      { element: added, frames: [{ opacity: 0 }, { opacity: 1 }], options: expect.objectContaining({ duration: 120 }) },
    ]);
    flip.cancel();
  });

  it('clears an interrupted carried tree when a fold hides it', async () => {
    const container = document.createElement('div');
    const block = treeBlock('parent', 40);
    block.append(card('child', 75));
    container.append(block);
    const flip = new CanvasRailFlip(container);
    flip.play([{ element: block, key: 'tree:parent', delta: 40, kind: 'moved', opacity: 1 }]);
    expect(block.classList.contains('rail-card-carried')).toBe(true);

    const first = flip.capture();
    block.hidden = true;
    flip.play(flip.measure(first));
    await Promise.resolve();
    expect(calls.map((call) => call.element)).toEqual([block, block]);
    expect(block.classList.contains('rail-card-carried')).toBe(false);
    expect(block.style.willChange).toBe('');
    expect(block.style.zIndex).toBe('');
  });
});
