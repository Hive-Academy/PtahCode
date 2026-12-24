/**
 * Guard for the New Project type scale (`--np-text-*` in the webview
 * `styles.css`). The project page and the proposal screens may set a font
 * size only through that scale: no raw `font-size` value, no Tailwind text
 * size class, no inline font-size. A violation is listed as `file:line`.
 * Only the new proposal screens are scanned (start, understood facts,
 * blueprint registry, preview and gaps); older onboarding screens keep their
 * own look.
 */
import { readFileSync, readdirSync } from 'fs';
import { join, relative } from 'path';

const LIB_ROOT = join(__dirname, '..', '..', '..');
const SCANNED_DIRS = [
  join(LIB_ROOT, 'project-page', 'src', 'lib'),
  join(LIB_ROOT, 'onboarding', 'src', 'lib', 'proposal'),
];
const SOURCE_FILE = /\.(ts|html|css)$/;
const SKIPPED_FILE = /(\.spec\.ts|test-data\.ts)$/;
const PROPOSAL_DIR = join('onboarding', 'src', 'lib', 'proposal');
const NEW_PROPOSAL_FILE =
  /^(project-start|understood-facts|blueprint-)[\w.-]*\.(ts|html|css)$/;

interface Violation {
  file: string;
  line: number;
  text: string;
}

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...sourceFiles(path));
    } else if (SOURCE_FILE.test(entry.name) && !SKIPPED_FILE.test(entry.name)) {
      const inProposal = path.includes(PROPOSAL_DIR);
      if (!inProposal || NEW_PROPOSAL_FILE.test(entry.name)) files.push(path);
    }
  }
  return files;
}

/** Blank out comments but keep every line break, so line numbers stay true. */
function withoutComments(text: string): string {
  const blank = (match: string): string => match.replace(/[^\n]/g, ' ');
  return text
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/^[ \t]*\/\/.*$/gm, blank);
}

const FILES = SCANNED_DIRS.flatMap(sourceFiles).map((path) => ({
  name: relative(LIB_ROOT, path),
  lines: withoutComments(readFileSync(path, 'utf8')).split('\n'),
}));

function scan(check: (line: string) => boolean): Violation[] {
  const found: Violation[] = [];
  for (const file of FILES) {
    file.lines.forEach((text, index) => {
      if (check(text)) {
        found.push({ file: file.name, line: index + 1, text: text.trim() });
      }
    });
  }
  return found;
}

function format(violations: Violation[]): string {
  return violations
    .map((v) => `${v.file}:${v.line}  ${v.text.slice(0, 100)}`)
    .join('\n');
}

const FONT_SIZE_DECLARATION = /font-size\s*:\s*([^;}"'`]*)/g;
const ALLOWED_RAW_VALUE = /^\s*(inherit|1em|100%)\s*$/;

function hasRawFontSize(line: string): boolean {
  for (const match of line.matchAll(FONT_SIZE_DECLARATION)) {
    const value = match[1];
    if (!value.includes('var(--np-') && !ALLOWED_RAW_VALUE.test(value)) {
      return true;
    }
  }
  return false;
}

/** `text-xl` to `text-xs` and `text-[13px]`, also behind a variant such as `md:`. */
const TAILWIND_TEXT_SIZE =
  /(?<![\w-])text-(?:xs|sm|base|lg|xl|[2-6]xl|\[[\d.]+(?:px|rem|em)\])(?![\w-])/;

const INLINE_FONT_SIZE =
  /style\s*=\s*"[^"]*font-size|\[style\.(?:font-size|fontSize)|\[ngStyle\][^>]*font-?size/i;

describe('New Project type scale', () => {
  it('scans the project page and the proposal screens', () => {
    expect(FILES.length).toBeGreaterThan(20);
    expect(FILES.some((file) => file.name.endsWith('.css'))).toBe(true);
  });

  it('sets font-size only through a --np-text-* variable', () => {
    expect(format(scan(hasRawFontSize))).toBe('');
  });

  it('uses no Tailwind text size class', () => {
    expect(format(scan((line) => TAILWIND_TEXT_SIZE.test(line)))).toBe('');
  });

  it('sets no font-size in an inline style', () => {
    expect(format(scan((line) => INLINE_FONT_SIZE.test(line)))).toBe('');
  });
});
