import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FILE_LINK_OPENER, VSCodeService } from '@ptah-extension/core';
import { DiffDisplayComponent } from './diff-display.component';

/** Classes that would let a block scroll sideways (decision #119, R9.5). */
const HORIZONTAL_SCROLL =
  '.overflow-x-auto, .overflow-x-scroll, .whitespace-nowrap';

describe.each([true, false])(
  'DiffDisplayComponent — counts, gutters and wrapping (isElectron=%s)',
  (isElectron) => {
    let fixture: ComponentFixture<DiffDisplayComponent>;
    let open: jest.Mock;

    function render(
      toolInput: { file_path: string; old_string: string; new_string: string },
      replacements?: number,
    ): HTMLElement {
      fixture.componentRef.setInput('toolInput', toolInput);
      if (replacements !== undefined) {
        fixture.componentRef.setInput('replacements', replacements);
      }
      fixture.detectChanges();
      return fixture.nativeElement as HTMLElement;
    }

    const edit = {
      file_path: '/repo/src/source.ts',
      old_string: 'const a = 1;\nconst b = 2;',
      new_string: 'const a = 3;',
    };

    beforeEach(async () => {
      open = jest.fn().mockResolvedValue(undefined);
      await TestBed.configureTestingModule({
        imports: [DiffDisplayComponent],
        providers: [
          { provide: FILE_LINK_OPENER, useValue: { open } },
          { provide: VSCodeService, useValue: { isElectron } },
        ],
      }).compileComponents();
      fixture = TestBed.createComponent(DiffDisplayComponent);
    });

    it('shows removed and added counts with a spoken summary', () => {
      const counts = render(edit).querySelector(
        '[data-testid="diff-counts"]',
      ) as HTMLElement;

      expect(counts.textContent).toContain('-2');
      expect(counts.textContent).toContain('+1');
      expect(counts.querySelector('.sr-only')?.textContent).toBe(
        '2 lines removed, 1 line added',
      );
    });

    it('keeps status colour on the sign glyphs and the count numbers in body text', () => {
      const counts = render(edit).querySelector(
        '[data-testid="diff-counts"]',
      ) as HTMLElement;

      const coloured = Array.from(
        counts.querySelectorAll('.text-error, .text-success'),
      ).map((el) => el.textContent);
      expect(coloured).toEqual(['-', '+']);
      const numbers = Array.from(
        counts.querySelectorAll('.text-base-content'),
      ).map((el) => el.textContent);
      expect(numbers).toEqual(['2', '1']);
    });

    it('renders old lines then new lines with line numbers, named signs and a tint', () => {
      const rows = Array.from(
        render(edit).querySelectorAll<HTMLElement>('.diff-row'),
      );

      expect(rows.map((row) => row.dataset['kind'])).toEqual([
        'removed',
        'removed',
        'added',
      ]);
      expect(
        rows.map((row) => row.querySelector('.diff-line-number')?.textContent),
      ).toEqual(['1', '2', '1']);
      expect(
        rows.map((row) => row.querySelector('.diff-code')?.textContent),
      ).toEqual(['const a = 1;', 'const b = 2;', 'const a = 3;']);

      const removedSign = rows[0].querySelector('.diff-sign') as HTMLElement;
      const addedSign = rows[2].querySelector('.diff-sign') as HTMLElement;
      expect(removedSign.textContent).toBe('-');
      expect(removedSign.getAttribute('role')).toBe('img');
      expect(removedSign.getAttribute('aria-label')).toBe('removed');
      expect(addedSign.textContent).toBe('+');
      expect(addedSign.getAttribute('aria-label')).toBe('added');
      expect(rows[0].classList).toContain('bg-error/10');
      expect(rows[2].classList).toContain('bg-success/10');
    });

    it('renders backtick runs and markup in either string as plain text', () => {
      const host = render({
        ...edit,
        old_string: '```',
        new_string: '``````````\n<div class="fixed">x</div>',
      });

      expect(
        Array.from(host.querySelectorAll('.diff-code')).map(
          (code) => code.textContent,
        ),
      ).toEqual(['```', '``````````', '<div class="fixed">x</div>']);
      expect(host.querySelector('div.fixed')).toBeNull();
    });

    it('counts an empty old string as no removed lines', () => {
      const host = render({ ...edit, old_string: '' });

      expect(host.querySelectorAll('[data-kind="removed"]')).toHaveLength(0);
      expect(
        host.querySelector('[data-testid="diff-counts"] .sr-only')?.textContent,
      ).toBe('0 lines removed, 1 line added');
    });

    it('keeps the replacements badge', () => {
      expect(render(edit, 2).textContent).toContain('2 replacements');
      expect(render(edit, 1).textContent).toContain('1 replacement');
      expect(render(edit, 0).textContent).not.toContain('replacement');
    });

    it('labels the language of the edited file', () => {
      expect(
        render(edit)
          .querySelector('[data-testid="diff-language"]')
          ?.textContent?.trim(),
      ).toBe('TypeScript');
    });

    // The tool-call header names the file (with its Open button) once.
    it('labels the block "Diff" and does not repeat the file path', () => {
      const host = render(edit);

      expect(
        host.querySelector('[data-testid="diff-label"]')?.textContent?.trim(),
      ).toBe('Diff');
      expect(host.querySelector('ptah-file-path-link')).toBeNull();
      expect(host.textContent).not.toContain('/repo/src/source.ts');
      expect(open).not.toHaveBeenCalled();
    });

    it('is a focusable, labelled, max-h-64 block that wraps and never scrolls sideways', () => {
      const longLine = 'x'.repeat(400);
      const host = render({ ...edit, new_string: longLine });
      const block = host.querySelector('[role="region"]') as HTMLElement;

      expect(block.getAttribute('tabindex')).toBe('0');
      expect(block.getAttribute('aria-label')).toBe(
        'Diff of source.ts, line numbers count within the replaced snippet',
      );
      expect(block.classList).toContain('max-h-64');
      expect(block.classList).toContain('overflow-y-auto');
      expect(host.querySelectorAll(HORIZONTAL_SCROLL)).toHaveLength(0);
      expect(
        host.querySelector('[data-kind="added"] .diff-code')?.textContent,
      ).toBe(longLine);
    });

    // Batch 28F.3 / decision #132: the gutter counts within the snippet.
    it('captions the gutter as snippet lines and names it in the region label', () => {
      const host = render(edit);
      const caption = host.querySelector(
        '[data-testid="diff-gutter-caption"]',
      ) as HTMLElement;
      const block = host.querySelector('[role="region"]') as HTMLElement;

      expect(caption.textContent?.trim()).toBe('Snippet lines');
      expect(caption.classList).toContain('text-[11px]');
      expect(caption.classList).toContain('text-base-content-muted');
      expect(block.getAttribute('aria-label')).toContain(
        'line numbers count within the replaced snippet',
      );
    });

    it('shows no file-relative line range', () => {
      const text = render(edit).textContent ?? '';

      expect(text).not.toMatch(/line \d+ of/i);
      expect(text).not.toMatch(/L\d+-\d+/);
    });

    it('splits CRLF strings with no \\r left and the same counts as LF', () => {
      const lf = {
        ...edit,
        old_string: 'const a = 1;\nconst b = 2;\nconst c = 3;',
        new_string: 'const a = 4;\nconst b = 5;',
      };
      const crlf = {
        ...lf,
        old_string: lf.old_string.replace(/\n/g, '\r\n'),
        new_string: lf.new_string.replace(/\n/g, '\r\n'),
      };
      const snapshot = (host: HTMLElement) => ({
        codes: Array.from(host.querySelectorAll('.diff-code')).map(
          (code) => code.textContent,
        ),
        counts: host.querySelector('[data-testid="diff-counts"] .sr-only')
          ?.textContent,
      });

      const fromLf = snapshot(render(lf));
      const fromCrlf = snapshot(render(crlf));

      expect(fromCrlf.codes.some((code) => code?.includes('\r'))).toBe(false);
      expect(fromCrlf).toEqual(fromLf);
      expect(fromCrlf.counts).toBe('3 lines removed, 2 lines added');
    });

    it('renders hidden-character markers when showHiddenCharacters is enabled', () => {
      fixture.componentRef.setInput('showHiddenCharacters', true);
      const host = render(
        {
          file_path: '/repo/src/source.ts',
          old_string: 'a\r\nb',
          new_string: 'a\u200B\nb',
        },
        0,
      );
      const markers = Array.from(
        host.querySelectorAll('[data-hidden-character]'),
        (el) => el.textContent,
      );
      expect(markers).toEqual(['U+000D', 'U+200B']);
      expect(host.textContent).not.toContain('replacement');
    });

    it('shows an explicit note for an empty file diff when showHiddenCharacters is enabled', () => {
      fixture.componentRef.setInput('showHiddenCharacters', true);
      const host = render(
        { file_path: '/repo/src/empty.ts', old_string: '', new_string: '' },
        0,
      );
      expect(
        host.querySelector('[data-testid="diff-empty-note"]')?.textContent,
      ).toContain('Empty file');
    });

    it('omits height constraint and scrolling when constrainHeight is false', () => {
      fixture.componentRef.setInput('constrainHeight', false);
      const host = render(edit);
      const block = host.querySelector('.diff-container') as HTMLElement;
      expect(block.classList).not.toContain('max-h-64');
      expect(block.classList).not.toContain('overflow-y-auto');
      expect(block.getAttribute('tabindex')).toBeNull();
    });

    it('attaches ResizeObserver only when showHiddenCharacters and constrainHeight are true', () => {
      const observe = jest.fn();
      const disconnect = jest.fn();
      const original = globalThis.ResizeObserver;
      const resizeObserverMock = jest.fn(() => ({
        observe,
        unobserve: jest.fn(),
        disconnect,
      }));
      globalThis.ResizeObserver =
        resizeObserverMock as unknown as typeof ResizeObserver;
      try {
        render(edit);
        expect(resizeObserverMock).not.toHaveBeenCalled();

        fixture.componentRef.setInput('showHiddenCharacters', true);
        fixture.detectChanges();
        expect(resizeObserverMock).toHaveBeenCalledTimes(1);
        expect(observe).toHaveBeenCalledTimes(1);

        fixture.componentRef.setInput('constrainHeight', false);
        fixture.detectChanges();
        expect(disconnect).toHaveBeenCalledTimes(1);
      } finally {
        globalThis.ResizeObserver = original;
      }
    });

    it('omits empty trailing-newline rows when both sides or a new file end with a newline', () => {
      const editTrailing = render({
        file_path: '/repo/src/config.ts',
        old_string: 'const a = 1;\nconst b = 2;\n',
        new_string: 'const a = 3;\nconst b = 4;\n',
      });
      expect(
        Array.from(editTrailing.querySelectorAll('.diff-code')).map(
          (el) => el.textContent,
        ),
      ).toEqual([
        'const a = 1;',
        'const b = 2;',
        'const a = 3;',
        'const b = 4;',
      ]);
      expect(
        editTrailing.querySelector('[data-testid="diff-counts"] .sr-only')
          ?.textContent,
      ).toBe('2 lines removed, 2 lines added');

      const writeTrailing = render({
        file_path: '/repo/src/greeting.ts',
        old_string: '',
        new_string: 'export const x = 1;\nexport const y = 2;\n',
      });
      expect(
        Array.from(writeTrailing.querySelectorAll('.diff-code')).map(
          (el) => el.textContent,
        ),
      ).toEqual(['export const x = 1;', 'export const y = 2;']);
      expect(
        writeTrailing.querySelector('[data-testid="diff-counts"] .sr-only')
          ?.textContent,
      ).toBe('0 lines removed, 2 lines added');
    });

    it('keeps real trailing-newline additions, removals, and CRLF-to-LF changes visible', () => {
      const addedNewline = render({
        file_path: '/repo/src/a.ts',
        old_string: 'const a = 1;',
        new_string: 'const a = 1;\n',
      });
      expect(
        addedNewline.querySelectorAll('[data-kind="removed"]'),
      ).toHaveLength(1);
      expect(addedNewline.querySelectorAll('[data-kind="added"]')).toHaveLength(
        2,
      );

      const removedNewline = render({
        file_path: '/repo/src/a.ts',
        old_string: 'const a = 1;\n',
        new_string: 'const a = 1;',
      });
      expect(
        removedNewline.querySelectorAll('[data-kind="removed"]'),
      ).toHaveLength(2);
      expect(
        removedNewline.querySelectorAll('[data-kind="added"]'),
      ).toHaveLength(1);

      fixture.componentRef.setInput('showHiddenCharacters', true);
      const crlfToLf = render(
        {
          file_path: '/repo/src/a.ts',
          old_string: 'const a = 1;\r\n',
          new_string: 'const a = 1;\n',
        },
        0,
      );
      expect(
        Array.from(
          crlfToLf.querySelectorAll('[data-hidden-character]'),
          (el) => el.textContent,
        ),
      ).toEqual(['U+000D']);
      expect(crlfToLf.querySelectorAll('.diff-row')).toHaveLength(2);
    });

    it('does not collapse a single-newline file into an empty diff', () => {
      fixture.componentRef.setInput('showHiddenCharacters', true);
      const singleNewline = render(
        {
          file_path: '/repo/src/nl.ts',
          old_string: '',
          new_string: '\n',
        },
        0,
      );
      expect(
        singleNewline.querySelector('[data-testid="diff-empty-note"]'),
      ).toBeNull();
      expect(
        singleNewline.querySelectorAll('[data-kind="added"]'),
      ).toHaveLength(2);
    });

    it('distinguishes one-sided diffs with and without a trailing newline via a note', () => {
      const editWithTrailing = render({
        file_path: '/repo/src/both.ts',
        old_string: 'a\n',
        new_string: 'b\n',
      });
      expect(
        editWithTrailing.querySelector(
          '[data-testid="diff-trailing-newline-note"]',
        ),
      ).toBeNull();

      const newWithoutTrailing = render({
        file_path: '/repo/src/new.ts',
        old_string: '',
        new_string: 'x',
      });
      expect(
        newWithoutTrailing.querySelector(
          '[data-testid="diff-trailing-newline-note"]',
        ),
      ).toBeNull();

      const newWithTrailing = render({
        file_path: '/repo/src/new.ts',
        old_string: '',
        new_string: 'x\n',
      });
      expect(
        newWithTrailing
          .querySelector('[data-testid="diff-trailing-newline-note"]')
          ?.textContent?.trim(),
      ).toBe('Ends with trailing newline');

      const deletedWithoutTrailing = render({
        file_path: '/repo/src/old.ts',
        old_string: 'x',
        new_string: '',
      });
      expect(
        deletedWithoutTrailing.querySelector(
          '[data-testid="diff-trailing-newline-note"]',
        ),
      ).toBeNull();

      const deletedWithTrailing = render({
        file_path: '/repo/src/old.ts',
        old_string: 'x\n',
        new_string: '',
      });
      expect(
        deletedWithTrailing
          .querySelector('[data-testid="diff-trailing-newline-note"]')
          ?.textContent?.trim(),
      ).toBe('Ended with trailing newline');
    });
  },
);
