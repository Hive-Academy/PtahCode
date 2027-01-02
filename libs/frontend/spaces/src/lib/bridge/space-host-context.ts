/**
 * Spaces (issue 2016): the host context values (theme, locale, style
 * variables, and chat drawer state) that a Space frame gets
 * (`implementation-plan.md` 8).
 */

export interface SpaceHostContext {
  readonly theme: 'light' | 'dark';
  readonly locale: string;
  /** Standard style variables of the MCP Apps spec. */
  readonly styleVariables: Readonly<Record<string, string>>;
  readonly chatOpen: boolean;
}

/** The only shell tokens that a frame can learn. */
export function readSpaceStyleVariables(
  document: Document,
): Record<string, string> {
  const view = document.defaultView;
  if (!view) return {};
  const root = view.getComputedStyle(document.documentElement);
  const token = (name: string): string => root.getPropertyValue(name).trim();

  const base = token('--bc');
  const muted = token('--bcm') || base;
  const colors: Readonly<Record<string, string>> = {
    '--color-background-primary': token('--b1'),
    '--color-background-secondary': token('--b2'),
    '--color-background-tertiary': token('--b3'),
    '--color-text-primary': base,
    '--color-text-secondary': muted,
    '--color-border-primary': base && `${base} / 0.22`,
    '--color-border-secondary': base && `${base} / 0.14`,
  };

  const variables: Record<string, string> = {};
  for (const [name, channels] of Object.entries(colors)) {
    if (channels) variables[name] = `oklch(${channels})`;
  }
  const font = view.getComputedStyle(document.body).fontFamily;
  if (font) variables['--font-sans'] = font;
  return variables;
}
