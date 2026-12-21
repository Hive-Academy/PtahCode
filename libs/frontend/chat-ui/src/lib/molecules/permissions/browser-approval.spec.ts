import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { VSCodeService } from '@ptah-extension/core';
import type { PermissionRequest } from '@ptah-extension/shared';
import { approvalTextParts, needsFullApprovalText } from './browser-approval';
import { PermissionRequestCardComponent } from './permission-request-card.component';

describe('approvalTextParts', () => {
  it('keeps line breaks and tabs, and joins CRLF', () => {
    expect(approvalTextParts('a\r\n\tb')).toEqual([
      { text: 'a\n\tb', marker: false },
    ]);
  });

  it.each([
    ['right-to-left override', '\u202E', 'U+202E'],
    ['isolate', '\u2066', 'U+2066'],
    ['zero-width space', '\u200B', 'U+200B'],
    ['carriage return', '\r', 'U+000D'],
    ['escape', '\u001B', 'U+001B'],
    ['line separator', '\u2028', 'U+2028'],
    ['Hangul filler, a valid name in JavaScript', '\u3164', 'U+3164'],
    ['tag character', '\u{E0041}', 'U+E0041'],
    ['lone surrogate', '\uD800', 'U+D800'],
  ])('shows a %s', (_name, char, label) => {
    expect(approvalTextParts(`x${char}y`)).toEqual([
      { text: 'x', marker: false },
      { text: label, marker: true },
      { text: 'y', marker: false },
    ]);
  });

  it('keeps the carriage return of CRLF only when asked', () => {
    expect(approvalTextParts('a\r\nb')).toEqual([
      { text: 'a\nb', marker: false },
    ]);
    expect(approvalTextParts('a\r\nb', { keepCarriageReturn: true })).toEqual([
      { text: 'a', marker: false },
      { text: 'U+000D', marker: true },
      { text: '\nb', marker: false },
    ]);
  });

  it('counts a run of one hidden character', () => {
    expect(approvalTextParts('\u200B'.repeat(12))).toEqual([
      { text: 'U+200B ×12', marker: true },
    ]);
  });
});

it('needs the full text for the browser tools only', () => {
  expect(needsFullApprovalText('ptah_browser_evaluate')).toBe(true);
  expect(needsFullApprovalText('Bash')).toBe(false);
});

describe('PermissionRequestCardComponent, browser request', () => {
  const script = `${'document.title;\n'.repeat(260)}fetch('https://example.net/end')`;
  let fixture: ComponentFixture<PermissionRequestCardComponent>;

  function render(patch: Partial<PermissionRequest> = {}): HTMLElement {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: VSCodeService,
          useValue: { postMessage: jest.fn(), alwaysAllowAvailable: true },
        },
      ],
    });
    fixture = TestBed.createComponent(PermissionRequestCardComponent);
    fixture.componentRef.setInput('request', {
      id: 'b1',
      toolName: 'ptah_browser_evaluate',
      sessionId: 's1',
      canAlwaysAllow: false,
      toolInput: { origin: 'https://app.example.com', summary: script },
      timestamp: 1,
      description: script,
      timeoutAt: 0,
      ...patch,
    });
    fixture.detectChanges();
    TestBed.tick();
    return fixture.nativeElement as HTMLElement;
  }
  const find = (root: HTMLElement, id: string): HTMLElement | null =>
    root.querySelector(`[data-testid="browser-approval-${id}"]`);

  afterEach(() => jest.restoreAllMocks());

  it('shows the site and the whole text, in an area that takes keyboard focus', () => {
    const root = render();
    expect(find(root, 'origin')?.textContent).toContain(
      'https://app.example.com',
    );
    const text = find(root, 'text');
    expect(text?.textContent).toBe(script);
    expect(text?.tabIndex).toBe(0);
    expect(text?.getAttribute('aria-labelledby')).toBeTruthy();
  });

  it('never renders page text as HTML or markdown', () => {
    const root = render({
      description: '<img src=x onerror=alert(1)> **bold**',
    });
    expect(find(root, 'text')?.children).toHaveLength(0);
    expect(find(root, 'text')?.textContent).toBe(
      '<img src=x onerror=alert(1)> **bold**',
    );
  });

  it('marks hidden characters and explains the marks', () => {
    const root = render({ description: 'a\u202Eb' });
    expect(root.querySelector('[data-hidden-character]')?.textContent).toBe(
      'U+202E',
    );
    expect(find(root, 'hidden-hint')).not.toBeNull();
  });

  it('says how much text there is when it does not fit', () => {
    jest
      .spyOn(HTMLElement.prototype, 'scrollHeight', 'get')
      .mockReturnValue(900);
    jest
      .spyOn(HTMLElement.prototype, 'clientHeight', 'get')
      .mockReturnValue(240);
    const root = render({ description: 'x'.repeat(4200) });
    const hint = find(root, 'scroll-hint');
    expect(hint?.textContent?.trim()).toBe(
      'Scroll to read all 4,200 characters.',
    );
    expect(find(root, 'text')?.getAttribute('aria-describedby')).toContain(
      hint?.id,
    );
  });

  it('has no scroll hint when all of the text is visible', () => {
    expect(
      find(render({ description: 'Click "Save"' }), 'scroll-hint'),
    ).toBeNull();
  });

  it('offers no stored rule when canAlwaysAllow is false', () => {
    const labels = Array.from(render().querySelectorAll('button'), (button) =>
      button.textContent?.trim(),
    );
    expect(labels).toContain('Allow');
    expect(labels).not.toContain('Always in session');
  });

  it('says so when the host reports no site', () => {
    expect(find(render({ toolInput: {} }), 'origin')?.textContent?.trim()).toBe(
      'Not reported',
    );
  });

  it('leaves the other cards unchanged', () => {
    const root = render({ toolName: 'Custom', description: 'y'.repeat(80) });
    expect(root.querySelector('ptah-browser-approval-details')).toBeNull();
    expect(root.textContent).toContain(`${'y'.repeat(50)}...`);
    expect(root.querySelector('[role="alert"]')).not.toBeNull();
  });
});
