/** Lanes load after the page does, so the opening control can appear late. */
const WAIT_LIMIT_MS = 5000;
/** The setup page first focuses its heading; an earlier focus would be lost. */
const FRAMES_BEFORE_FOCUS = 2;
const FOCUSABLE = 'button, a[href], input, select, textarea, [tabindex]';

/**
 * After a return to setup, move focus to the control that opened Settings: the
 * element with this `data-focus-key`, or the first control inside it.
 *
 * Settings is destroyed by then, so this uses only the document. It stops when
 * the user moves the focus or after the limit; focus then stays on the heading.
 */
export function restoreSetupFocus(document: Document, focusKey: string): void {
  const view = document.defaultView;
  if (!view) return;
  const deadline = Date.now() + WAIT_LIMIT_MS;
  let frames = 0;
  const attempt = (): void => {
    const active = document.activeElement;
    if (active && active !== document.body && active.tagName !== 'H1') return;
    if (++frames > FRAMES_BEFORE_FOCUS) {
      const host = Array.from(
        document.querySelectorAll<HTMLElement>('[data-focus-key]'),
      ).find((element) => element.dataset['focusKey'] === focusKey);
      const control = host?.matches(FOCUSABLE)
        ? host
        : host?.querySelector<HTMLElement>(FOCUSABLE);
      if (control) {
        control.focus();
        if (document.activeElement === control) return;
      }
    }
    if (Date.now() < deadline) view.requestAnimationFrame(attempt);
  };
  view.requestAnimationFrame(attempt);
}
