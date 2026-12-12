import {
  focusRailRow,
  focusRailSelectButton,
  handleCanvasRailKeydown,
  handleMenuKeydown,
  handleRailTreeKeydown,
  railMoveKey,
  type CanvasRailKeyboardContext,
  type RailTreeKeyboardContext,
} from './canvas-rail-keyboard';

describe('handleCanvasRailKeydown', () => {
  const focus = jest.fn();
  const focusSelectButton = jest.fn();
  const ctx: CanvasRailKeyboardContext = {
    surfaceActive: true, orderedIds: ['a', 'b', 'c'], focusedId: 'b',
    focus, focusSelectButton, focusInnerButtons: true,
  };
  beforeEach(() => jest.clearAllMocks());

  function dispatch(target: HTMLElement, key: string, context = ctx): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    target.addEventListener('keydown', (e) => handleCanvasRailKeydown(e, context), { once: true });
    target.dispatchEvent(event);
    return event;
  }

  it('steps with wrap outside cards and returns on Escape without selecting', () => {
    const target = document.createElement('section');
    dispatch(target, 'ArrowRight', { ...ctx, focusedId: 'c' });
    expect(focus).toHaveBeenCalledWith('a');
    focus.mockClear();
    expect(dispatch(target, 'Escape').defaultPrevented).toBe(true);
    expect(focusSelectButton).toHaveBeenCalledWith('b');
    expect(focus).not.toHaveBeenCalled();
  });

  it('moves focus when the window keydown target is the document body', () => {
    const host = document.createElement('section');
    document.body.append(host);
    try {
      const event = dispatch(document.body, 'ArrowRight', { ...ctx, host });
      expect(event.defaultPrevented).toBe(true);
      expect(focus).toHaveBeenCalledWith('c');
      expect(focusSelectButton).toHaveBeenCalledWith('c');
    } finally {
      host.remove();
    }
  });

  it('leaves arrows outside the canvas and inside scrollable content alone', () => {
    const host = document.createElement('section');
    const inside = document.createElement('button');
    const outside = document.createElement('button');
    host.append(inside);
    document.body.append(host, outside);
    try {
      const context = { ...ctx, host };
      expect(dispatch(outside, 'ArrowRight', context).defaultPrevented).toBe(false);
      expect(focus).not.toHaveBeenCalled();

      const scroller = document.createElement('div');
      scroller.style.overflowX = 'auto';
      Object.defineProperty(scroller, 'scrollWidth', { value: 200 });
      Object.defineProperty(scroller, 'clientWidth', { value: 100 });
      scroller.append(inside);
      host.append(scroller);
      expect(dispatch(inside, 'ArrowRight', context).defaultPrevented).toBe(false);
      expect(focus).not.toHaveBeenCalled();
      host.append(inside);
      expect(dispatch(inside, 'ArrowRight', context).defaultPrevented).toBe(true);
      expect(focus).toHaveBeenCalledWith('c');
    } finally {
      host.remove();
      outside.remove();
    }
  });

  it('navigates from a vertically scrolling region with no horizontal overflow', () => {
    const host = document.createElement('section');
    const scroller = document.createElement('div');
    const inside = document.createElement('button');
    scroller.style.overflowY = 'auto';
    Object.defineProperty(scroller, 'scrollHeight', { value: 200 });
    Object.defineProperty(scroller, 'clientHeight', { value: 100 });
    scroller.append(inside);
    host.append(scroller);
    document.body.append(host);
    try {
      expect(dispatch(inside, 'ArrowRight', { ...ctx, host }).defaultPrevented).toBe(true);
      expect(focus).toHaveBeenCalledWith('c');
    } finally {
      host.remove();
    }
  });

  it('returns from an inner button and ignores inputs, menus and tablists', () => {
    const card = document.createElement('li'); card.dataset['railCard'] = ''; card.dataset['tabId'] = 'b';
    const inner = document.createElement('button'); card.append(inner);
    expect(dispatch(inner, 'Escape').defaultPrevented).toBe(true);
    expect(focusSelectButton).toHaveBeenCalledWith('b');
    focusSelectButton.mockClear();
    for (const target of ['input', '[role="menu"]', '[role="dialog"]', '[role="tablist"]']) {
      const el = target === 'input' ? document.createElement('input') : document.createElement('div');
      if (target !== 'input') el.setAttribute('role', target.slice(7, -2));
      dispatch(el, 'ArrowRight');
    }
    expect(focus).not.toHaveBeenCalled();
    const prevented = new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true });
    prevented.preventDefault();
    handleCanvasRailKeydown(prevented, ctx);
    expect(focus).not.toHaveBeenCalled();
  });
  it.each([
    ['ArrowUp', { altKey: true, shiftKey: true }, 'up'],
    ['ArrowDown', { altKey: true, shiftKey: true }, 'down'],
    ['ArrowUp', {}, null],
    ['ArrowDown', { shiftKey: true }, null],
    ['ArrowDown', { altKey: true }, null],
    ['ArrowUp', { altKey: true, shiftKey: true, ctrlKey: true }, null],
    ['ArrowUp', { altKey: true, shiftKey: true, metaKey: true }, null],
    ['Home', { altKey: true, shiftKey: true }, null],
  ] as const)('reads %s %o as a move of %s', (key, mods, expected) => {
    expect(railMoveKey(new KeyboardEvent('keydown', { key, ...mods }))).toBe(expected);
  });

  it('leaves in-card arrows to the card and never wraps from a tree row', () => {
    const row = document.createElement('li');
    const card = document.createElement('div');
    card.dataset['railCard'] = '';
    card.dataset['tabId'] = 'b';
    row.dataset['railRowId'] = 'b';
    row.append(card);
    for (const key of ['ArrowUp', 'ArrowDown', 'Home', 'End', 'ArrowRight', 'ArrowLeft', 'Escape']) {
      expect(dispatch(row, key).defaultPrevented).toBe(false);
      expect(dispatch(card, key).defaultPrevented).toBe(false);
    }
    row.removeAttribute('data-rail-row-id');
    expect(dispatch(card, 'ArrowDown').defaultPrevented).toBe(false);
    expect(focus).not.toHaveBeenCalled();
    expect(focusSelectButton).not.toHaveBeenCalled();
  });

  it('prefers the new focus callbacks and prevents Escape only on a successful restore', () => {
    const target = document.createElement('section');
    const focusRow = jest.fn();
    const focusEscapeTarget = jest.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);
    const context = { ...ctx, focusRow, focusEscapeTarget, focusedId: 'a' };
    expect(dispatch(target, 'ArrowLeft', context).defaultPrevented).toBe(true);
    expect(focus).toHaveBeenCalledWith('c');
    expect(focusRow).toHaveBeenCalledWith('c');
    expect(dispatch(target, 'Escape', context).defaultPrevented).toBe(true);
    expect(dispatch(target, 'Escape', context).defaultPrevented).toBe(false);
    expect(focusEscapeTarget).toHaveBeenCalledTimes(2);
    expect(focusSelectButton).not.toHaveBeenCalled();
  });
});

