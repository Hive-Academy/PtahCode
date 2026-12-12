import { railFocusOwnerOf, railFocusRestoreTarget, type RailFocusRestoreContext } from './canvas-rail-focus-owner';

describe('railFocusOwnerOf', () => {
  it('classifies rows, nested actions, the Rename editor, headers and outside focus', () => {
    const host = document.createElement('section');
    host.innerHTML = `
      <h2><button data-rail-group-toggle="running"><span>Running</span></button></h2>
      <ul><li id="parent" data-rail-row-id="parent">
        <button id="parent-action"></button>
        <ul><li id="child" data-rail-row-id="child">
          <button><span id="action"></span></button>
          <input aria-label="Session name">
          <textarea></textarea>
        </li></ul>
      </li></ul>`;
    const ownerOf = (selector: string) => railFocusOwnerOf(host.querySelector(selector), host);
    expect(ownerOf('#parent')).toEqual({ kind: 'row', id: 'parent' });
    expect(ownerOf('#parent-action')).toEqual({ kind: 'action', id: 'parent' });
    expect(ownerOf('#child')).toEqual({ kind: 'row', id: 'child' });
    expect(ownerOf('#action')).toEqual({ kind: 'action', id: 'child' });
    expect(ownerOf('input')).toEqual({ kind: 'editor', id: 'child' });
    expect(ownerOf('textarea')).toEqual({ kind: 'action', id: 'child' });
    expect(ownerOf('h2 span')).toEqual({ kind: 'header', key: 'running' });
    expect(ownerOf('h2')).toEqual({ kind: 'none' });
    expect(railFocusOwnerOf(document.createElement('button'), host)).toEqual({ kind: 'outside' });
    expect(railFocusOwnerOf(null, host)).toEqual({ kind: 'none' });
  });
});

describe('railFocusRestoreTarget', () => {
  const ctx: RailFocusRestoreContext = {
    visibleIds: ['before', 'parent', 'child', 'after'],
    previousVisibleIds: ['before', 'parent', 'child', 'after'],
    rootOf: new Map([['child', 'parent']]),
    groupOf: new Map([['before', 'running'], ['parent', 'waiting'], ['child', 'waiting'], ['after', 'finished']]),
    isGroupOpen: () => true,
    isParentOpen: () => true,
  };

  it.each(['row', 'action', 'editor'] as const)('restores the same visible row from a %s owner after remount', (kind) => {
    expect(railFocusRestoreTarget({ kind, id: 'child' }, { ...ctx, visibleIds: ['child', 'parent'] }))
      .toEqual({ kind: 'row', id: 'child' });
  });

  it('restores a hidden child to its visible parent after a parent fold', () => {
    const next = { ...ctx, visibleIds: ['before', 'parent', 'after'], isParentOpen: () => false };
    expect(railFocusRestoreTarget({ kind: 'action', id: 'child' }, next)).toEqual({ kind: 'row', id: 'parent' });
  });

  it('restores to the group toggle when the group hides the row and its parent', () => {
    const next = {
      ...ctx, visibleIds: ['before', 'after'],
      isGroupOpen: (group: string) => group !== 'waiting', isParentOpen: () => false,
    };
    expect(railFocusRestoreTarget({ kind: 'row', id: 'child' }, next)).toEqual({ kind: 'header', key: 'waiting' });
  });

  it('uses the next surviving neighbour, then the previous one, then the first group toggle after removal', () => {
    const owner = { kind: 'row', id: 'child' } as const;
    const next = { ...ctx, rootOf: new Map(), groupOf: new Map([['before', 'running'], ['after', 'finished']]) };
    expect(railFocusRestoreTarget(owner, { ...next, visibleIds: ['before', 'after'] })).toEqual({ kind: 'row', id: 'after' });
    expect(railFocusRestoreTarget(owner, { ...next, visibleIds: ['before'] })).toEqual({ kind: 'row', id: 'before' });
    expect(railFocusRestoreTarget(owner, { ...next, visibleIds: [], isGroupOpen: () => false }))
      .toEqual({ kind: 'header', key: 'running' });
    expect(railFocusRestoreTarget(owner, { ...next, visibleIds: [], groupOf: new Map() })).toBeNull();
  });

  it('leaves header and outside focus owners alone', () => {
    expect(railFocusRestoreTarget({ kind: 'header', key: 'waiting' }, ctx)).toBeNull();
    expect(railFocusRestoreTarget({ kind: 'outside' }, ctx)).toBeNull();
    expect(railFocusRestoreTarget({ kind: 'none' }, ctx)).toBeNull();
  });
});
