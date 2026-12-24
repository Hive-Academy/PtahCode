/**
 * Replaces `secret` (compared without case) with a neutral word in the text
 * nodes, the `title`, `aria-label`, `placeholder` and `value` attributes, and
 * the current value of every input and textarea of the page, so a screenshot
 * never shows the OS user name in a folder path or a name field.
 *
 * Runs inside the page through `page.evaluate`: it must stay self-contained
 * (no import or outer helper is available there). It searches by plain string
 * so a name with `.`, `+`, `(` or `\` matches only itself.
 */
export function maskPersonalTextInPage(secret: string): void {
  if (!secret) return;
  const needle = secret.toLowerCase();
  const mask = (value: string): string => {
    const lower = value.toLowerCase();
    let masked = '';
    let from = 0;
    for (
      let at = lower.indexOf(needle);
      at !== -1;
      at = lower.indexOf(needle, from)
    ) {
      masked += value.slice(from, at) + 'user';
      from = at + needle.length;
    }
    return from === 0 ? value : masked + value.slice(from);
  };

  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent ?? '';
    const next = mask(text);
    if (next !== text) node.textContent = next;
  }

  const attributes = ['title', 'aria-label', 'placeholder', 'value'];
  const selector = `${attributes.map((name) => `[${name}]`).join(',')},input,textarea`;
  for (const element of Array.from(document.body.querySelectorAll(selector))) {
    for (const name of attributes) {
      const current = element.getAttribute(name);
      if (current === null) continue;
      const next = mask(current);
      if (next !== current) element.setAttribute(name, next);
    }
    if (
      element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement
    ) {
      const next = mask(element.value);
      if (next !== element.value) element.value = next;
    }
  }
}
