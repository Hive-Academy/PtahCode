export interface CanvasRailKeyboardContext {
  readonly surfaceActive: boolean;
  readonly host?: HTMLElement | null;
  readonly orderedIds: readonly string[];
  readonly focusedId: string | null;
  focus(id: string): void;
  focusRow?(id: string): void;
  focusEscapeTarget?(): boolean;
  /** @deprecated Use focusRow and focusEscapeTarget. */
  focusSelectButton?(id: string): void;
  /** @deprecated Interim support for Escape inside pre-tree cards. */
  readonly focusInnerButtons?: boolean;
}

const ROW = '[data-rail-row-id]';

export interface RailTreeKeyboardRow {
  readonly id: string;
  readonly parentId: string | null;
  readonly expandable: boolean;
  readonly expanded: boolean;
}

export interface RailTreeKeyboardContext {
  readonly surfaceActive: boolean;
  readonly rows: readonly RailTreeKeyboardRow[];
  readonly collapsedRail: boolean;
  readonly reorderable: boolean;
  canMove(id: string, direction: -1 | 1): boolean;
  focusRow(id: string): void;
  setExpanded(id: string, expanded: boolean, reason: 'key'): void;
  select(id: string): void;
  move(id: string, direction: -1 | 1): void;
  firstRowOfGroup(groupKey: string): string | null;
}

/** Focus a treeitem, or the select control of a pre-tree card. */
export function focusRailRow(element: HTMLElement | undefined): void {
  const row = element?.closest<HTMLElement>(ROW);
  if (row) {
    row.focus({ preventScroll: true });
    row.scrollIntoView?.({ block: 'nearest' });
    return;
  }
  [...(element?.querySelectorAll<HTMLElement>('.rc-select, .rail-collapsed') ?? [])]
    .find((control) => !control.closest('[aria-hidden="true"]'))
    ?.focus();
}

/** @deprecated Use focusRailRow. */
export const focusRailSelectButton = focusRailRow;

/** Focus `items[index]`, wrapping a negative or past-the-end index. */
export function focusMenuItem(items: readonly HTMLElement[], index: number): void {
  items[(index + items.length) % items.length]?.focus();
}

/**
 * Roving focus for a `role="menu"` (the ARIA menu pattern): ArrowDown and
 * ArrowUp move with wraparound, Home and End jump to the first and last item.
 * A handled key is prevented; any other key is left alone.
 */
export function handleMenuKeydown(event: KeyboardEvent, items: readonly HTMLElement[]): void {
  const current = items.findIndex((item) => item === item.ownerDocument.activeElement);
  let next: number;
  switch (event.key) {
    case 'ArrowDown': next = current + 1; break;
    case 'ArrowUp': next = current < 0 ? -1 : current - 1; break;
    case 'Home': next = 0; break;
    case 'End': next = -1; break;
    default: return;
  }
  focusMenuItem(items, next);
  event.preventDefault();
}

/**
 * Alt+Shift+ArrowUp/Down asks to move the card one place; any other modifier
 * set, or a plain arrow (left to `handleCanvasRailKeydown`), is not a move.
 */
export function railMoveKey(event: KeyboardEvent): 'up' | 'down' | null {
  if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) return null;
  return event.key === 'ArrowUp' ? 'up' : event.key === 'ArrowDown' ? 'down' : null;
}

const IGNORED_TARGET =
  'input, textarea, select, [contenteditable], [role="menu"], [role="listbox"], [role="dialog"], [popover]';

function keyTarget(event: KeyboardEvent, surfaceActive: boolean): Element | null {
  const target = event.target;
  if (!surfaceActive || event.defaultPrevented || !(target instanceof Element) ||
    target.closest(IGNORED_TARGET) || (target instanceof HTMLElement && target.isContentEditable)) return null;
  return target;
}

function hasModifiers(event: KeyboardEvent): boolean {
  return event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
}

function ownKey(event: KeyboardEvent): true {
  event.preventDefault();
  return true;
}