describe('handleRailTreeKeydown', () => {
  const rows = [
    { id: 'parent', parentId: null, expandable: true, expanded: true },
    { id: 'child', parentId: 'parent', expandable: false, expanded: false },
    { id: 'leaf', parentId: null, expandable: false, expanded: false },
  ];
  const focusRow = jest.fn();
  const setExpanded = jest.fn();
  const select = jest.fn();
  const move = jest.fn();
  const canMove = jest.fn(() => true);
  const ctx: RailTreeKeyboardContext = {
    surfaceActive: true, rows, collapsedRail: false, reorderable: true,
    canMove, focusRow, setExpanded, select, move,
    firstRowOfGroup: (group) => group === 'finished' ? 'leaf' : null,
  };

  const makeRow = (id: string) => {
    const row = document.createElement('li');
    row.dataset['railRowId'] = id;
    return row;
  };

  function press(target: Element | Text, key: string, context = ctx, modifiers: KeyboardEventInit = {}): boolean {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers });
    let owned: boolean | undefined;
    target.addEventListener('keydown', (e) => {
      owned = handleRailTreeKeydown(e as KeyboardEvent, context);
    }, { once: true });
    target.dispatchEvent(event);
    expect(owned).toBe(event.defaultPrevented);
    return event.defaultPrevented;
  }

  beforeEach(() => jest.clearAllMocks());

  it('enters only an open group on plain ArrowDown', () => {
    const toggle = document.createElement('button');
    toggle.dataset['railGroupToggle'] = 'finished';
    toggle.setAttribute('aria-expanded', 'true');
    expect(press(toggle, 'ArrowDown')).toBe(true);
    expect(focusRow).toHaveBeenCalledWith('leaf');
    expect(press(toggle, 'ArrowDown', ctx, { shiftKey: true })).toBe(false);
    toggle.setAttribute('aria-expanded', 'false');
    expect(press(toggle, 'ArrowDown')).toBe(false);
    expect(focusRow).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['parent', 'ArrowUp', 'parent'],
    ['child', 'ArrowDown', 'leaf'],
    ['leaf', 'ArrowDown', 'leaf'],
    ['leaf', 'ArrowUp', 'child'],
    ['leaf', 'Home', 'parent'],
    ['parent', 'End', 'leaf'],
  ])('moves from %s on %s to %s in visible order', (id, key, next) => {
    expect(press(makeRow(id), key)).toBe(true);
    expect(focusRow).toHaveBeenCalledWith(next);
  });

  it('expands a folded parent, enters its first child, and leaves Right on a leaf alone', () => {
    const parent = makeRow('parent');
    const folded = { ...ctx, rows: [{ ...rows[0], expanded: false }, rows[2]] };
    expect(press(parent, 'ArrowRight', folded)).toBe(true);
    expect(setExpanded).toHaveBeenCalledWith('parent', true, 'key');
    expect(focusRow).not.toHaveBeenCalled();
    expect(press(parent, 'ArrowRight')).toBe(true);
    expect(focusRow).toHaveBeenCalledWith('child');
    expect(press(makeRow('leaf'), 'ArrowRight')).toBe(false);
  });

  it('collapses an expanded parent, returns a child to its parent, and leaves Left on a folded parent alone', () => {
    const parent = makeRow('parent');
    expect(press(parent, 'ArrowLeft')).toBe(true);
    expect(setExpanded).toHaveBeenCalledWith('parent', false, 'key');
    expect(press(makeRow('child'), 'ArrowLeft')).toBe(true);
    expect(focusRow).toHaveBeenCalledWith('parent');
    expect(press(parent, 'ArrowLeft', { ...ctx, rows: [{ ...rows[0], expanded: false }] })).toBe(false);
  });

  it('uses complete order and keeps the parent fold unchanged in the 56 px rail', () => {
    const compact = { ...ctx, collapsedRail: true, rows: [{ ...rows[0], expanded: false }, rows[1], rows[2]] };
    const parent = makeRow('parent');
    const child = makeRow('child');
    const dot = document.createElement('button');
    parent.append(dot);
    expect(press(dot, 'ArrowDown', compact)).toBe(true);
    expect(press(child, 'ArrowUp', compact)).toBe(true);
    expect(press(parent, 'ArrowRight', compact)).toBe(true);
    expect(press(parent, 'ArrowLeft', compact)).toBe(false);
    expect(press(child, 'ArrowLeft', compact)).toBe(true);
    expect(focusRow.mock.calls).toEqual([['child'], ['parent'], ['child'], ['parent']]);
    expect(setExpanded).not.toHaveBeenCalled();
  });

  it.each(['Enter', ' '])('selects only the originating row on %s without folding', (key) => {
    const parent = makeRow('parent');
    const child = makeRow('child');
    parent.append(child);
    expect(press(child, key)).toBe(true);
    expect(select.mock.calls).toEqual([['child']]);
    expect(setExpanded).not.toHaveBeenCalled();
  });

  it('returns from an inner button to its closest row and navigates relative to that row', () => {
    const parent = makeRow('parent');
    const child = makeRow('child');
    const button = document.createElement('button');
    parent.append(child);
    child.append(button);
    for (const key of ['Escape', 'ArrowDown', 'ArrowUp', 'Home', 'End']) expect(press(button, key)).toBe(true);
    expect(focusRow.mock.calls).toEqual([['child'], ['leaf'], ['parent'], ['parent'], ['leaf']]);
    for (const key of ['ArrowLeft', 'ArrowRight', 'Enter', ' ']) expect(press(button, key)).toBe(false);
    expect(press(button, 'ArrowDown', ctx, { altKey: true, shiftKey: true })).toBe(false);
    expect(press(button, 'Home', ctx, { shiftKey: true })).toBe(false);
    expect(setExpanded).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
    expect(move).not.toHaveBeenCalled();
  });

  it('owns the exact move chord and stays silent in Recent and at a Manual boundary', () => {
    const row = makeRow('child');
    const chord = { altKey: true, shiftKey: true };
    expect(press(row, 'ArrowUp', ctx, chord)).toBe(true);
    expect(move.mock.calls).toEqual([['child', -1]]);
    expect(canMove.mock.calls).toEqual([['child', -1]]);

    const blocked = jest.fn(() => false);
    expect(press(row, 'ArrowDown', { ...ctx, canMove: blocked }, chord)).toBe(true);
    expect(blocked).toHaveBeenCalledWith('child', 1);
    expect(press(row, 'ArrowDown', { ...ctx, reorderable: false }, chord)).toBe(true);
    expect(canMove).toHaveBeenCalledTimes(1);
    expect(press(row, 'ArrowDown', ctx, { ...chord, ctrlKey: true })).toBe(false);
    expect(move).toHaveBeenCalledTimes(1);
    expect(focusRow).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
  });

  it('applies exclusions before handling any chord or row action', () => {
    const row = makeRow('parent');
    const chord = { altKey: true, shiftKey: true };
    expect(press(row, 'ArrowUp', { ...ctx, surfaceActive: false }, chord)).toBe(false);
    const preempted = new KeyboardEvent('keydown', { key: 'ArrowUp', ...chord, cancelable: true });
    preempted.preventDefault();
    row.addEventListener('keydown', (event) => expect(handleRailTreeKeydown(event, ctx)).toBe(false), { once: true });
    row.dispatchEvent(preempted);

    const text = document.createTextNode('row label');
    row.append(text);
    expect(press(text, 'ArrowDown')).toBe(false);
    row.innerHTML = '<input><div role="menu"><button></button></div><div popover><button></button></div><div contenteditable><span></span></div>';
    for (const editable of row.querySelectorAll('input, button, span')) {
      expect(press(editable, 'Escape')).toBe(false);
      expect(press(editable, 'ArrowDown')).toBe(false);
    }
    expect(canMove).not.toHaveBeenCalled();
    expect(focusRow).not.toHaveBeenCalled();
  });
});

