import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService } from '@ptah-extension/core';
import { EditorLauncherService } from '@ptah-extension/git-ui/open-in';
import { DisplayFileViewerComponent, MAX_RENDERED_TEXT_LINES } from './display-file-viewer.component';

const file = { kind: 'image-file' as const, key: 'file:image-file:root:photo.png', path: '/root/photo.png', workspaceRoot: '/root', title: 'photo.png', readStatus: 'unread' as const };

// JSDOM has no native <dialog> support; same polyfill as git-ui's own specs
// for `GitConfirmDialogComponent` (e.g. hunk-toolbar.component.spec.ts).
beforeAll(() => {
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function showModal(
      this: HTMLDialogElement,
    ) {
      this.setAttribute('open', '');
    } as HTMLDialogElement['showModal'];
  }
  if (!HTMLDialogElement.prototype.close) {
    HTMLDialogElement.prototype.close = function close(
      this: HTMLDialogElement,
    ) {
      this.removeAttribute('open');
    } as HTMLDialogElement['close'];
  }
});

describe('DisplayFileViewerComponent', () => {
  const call = jest.fn();
  const detect = jest.fn();
  const openLinkedFile = jest.fn();
  const targets = signal<readonly { id: string; displayName: string }[]>([
    { id: 'kiro', displayName: 'Kiro' },
  ]);
  const launchStatus = signal<{ kind: 'success' | 'error'; message: string } | null>(null);

  /** A successful `file:viewContent` reply carrying `content`. */
  const textReply = (content: string) => ({
    success: true,
    data: {
      success: true,
      absolutePath: '/root/src/big.ts',
      workspaceRoot: '/root',
      relativePath: 'src/big.ts',
      content,
      sizeBytes: content.length,
      encoding: 'utf-8',
      sha256: 'b'.repeat(64),
      bom: false,
    },
  });

  /** `count` lines named `L1`…`L<count>`. */
  const numberedLines = (count: number): string =>
    Array.from({ length: count }, (_, index) => `L${index + 1}`).join('\n');

  beforeEach(() => {
    call.mockReset();
    detect.mockReset();
    openLinkedFile.mockReset().mockResolvedValue(true);
    targets.set([{ id: 'kiro', displayName: 'Kiro' }]);
    launchStatus.set(null);
    TestBed.configureTestingModule({
      providers: [
        { provide: ClaudeRpcService, useValue: { call } },
        { provide: EditorLauncherService, useValue: { detect, openLinkedFile, targets, launchStatus } },
      ],
    });
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: jest.fn(() => 'blob:preview') });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: jest.fn() });
  });

  it.each(['image-file', 'pdf-file', 'video-file', 'audio-file'] as const)('fills the available area for %s', async kind => {
    const binaryKind = kind === 'pdf-file' ? 'pdf' : kind === 'video-file' ? 'video' : kind === 'audio-file' ? 'audio' : 'image';
    const mime = kind === 'pdf-file' ? 'application/pdf' : kind === 'video-file' ? 'video/mp4' : kind === 'audio-file' ? 'audio/mpeg' : 'image/png';
    call.mockResolvedValue({ success: true, data: { success: true, kind: binaryKind, mime, dataBase64: 'AA==' } });
    const fixture = TestBed.createComponent(DisplayFileViewerComponent);
    fixture.componentRef.setInput('file', { ...file, kind });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    expect(host.classList.contains('min-h-0')).toBe(true);
    expect(host.classList.contains('h-full')).toBe(true);
    if (kind === 'image-file') {
      const image = host.querySelector('img');
      expect(image?.classList.contains('object-contain')).toBe(true);
      expect(image?.classList.contains('max-h-full')).toBe(true);
      expect(image?.parentElement?.classList.contains('items-center')).toBe(true);
    } else if (kind === 'video-file') {
      expect(host.querySelector('video')?.getAttribute('src')).toBe('blob:preview');
    } else if (kind === 'audio-file') {
      expect(host.querySelector('audio')?.getAttribute('src')).toBe('blob:preview');
    } else {
      expect(host.querySelector('iframe')?.classList.contains('h-full')).toBe(true);
    }
    fixture.destroy();
  });

  it('renders a sandboxed iframe for html-file, from file:viewContent text', async () => {
    call.mockResolvedValue({ success: true, data: { success: true, content: '<p>hi</p>' } });
    const fixture = TestBed.createComponent(DisplayFileViewerComponent);
    fixture.componentRef.setInput('file', { ...file, kind: 'html-file' as const });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(call).toHaveBeenCalledWith('file:viewContent', expect.anything());
    const iframe = fixture.nativeElement.querySelector('iframe');
    expect(iframe?.getAttribute('sandbox')).toBe('');
    expect(iframe?.getAttribute('src')).toBe('blob:preview');
    fixture.destroy();
  });

  it('renders text-file content read-only, scrolled to and highlighting the requested line', async () => {
    call.mockResolvedValue({
      success: true,
      data: {
        success: true,
        absolutePath: '/root/src/a.ts',
        workspaceRoot: '/root',
        relativePath: 'src/a.ts',
        content: 'one\ntwo\nthree',
        sizeBytes: 13,
        encoding: 'utf-8',
        sha256: 'a'.repeat(64),
        bom: false,
      },
    });
    const fixture = TestBed.createComponent(DisplayFileViewerComponent);
    fixture.componentRef.setInput('file', { ...file, kind: 'text-file' as const, path: 'src/a.ts', line: 2 });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    expect(call).toHaveBeenCalledWith('file:viewContent', expect.objectContaining({ path: 'src/a.ts' }));
    const highlighted = host.querySelector('[data-line="2"]');
    expect(highlighted?.textContent).toBe('two');
    expect(highlighted?.classList.contains('bg-warning/20')).toBe(true);
    expect(host.querySelector('[data-line="1"]')?.classList.contains('bg-warning/20')).toBe(false);
    expect(host.querySelector('[data-testid="open-in-button"]')).not.toBeNull();
    fixture.destroy();
  });

  it('reads guarded task text with registration required and hides unguarded editor launch', async () => {
    call.mockResolvedValue(textReply('guarded task document'));
    const fixture = TestBed.createComponent(DisplayFileViewerComponent);
    fixture.componentRef.setInput('file', {
      ...file,
      kind: 'text-file',
      path: '/root/src/big.ts',
      requireRegisteredTaskRoot: true,
    });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement;
    expect(host.textContent).toContain('guarded task document');
    expect(host.querySelector('[data-testid="open-in-button"]')).toBeNull();
    expect(call).toHaveBeenCalledWith('file:viewContent', expect.objectContaining({
      path: '/root/src/big.ts',
      workspaceRoot: '/root',
      requireRegisteredTaskRoot: true,
    }));
    fixture.destroy();
  });

  it('shows the backend message and an Open-in-editor button for an unreadable text-file', async () => {
    call.mockResolvedValue({
      success: true,
      data: {
        success: false,
        reason: 'binary',
        error: 'This file could not be shown as text.',
        absolutePath: '/root/image.bin',
        externalOpenAllowed: true,
      },
    });
    const fixture = TestBed.createComponent(DisplayFileViewerComponent);
    fixture.componentRef.setInput('file', { ...file, kind: 'text-file' as const, path: 'image.bin' });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('This file could not be shown as text.');
    expect(host.querySelector('[data-testid="open-in-button"]')).not.toBeNull();
    fixture.destroy();
  });

  it('hides Open in editor when the backend disallows an external open', async () => {
    call.mockResolvedValue({
      success: true,
      data: { success: false, reason: 'not-found', error: 'File not found.', externalOpenAllowed: false },
    });
    const fixture = TestBed.createComponent(DisplayFileViewerComponent);
    fixture.componentRef.setInput('file', { ...file, kind: 'text-file' as const, path: 'missing.ts' });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="open-in-button"]')).toBeNull();
    fixture.destroy();
  });

  it('confirms before opening an outside-workspace text-file externally (issue #1524)', async () => {
    call.mockResolvedValue({
      success: true,
      data: {
        success: false,
        reason: 'outside-roots',
        error: 'This file is outside the open workspaces.',
        absolutePath: 'C:\\outside\\blocked.ts',
        externalOpenAllowed: true,
      },
    });
    const fixture = TestBed.createComponent(DisplayFileViewerComponent);
    fixture.componentRef.setInput('file', { ...file, kind: 'text-file' as const, path: 'C:\\outside\\blocked.ts' });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    host.querySelector<HTMLButtonElement>('[data-testid="open-in-primary"]')?.click();
    fixture.detectChanges();
    expect(openLinkedFile).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alertdialog"]')?.textContent).toContain('blocked.ts');
    host.querySelector<HTMLButtonElement>('[data-testid="git-confirm-confirm"]')?.click();
    fixture.detectChanges();
    expect(openLinkedFile).toHaveBeenCalledWith(
      expect.objectContaining({ target: 'kiro', path: 'C:\\outside\\blocked.ts' }),
    );
    fixture.destroy();
  });

  it('drops a pending external-open confirm when the file changes before it is answered', async () => {
    call.mockResolvedValue({
      success: true,
      data: {
        success: false,
        reason: 'outside-roots',
        error: 'This file is outside the open workspaces.',
        absolutePath: 'C:\\outside\\blocked.ts',
        externalOpenAllowed: true,
      },
    });
    const fixture = TestBed.createComponent(DisplayFileViewerComponent);
    fixture.componentRef.setInput('file', { ...file, kind: 'text-file' as const, path: 'C:\\outside\\blocked.ts' });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    host.querySelector<HTMLButtonElement>('[data-testid="open-in-primary"]')?.click();
    fixture.detectChanges();
    expect(openLinkedFile).not.toHaveBeenCalled();

    call.mockResolvedValue({
      success: true,
      data: {
        success: true,
        absolutePath: '/root/src/other.ts',
        workspaceRoot: '/root',
        relativePath: 'src/other.ts',
        content: 'ok',
        sizeBytes: 2,
        encoding: 'utf-8',
        sha256: 'c'.repeat(64),
        bom: false,
      },
    });
    fixture.componentRef.setInput('file', { ...file, kind: 'text-file' as const, path: 'src/other.ts' });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    // The confirm dialog belonged to the file that changed; confirming it
    // now must not open the stale, no-longer-displayed path.
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    host.querySelector<HTMLButtonElement>('[data-testid="git-confirm-confirm"]')?.click();
    fixture.detectChanges();
    expect(openLinkedFile).not.toHaveBeenCalled();
    fixture.destroy();
  });

  it(`renders only the first ${MAX_RENDERED_TEXT_LINES} lines of a long text-file, with a notice`, async () => {
    call.mockResolvedValue(textReply(numberedLines(MAX_RENDERED_TEXT_LINES + 1_000)));
    const fixture = TestBed.createComponent(DisplayFileViewerComponent);
    fixture.componentRef.setInput('file', { ...file, kind: 'text-file' as const, path: 'src/big.ts' });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    expect(host.querySelectorAll('[data-line]')).toHaveLength(MAX_RENDERED_TEXT_LINES);
    expect(host.querySelector(`[data-line="${MAX_RENDERED_TEXT_LINES}"]`)?.textContent).toBe(`L${MAX_RENDERED_TEXT_LINES}`);
    expect(host.querySelector(`[data-line="${MAX_RENDERED_TEXT_LINES + 1}"]`)).toBeNull();
    expect(host.querySelector('[data-testid="text-file-truncated"]')?.textContent?.trim()).toBe(
      'Showing the first 5,000 of 6,000 lines. Open in editor to see the full file.',
    );
    fixture.destroy();
  });

  it('renders a window containing a linked line beyond the cap, with its real line numbers', async () => {
    call.mockResolvedValue(textReply(numberedLines(MAX_RENDERED_TEXT_LINES + 1_000)));
    const fixture = TestBed.createComponent(DisplayFileViewerComponent);
    fixture.componentRef.setInput('file', { ...file, kind: 'text-file' as const, path: 'src/big.ts', line: 5_800 });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    expect(host.querySelectorAll('[data-line]')).toHaveLength(MAX_RENDERED_TEXT_LINES);
    const linked = host.querySelector('[data-line="5800"]');
    expect(linked?.textContent).toBe('L5800');
    expect(linked?.classList.contains('bg-warning/20')).toBe(true);
    expect(host.querySelector('[data-line="1000"]')).toBeNull();
    expect(host.querySelector('[data-line="1001"]')?.textContent).toBe('L1001');
    expect(host.querySelector('[data-testid="text-file-truncated"]')?.textContent?.trim()).toBe(
      'Showing lines 1,001–6,000 of 6,000. Open in editor to see the full file.',
    );
    fixture.destroy();
  });

  it('shows no truncation notice for a text-file within the cap', async () => {
    call.mockResolvedValue(textReply(numberedLines(3)));
    const fixture = TestBed.createComponent(DisplayFileViewerComponent);
    fixture.componentRef.setInput('file', { ...file, kind: 'text-file' as const, path: 'src/big.ts' });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="text-file-truncated"]')).toBeNull();
    fixture.destroy();
  });

  it.each(['video-file', 'audio-file'] as const)('shows the retryable error when %s cannot play', async kind => {
    const binaryKind = kind === 'video-file' ? 'video' : 'audio';
    call.mockResolvedValue({ success: true, data: { success: true, kind: binaryKind, mime: `${binaryKind}/mp4`, dataBase64: 'AA==' } });
    const fixture = TestBed.createComponent(DisplayFileViewerComponent);
    fixture.componentRef.setInput('file', { ...file, kind });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    host.querySelector(binaryKind)?.dispatchEvent(new Event('error'));
    fixture.detectChanges();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('could not be played');
    expect(host.querySelector(binaryKind)).toBeNull();
    const retryButton = host.querySelector<HTMLButtonElement>('[role="alert"] button');
    expect(retryButton?.textContent).toContain('Retry');
    retryButton?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(call).toHaveBeenCalledTimes(2);
    expect(host.querySelector(binaryKind)).not.toBeNull();
    fixture.destroy();
  });

  it('shows a failed Open in editor launch in the viewer, and dismisses it', async () => {
    call.mockResolvedValue(textReply('one'));
    openLinkedFile.mockImplementation(async () => {
      launchStatus.set({ kind: 'error', message: 'Kiro is not installed.' });
      return false;
    });
    const fixture = TestBed.createComponent(DisplayFileViewerComponent);
    fixture.componentRef.setInput('file', { ...file, kind: 'text-file' as const, path: 'src/big.ts' });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    host.querySelector<HTMLButtonElement>('[data-testid="open-in-primary"]')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    const alert = host.querySelector('[data-testid="open-in-error"]');
    expect(alert?.getAttribute('role')).toBe('alert');
    expect(alert?.textContent).toContain('Kiro is not installed.');
    alert?.querySelector<HTMLButtonElement>('button')?.click();
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="open-in-error"]')).toBeNull();
    fixture.destroy();
  });

  it('shows a failed launch after an outside-workspace confirm', async () => {
    call.mockResolvedValue({
      success: true,
      data: {
        success: false,
        reason: 'outside-roots',
        error: 'This file is outside the open workspaces.',
        absolutePath: 'C:\\outside\\blocked.ts',
        externalOpenAllowed: true,
      },
    });
    openLinkedFile.mockResolvedValue(false);
    const fixture = TestBed.createComponent(DisplayFileViewerComponent);
    fixture.componentRef.setInput('file', { ...file, kind: 'text-file' as const, path: 'C:\\outside\\blocked.ts' });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    host.querySelector<HTMLButtonElement>('[data-testid="open-in-primary"]')?.click();
    fixture.detectChanges();
    host.querySelector<HTMLButtonElement>('[data-testid="git-confirm-confirm"]')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    expect(host.querySelector('[data-testid="open-in-error"]')?.textContent).toContain(
      'The file could not be opened in the editor.',
    );
    fixture.destroy();
  });

  it('opens an in-workspace text-file externally without a confirm step', async () => {
    call.mockResolvedValue({
      success: true,
      data: {
        success: true,
        absolutePath: '/root/src/a.ts',
        workspaceRoot: '/root',
        relativePath: 'src/a.ts',
        content: 'one',
        sizeBytes: 3,
        encoding: 'utf-8',
        sha256: 'a'.repeat(64),
        bom: false,
      },
    });
    const fixture = TestBed.createComponent(DisplayFileViewerComponent);
    fixture.componentRef.setInput('file', { ...file, kind: 'text-file' as const, path: 'src/a.ts' });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    fixture.nativeElement.querySelector<HTMLButtonElement>('[data-testid="open-in-primary"]')?.click();
    fixture.detectChanges();
    expect(openLinkedFile).toHaveBeenCalledWith(
      expect.objectContaining({ target: 'kiro', path: '/root/src/a.ts' }),
    );
    expect(fixture.nativeElement.querySelector('[role="alertdialog"]')).toBeNull();
    fixture.destroy();
  });

  it('revokes the blob URL when the viewer closes', async () => {
    call.mockResolvedValue({ success: true, data: { success: true, kind: 'image', mime: 'image/png', dataBase64: 'AA==' } });
    const fixture = TestBed.createComponent(DisplayFileViewerComponent);
    fixture.componentRef.setInput('file', file);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.destroy();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview');
  });

  it('shows a retryable error when the read fails', async () => {
    call.mockResolvedValue({ success: true, data: { success: false, reason: 'not-found' } });
    const fixture = TestBed.createComponent(DisplayFileViewerComponent);
    fixture.componentRef.setInput('file', file);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('button')?.textContent).toContain('Retry');
    fixture.destroy();
  });

  it.each([undefined, ''])('omits an empty or unknown workspace root (%s) from the file RPC', async workspaceRoot => {
    call.mockResolvedValue({ success: true, data: { success: true, kind: 'image', mime: 'image/png', dataBase64: 'AA==' } });
    const fixture = TestBed.createComponent(DisplayFileViewerComponent);
    fixture.componentRef.setInput('file', { ...file, workspaceRoot });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(call.mock.calls[0][1]).not.toHaveProperty('workspaceRoot');
    fixture.destroy();
  });
});