/** Handle keys on a tree row, its controls, or an open group toggle. */
export function handleRailTreeKeydown(event: KeyboardEvent, ctx: RailTreeKeyboardContext): boolean {
  const target = keyTarget(event, ctx.surfaceActive);
  if (!target) return false;
  const element = target.closest<HTMLElement>(ROW);
  if (!element) {
    if (event.key !== 'ArrowDown' || hasModifiers(event)) return false;
    const key = target.closest<HTMLElement>('[data-rail-group-toggle][aria-expanded="true"]')
      ?.dataset['railGroupToggle'];
    const first = key === undefined ? null : ctx.firstRowOfGroup(key);
    if (first === null) return false;
    ctx.focusRow(first);
    return ownKey(event);
  }

  const index = ctx.rows.findIndex((row) => row.id === element.dataset['railRowId']);
  const row = ctx.rows[index];
  if (!row) return false;
  const onRow = target === element;
  const moveKey = onRow && railMoveKey(event);
  if (moveKey) {
    const direction = moveKey === 'up' ? -1 : 1;
    if (ctx.reorderable && ctx.canMove(row.id, direction)) ctx.move(row.id, direction);
    return ownKey(event);
  }
  if (!onRow && event.key === 'Escape') {
    ctx.focusRow(row.id);
    return ownKey(event);
  }
  if (hasModifiers(event)) return false;

  const last = ctx.rows.length - 1;
  switch (event.key) {
    case 'ArrowUp': ctx.focusRow(ctx.rows[Math.max(0, index - 1)].id); break;
    case 'ArrowDown': ctx.focusRow(ctx.rows[Math.min(last, index + 1)].id); break;
    case 'Home': ctx.focusRow(ctx.rows[0].id); break;
    case 'End': ctx.focusRow(ctx.rows[last].id); break;
    default:
      if (!onRow || !handleRowAction(event.key, row, ctx)) return false;
  }
  return ownKey(event);
}

function handleRowAction(key: string, row: RailTreeKeyboardRow, ctx: RailTreeKeyboardContext): boolean {
  switch (key) {
    case 'ArrowRight': {
      if (!row.expandable) return false;
      if (!ctx.collapsedRail && !row.expanded) {
        ctx.setExpanded(row.id, true, 'key');
        return true;
      }
      const child = ctx.rows.find((candidate) => candidate.parentId === row.id);
      if (!child) return false;
      ctx.focusRow(child.id);
      return true;
    }
    case 'ArrowLeft':
      if (!ctx.collapsedRail && row.expandable && row.expanded) ctx.setExpanded(row.id, false, 'key');
      else if (row.parentId !== null) ctx.focusRow(row.parentId);
      else return false;
      return true;
    case 'Enter':
    case ' ':
      ctx.select(row.id);
      return true;
    default:
      return false;
  }
}

function focusRowOf(ctx: CanvasRailKeyboardContext, id: string): void {
  if (ctx.focusRow) ctx.focusRow(id);
  else ctx.focusSelectButton?.(id);
}

export function handleCanvasRailKeydown(
  event: KeyboardEvent,
  ctx: CanvasRailKeyboardContext,
): void {
  const target = keyTarget(event, ctx.surfaceActive);
  if (!target || !ctx.orderedIds.length || target.closest(ROW)) return;

  const card = target.closest<HTMLElement>('[data-rail-card]');
  if (event.key === 'Escape') {
    if (ctx.focusEscapeTarget) {
      if (ctx.focusEscapeTarget()) event.preventDefault();
    } else if (card && !target.matches('.rc-select') && ctx.focusInnerButtons) {
      focusRowOf(ctx, card.dataset['tabId'] ?? ctx.focusedId ?? '');
      event.preventDefault();
    } else if (!card && ctx.focusedId) {
      focusRowOf(ctx, ctx.focusedId);
      event.preventDefault();
    }
    return;
  }
  if (card || hasModifiers(event) || target.closest('[role="tablist"], [role="tab"]')) return;
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  const index = ctx.focusedId === null ? -1 : ctx.orderedIds.indexOf(ctx.focusedId);
  if (index < 0 || !canWrapFrom(target, ctx.host)) return;

  const step = event.key === 'ArrowLeft' ? -1 : 1;
  const id = ctx.orderedIds[(index + step + ctx.orderedIds.length) % ctx.orderedIds.length];
  ctx.focus(id);
  focusRowOf(ctx, id);
  event.preventDefault();
}

function canWrapFrom(target: Element, host: HTMLElement | null | undefined): boolean {
  const doc = target.ownerDocument;
  if (target === doc.body || target === doc.documentElement) return true;
  if (host && !host.contains(target)) return false;
  for (let region: Element | null = target; region && region !== host; region = region.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(region).overflowX) && region.scrollWidth > region.clientWidth) return false;
  }
  return true;
}