describe('handleMenuKeydown', () => {
  it('wraps menu focus with Up and Down and jumps with Home and End', () => {
    const menu = document.createElement('div');
    const items = Array.from({ length: 3 }, () => document.createElement('button'));
    menu.append(...items);
    document.body.append(menu);
    try {
      items[0].focus();
      for (const [key, index] of [['ArrowUp', 2], ['ArrowDown', 0], ['End', 2], ['Home', 0]] as const) {
        const event = new KeyboardEvent('keydown', { key, cancelable: true });
        handleMenuKeydown(event, items);
        expect(document.activeElement).toBe(items[index]);
        expect(event.defaultPrevented).toBe(true);
      }
    } finally {
      menu.remove();
    }
  });
});

describe('focusRailRow', () => {
  it('focuses the containing treeitem and scrolls it to the nearest edge', () => {
    const row = document.createElement('li');
    row.dataset['railRowId'] = 'row';
    row.tabIndex = -1;
    row.scrollIntoView = jest.fn();
    const card = document.createElement('div');
    row.append(card);
    document.body.append(row);
    try {
      focusRailRow(card);
      expect(document.activeElement).toBe(row);
      expect(row.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    } finally {
      row.remove();
    }
  });

  it('keeps the interim alias and focuses a pre-tree select or collapsed dot', () => {
    const card = document.createElement('div');
    card.innerHTML = '<button class="rc-select"></button><button class="rail-collapsed"></button>';
    document.body.append(card);
    try {
      expect(focusRailSelectButton).toBe(focusRailRow);
      focusRailSelectButton(card);
      expect(document.activeElement).toBe(card.querySelector('.rc-select'));
      card.querySelector('.rc-select')?.setAttribute('aria-hidden', 'true');
      focusRailRow(card);
      expect(document.activeElement).toBe(card.querySelector('.rail-collapsed'));
    } finally {
      card.remove();
    }
  });
});
