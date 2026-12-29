import { signal } from '@angular/core';

type OpenMenu = {
  owner: object;
  kind: string;
  trigger: HTMLElement;
  container: HTMLElement;
  panel: HTMLElement;
};

const openMenu = signal<OpenMenu | null>(null);
let removeListeners: (() => void) | null = null;

export function isTaskActionMenuOpen(owner: object, kind: string): boolean {
  const current = openMenu();
  return current?.owner === owner && current.kind === kind;
}

export function closeTaskActionMenu(returnFocus = false): void {
  const current = openMenu();
  if (!current) return;
  openMenu.set(null);
  removeListeners?.();
  removeListeners = null;
  current.panel.style.removeProperty('position');
  current.panel.style.removeProperty('left');
  current.panel.style.removeProperty('top');
  if (returnFocus && current.trigger.isConnected) current.trigger.focus();
}

export function closeOwnedTaskActionMenu(owner: object): void {
  if (openMenu()?.owner === owner) closeTaskActionMenu();
}

export function closeDisconnectedTaskActionMenu(owner: object): void {
  const current = openMenu();
  if (current?.owner === owner && !current.trigger.isConnected)
    closeTaskActionMenu();
}

export function toggleTaskActionMenu(
  owner: object,
  kind: string,
  event: MouseEvent,
): void {
  event.stopPropagation();
  if (isTaskActionMenuOpen(owner, kind)) {
    closeTaskActionMenu();
    return;
  }
  closeTaskActionMenu();
  const trigger = event.currentTarget;
  if (!(trigger instanceof HTMLElement)) return;
  const container = trigger.closest<HTMLElement>('.task-action-menu');
  if (!container) return;
  const panel = container.querySelector<HTMLElement>(':scope > .menu');
  if (!panel) return;
  const current = { owner, kind, trigger, container, panel };
  openMenu.set(current);

  const view = trigger.ownerDocument.defaultView;
  view?.requestAnimationFrame?.(() => {
    if (openMenu() !== current || !view) return;
    const compact =
      view.innerWidth < 640 ||
      (view.innerHeight < 500 && view.innerWidth < 1024);
    if (!compact) return;
    const anchor = trigger.getBoundingClientRect();
    const bounds = panel.getBoundingClientRect();
    const left = Math.max(
      8,
      Math.min(anchor.right - bounds.width, view.innerWidth - bounds.width - 8),
    );
    let top = anchor.bottom + 4;
    if (top + bounds.height > view.innerHeight - 8)
      top = anchor.top - bounds.height - 4;
    top = Math.max(8, Math.min(top, view.innerHeight - bounds.height - 8));
    panel.style.position = 'fixed';
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
  });

  const onOutside = (outsideEvent: Event): void => {
    const target = outsideEvent.target;
    if (target instanceof Node && !container.contains(target))
      closeTaskActionMenu();
  };
  const onKeyDown = (keyEvent: KeyboardEvent): void => {
    if (keyEvent.key !== 'Escape') return;
    keyEvent.preventDefault();
    keyEvent.stopPropagation();
    closeTaskActionMenu(true);
  };
  const document = trigger.ownerDocument;
  document.addEventListener('pointerdown', onOutside, true);
  document.addEventListener('click', onOutside, true);
  document.addEventListener('focusin', onOutside, true);
  document.addEventListener('keydown', onKeyDown, true);
  const onScroll = (scrollEvent: Event): void => {
    if (
      scrollEvent.target instanceof Node &&
      panel.contains(scrollEvent.target)
    )
      return;
    closeTaskActionMenu();
  };
  document.addEventListener('scroll', onScroll, true);
  removeListeners = () => {
    document.removeEventListener('pointerdown', onOutside, true);
    document.removeEventListener('click', onOutside, true);
    document.removeEventListener('focusin', onOutside, true);
    document.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('scroll', onScroll, true);
  };
}
