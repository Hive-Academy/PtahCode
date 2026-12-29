import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService, VSCodeService } from '@ptah-extension/core';
import { FilePickerService } from './file-picker.service';
import { ComposerAttachmentsService } from './composer-attachments.service';

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lZkAAAAASUVORK5CYII=';
const image = new File(
  [Uint8Array.from(atob(png), (char) => char.charCodeAt(0))],
  'image.png',
  { type: 'image/png' },
);
const browserFileReader = globalThis.FileReader;

describe('ComposerAttachmentsService', () => {
  let service: ComposerAttachmentsService;
  let call: jest.Mock;
  beforeEach(() => {
    globalThis.FileReader = class {
      result: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL(file: File): void {
        const data = file.type === 'image/svg+xml' ? 'PHN2Zy8+' : png;
        this.result = `data:${file.type};base64,${data}`;
        this.onload?.();
      }
    } as unknown as typeof FileReader;
    call = jest.fn();
    TestBed.configureTestingModule({
      providers: [
        ComposerAttachmentsService,
        { provide: ClaudeRpcService, useValue: { call } },
        {
          provide: FilePickerService,
          useValue: { isFileSupported: () => true },
        },
      ],
    });
    service = TestBed.inject(ComposerAttachmentsService);
  });
  afterEach(() => {
    globalThis.FileReader = browserFileReader;
  });

  it('pastes and drops supported images, removes and clears them', () => {
    const preventDefault = jest.fn();
    service.onPaste({
      clipboardData: { items: [{ type: 'image/png', getAsFile: () => image }] },
      preventDefault,
    } as unknown as ClipboardEvent);
    expect(preventDefault).toHaveBeenCalled();
    expect(service.images()).toHaveLength(1);
    const firstId = service.images()[0].id;
    service.onDrop({
      dataTransfer: { files: [image] },
      preventDefault,
      stopPropagation: jest.fn(),
    } as unknown as DragEvent);
    expect(service.images()).toHaveLength(2);
    expect(service.toSendOptions().images).toEqual([
      { data: png, mediaType: 'image/png' },
      { data: png, mediaType: 'image/png' },
    ]);
    service.remove(firstId);
    expect(service.images()).toHaveLength(1);
    service.clear();
    expect(service.images()).toHaveLength(0);
    expect(service.toSendOptions()).toEqual({
      files: undefined,
      images: undefined,
    });
  });

  it('rejects oversized and unsupported images with a visible error', () => {
    const oversized = new File(
      [new Uint8Array(5 * 1024 * 1024 + 1)],
      'huge.png',
      { type: 'image/png' },
    );
    service.onDrop({
      dataTransfer: { files: [oversized] },
      preventDefault: jest.fn(),
      stopPropagation: jest.fn(),
    } as unknown as DragEvent);
    expect(service.error()).toContain('5MB');
    service.onDrop({
      dataTransfer: {
        files: [new File(['<svg/>'], 'bad.svg', { type: 'image/svg+xml' })],
      },
      preventDefault: jest.fn(),
      stopPropagation: jest.fn(),
    } as unknown as DragEvent);
    expect(service.images()).toHaveLength(0);
    expect(service.error()).toContain('Unsupported');
  });

  it('lets text drops reach the textarea and reports unsupported files', () => {
    const preventDefault = jest.fn();
    const stopPropagation = jest.fn();
    service.onDrop({
      dataTransfer: { files: [], getData: () => 'plain text' },
      preventDefault,
      stopPropagation,
    } as unknown as DragEvent);
    expect(preventDefault).not.toHaveBeenCalled();
    expect(service.error()).toBeNull();
    service.onDrop({
      dataTransfer: {
        files: [new File(['x'], 'notes.txt', { type: 'text/plain' })],
      },
      preventDefault,
      stopPropagation,
    } as unknown as DragEvent);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(stopPropagation).toHaveBeenCalledTimes(1);
    expect(service.error()).toContain('Unsupported');
    service.onDrop({
      dataTransfer: { files: [image] },
      preventDefault,
      stopPropagation,
    } as unknown as DragEvent);
    expect(preventDefault).toHaveBeenCalledTimes(2);
    expect(stopPropagation).toHaveBeenCalledTimes(2);
  });

  it('prevents browser navigation for a non-image file drop', () => {
    const event = new Event('drop', {
      bubbles: true,
      cancelable: true,
    }) as DragEvent;
    Object.defineProperty(event, 'dataTransfer', {
      value: {
        files: [new File(['pdf'], 'notes.pdf', { type: 'application/pdf' })],
      },
    });
    service.onDrop(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it('tracks pending reads and preserves attachments added after the send snapshot', () => {
    let finishRead!: () => void;
    globalThis.FileReader = class {
      result: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL(file: File): void {
        finishRead = () => {
          this.result = `data:${file.type};base64,${png}`;
          this.onload?.();
        };
      }
    } as unknown as typeof FileReader;
    service.onPaste({
      clipboardData: { items: [{ type: 'image/png', getAsFile: () => image }] },
      preventDefault: jest.fn(),
    } as unknown as ClipboardEvent);
    expect(service.pendingReads()).toBe(1);
    expect(service.toSendOptions().images).toBeUndefined();
    finishRead();
    expect(service.pendingReads()).toBe(0);
    service.files.set([
      {
        path: '/ws/first.md',
        name: 'first.md',
        size: 12,
        type: 'text',
        isLarge: false,
        tokenEstimate: 3,
      },
    ]);
    const snapshot = service.snapshotForSend();
    expect(snapshot.options.files).toEqual(['/ws/first.md']);
    service.addFile({
      path: '/ws/later.md',
      name: 'later.md',
      size: 12,
      type: 'text',
      isLarge: false,
      tokenEstimate: 3,
    });
    service.images.update((images) => [
      ...images,
      { ...images[0]!, id: 'later-image' },
    ]);
    snapshot.removeSent();
    expect(service.files().map((file) => file.path)).toEqual(['/ws/later.md']);
    expect(service.images().map((entry) => entry.id)).toEqual(['later-image']);
    snapshot.restoreSent();
    expect(service.files().map((file) => file.path)).toEqual([
      '/ws/first.md',
      '/ws/later.md',
    ]);
    expect(service.images().map((entry) => entry.id)).toHaveLength(2);
    expect(service.images()[1]!.id).toBe('later-image');
    snapshot.restoreSent();
    expect(service.files()).toHaveLength(2);
    expect(service.images()).toHaveLength(2);
  });

  it('picks files and images, deduplicates paths, and serializes send options', async () => {
    call.mockResolvedValueOnce({
      success: true,
      data: {
        files: [
          { path: '/ws/brief.md', size: 12 },
          { path: '/ws/brief.md', size: 12 },
        ],
      },
    });
    call.mockResolvedValueOnce({
      success: true,
      data: {
        images: [{ name: 'image.png', mediaType: 'image/png', data: png }],
      },
    });
    await service.pickFiles();
    await service.pickImages();
    const options = { timeout: 10 * 60_000, signal: expect.any(AbortSignal) };
    expect(call).toHaveBeenNthCalledWith(
      1,
      'file:pick',
      { multiple: true },
      options,
    );
    expect(call).toHaveBeenNthCalledWith(
      2,
      'file:pick-images',
      { multiple: true },
      options,
    );
    expect(service.files()).toHaveLength(1);
    expect(service.toSendOptions()).toEqual({
      files: ['/ws/brief.md'],
      images: [{ data: png, mediaType: 'image/png' }],
    });
    service.remove('/ws/brief.md');
    expect(service.files()).toHaveLength(0);
  });

  it('shows the rejection message when the picker reports too many images', async () => {
    call.mockResolvedValueOnce({
      success: true,
      data: {
        images: [],
        error: 'Too many images selected (12). Maximum is 10.',
      },
    });
    await service.pickImages();
    expect(service.images()).toHaveLength(0);
    expect(service.error()).toBe(
      'Too many images selected (12). Maximum is 10.',
    );
  });

  describe('pending picks', () => {
    type Reply = {
      success: boolean;
      data?: { files: { path: string; size: number }[] };
    };
    const picked: Reply = {
      success: true,
      data: { files: [{ path: '/ws/late.md', size: 1 }] },
    };
    const deferred = (): {
      promise: Promise<Reply>;
      resolve: (reply: Reply) => void;
    } => {
      let resolve: (reply: Reply) => void = () => undefined;
      const promise = new Promise<Reply>((done) => {
        resolve = done;
      });
      return { promise, resolve };
    };
    const signalOf = (index: number): AbortSignal =>
      call.mock.calls[index][2].signal;

    it('drops a late reply after the draft changes or the composer is destroyed', async () => {
      const first = deferred();
      call.mockReturnValueOnce(first.promise);
      const switched = service.pickFiles();
      service.restore([], []);
      expect(signalOf(0).aborted).toBe(true);
      first.resolve(picked);
      await switched;

      const second = deferred();
      call.mockReturnValueOnce(second.promise);
      const destroyed = service.pickFiles();
      service.ngOnDestroy();
      expect(signalOf(1).aborted).toBe(true);
      second.resolve(picked);
      await destroyed;

      expect(service.files()).toEqual([]);
      expect(service.error()).toBeNull();
    });

    it('blocks a second pick at first, then replaces a pick the host never answered', async () => {
      const now = jest.spyOn(Date, 'now').mockReturnValue(1_000);
      const stalled = deferred();
      call.mockReturnValueOnce(stalled.promise);
      const first = service.pickFiles();
      await service.pickFiles();
      expect(call).toHaveBeenCalledTimes(1);

      now.mockReturnValue(1_000 + 30_000);
      call.mockResolvedValueOnce({
        success: true,
        data: { files: [{ path: '/ws/retry.md', size: 1 }] },
      });
      await service.pickFiles();
      expect(signalOf(0).aborted).toBe(true);
      stalled.resolve(picked);
      await first;

      expect(service.files().map((file) => file.path)).toEqual([
        '/ws/retry.md',
      ]);
      now.mockRestore();
    });
  });
});

describe('ComposerAttachmentsService on a remote client (RT-06)', () => {
  const FILE_ID = '11111111-2222-4333-8444-555555555555';
  const IMAGE_ID = '66666666-7777-4888-9999-aaaaaaaaaaaa';
  let service: ComposerAttachmentsService;
  let call: jest.Mock;
  let upload: jest.Mock;
  let readAsDataURL: jest.Mock;

  /** A browser `File` whose `path` must never be read: a remote file has no host path. */
  function remoteFile(name: string, type: string, size = 3): File {
    const file = new File([new Uint8Array(size)], name, { type });
    Object.defineProperty(file, 'path', {
      get: () => {
        throw new Error('File.path was read');
      },
    });
    return file;
  }
  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  const hiddenInputs = () =>
    Array.from(
      document.body.querySelectorAll<HTMLInputElement>('input[type="file"]'),
    );
  function choose(input: HTMLInputElement, files: File[]): void {
    Object.defineProperty(input, 'files', { value: files, configurable: true });
    input.dispatchEvent(new Event('change'));
  }

  beforeEach(() => {
    call = jest.fn();
    readAsDataURL = jest.fn();
    globalThis.FileReader = class {
      readAsDataURL = readAsDataURL;
    } as unknown as typeof FileReader;
    upload = jest.fn((file: File, kind: 'image' | 'file') =>
      Promise.resolve(
        kind === 'image'
          ? {
              uploadId: IMAGE_ID,
              kind,
              size: file.size,
              mediaType: 'image/jpeg',
            }
          : { uploadId: FILE_ID, kind, size: file.size },
      ),
    );
    (window as unknown as { ptahUpload?: unknown }).ptahUpload = { upload };
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        ComposerAttachmentsService,
        { provide: ClaudeRpcService, useValue: { call } },
        {
          provide: FilePickerService,
          useValue: { isFileSupported: (path: string) => path.endsWith('.md') },
        },
        { provide: VSCodeService, useValue: { isRemoteClient: true } },
      ],
    });
    service = TestBed.inject(ComposerAttachmentsService);
  });
  afterEach(() => {
    service.ngOnDestroy();
    delete (window as unknown as { ptahUpload?: unknown }).ptahUpload;
    globalThis.FileReader = browserFileReader;
  });

  it('picks files through one hidden input, uploads them, and sends file refs, never the host dialog', async () => {
    const click = jest
      .spyOn(HTMLInputElement.prototype, 'click')
      .mockImplementation(() => undefined);
    await service.pickFiles();
    await service.pickFiles();
    expect(call).not.toHaveBeenCalled();
    const inputs = hiddenInputs();
    expect(inputs).toHaveLength(1);
    expect(inputs[0].multiple).toBe(true);
    expect(inputs[0].accept).toBe('');
    expect(inputs[0].style.display).toBe('none');
    expect(click).toHaveBeenCalledTimes(2);
    const notes = remoteFile('notes.md', 'text/markdown', 8);
    choose(inputs[0], [notes]);
    expect(service.pendingReads()).toBe(1);
    await flush();
    expect(upload).toHaveBeenCalledWith(notes, 'file', expect.any(AbortSignal));
    expect(service.pendingReads()).toBe(0);
    expect(service.files()).toEqual([
      expect.objectContaining({
        name: 'notes.md',
        size: 8,
        type: 'text',
        uploadId: FILE_ID,
        path: `ptah-upload:${FILE_ID}`,
      }),
    ]);
    expect(service.toSendOptions()).toEqual({
      files: [`ptah-upload:${FILE_ID}`],
      images: undefined,
    });
    service.ngOnDestroy();
    expect(hiddenInputs()).toHaveLength(0);
    click.mockRestore();
  });

  it('picks images through an image-only input and sends exactly { uploadId }', async () => {
    const click = jest
      .spyOn(HTMLInputElement.prototype, 'click')
      .mockImplementation(() => undefined);
    await service.pickImages();
    const [input] = hiddenInputs();
    expect(input.accept).toBe('image/*');
    expect(input.multiple).toBe(true);
    choose(input, [remoteFile('photo.jpg', 'image/jpeg')]);
    await flush();
    expect(call).not.toHaveBeenCalled();
    expect(readAsDataURL).not.toHaveBeenCalled();
    expect(service.images()).toEqual([
      expect.objectContaining({
        data: '',
        dataUrl: '',
        mediaType: 'image/jpeg',
        name: 'photo.jpg',
        uploadId: IMAGE_ID,
      }),
    ]);
    const images = service.toSendOptions().images ?? [];
    expect(images).toEqual([{ uploadId: IMAGE_ID }]);
    expect(Object.keys(images[0])).toEqual(['uploadId']);
    click.mockRestore();
  });

  it('uploads every dropped file, image or not, by its kind', async () => {
    const preventDefault = jest.fn();
    const photo = remoteFile('photo.png', 'image/png');
    const pdf = remoteFile('spec.pdf', 'application/pdf');
    service.onDrop({
      dataTransfer: { files: [photo, pdf] },
      preventDefault,
      stopPropagation: jest.fn(),
    } as unknown as DragEvent);
    await flush();
    expect(preventDefault).toHaveBeenCalled();
    expect(upload.mock.calls).toEqual([
      [photo, 'image', expect.any(AbortSignal)],
      [pdf, 'file', expect.any(AbortSignal)],
    ]);
    expect(readAsDataURL).not.toHaveBeenCalled();
    expect(service.error()).toBeNull();
    expect(service.toSendOptions()).toEqual({
      files: [`ptah-upload:${FILE_ID}`],
      images: [{ uploadId: IMAGE_ID }],
    });
  });

  it('reports a missing bridge, a failed upload, a bad reply and an oversized image without adding anything', async () => {
    service.onDrop({
      dataTransfer: {
        files: [remoteFile('huge.png', 'image/png', 5 * 1024 * 1024 + 1)],
      },
      preventDefault: jest.fn(),
      stopPropagation: jest.fn(),
    } as unknown as DragEvent);
    expect(service.error()).toContain('5MB');
    expect(upload).not.toHaveBeenCalled();

    delete (window as unknown as { ptahUpload?: unknown }).ptahUpload;
    service.onDrop({
      dataTransfer: { files: [remoteFile('a.pdf', 'application/pdf')] },
      preventDefault: jest.fn(),
      stopPropagation: jest.fn(),
    } as unknown as DragEvent);
    expect(service.error()).toBe(
      'Could not upload a.pdf. Reload the page and try again.',
    );

    (window as unknown as { ptahUpload?: unknown }).ptahUpload = { upload };
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    upload.mockRejectedValueOnce(new Error('Upload failed (HTTP 413)'));
    service.onDrop({
      dataTransfer: { files: [remoteFile('b.pdf', 'application/pdf')] },
      preventDefault: jest.fn(),
      stopPropagation: jest.fn(),
    } as unknown as DragEvent);
    await flush();
    expect(service.error()).toBe(
      'Could not upload b.pdf. Upload failed (HTTP 413).',
    );

    upload.mockResolvedValueOnce({
      uploadId: '../../etc/passwd',
      kind: 'file',
      size: 1,
    });
    service.onDrop({
      dataTransfer: { files: [remoteFile('c.pdf', 'application/pdf')] },
      preventDefault: jest.fn(),
      stopPropagation: jest.fn(),
    } as unknown as DragEvent);
    await flush();
    expect(service.error()).toBe('Could not upload c.pdf. Try again.');
    expect(service.files()).toEqual([]);
    expect(service.pendingReads()).toBe(0);
    warn.mockRestore();
  });

  it('drops an upload that finishes after the draft changed owner', async () => {
    let finish: (reply: unknown) => void = () => undefined;
    upload.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    service.onDrop({
      dataTransfer: { files: [remoteFile('late.pdf', 'application/pdf')] },
      preventDefault: jest.fn(),
      stopPropagation: jest.fn(),
    } as unknown as DragEvent);
    service.restore([], []);
    finish({ uploadId: FILE_ID, kind: 'file', size: 3 });
    await flush();
    expect(service.files()).toEqual([]);
    expect(service.pendingReads()).toBe(0);
  });

  describe('a draft change during an upload', () => {
    /** An upload that settles only when its signal aborts, as `fetch` does. */
    function hangUntilAborted(): void {
      upload.mockImplementationOnce(
        (_file: File, _kind: string, signal: AbortSignal) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () =>
              reject(
                new DOMException('The operation was aborted.', 'AbortError'),
              ),
            );
          }),
      );
    }
    const drop = (file: File) =>
      service.onDrop({
        dataTransfer: { files: [file] },
        preventDefault: jest.fn(),
        stopPropagation: jest.fn(),
      } as unknown as DragEvent);

    it('aborts the in-flight bridge upload and frees Send at once', () => {
      hangUntilAborted();
      drop(remoteFile('old.pdf', 'application/pdf'));
      const signal = upload.mock.calls[0][2] as AbortSignal;
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(signal.aborted).toBe(false);
      expect(service.pendingReads()).toBe(1);
      service.restore([], []);
      expect(signal.aborted).toBe(true);
      expect(service.pendingReads()).toBe(0);
    });

    it('adds nothing and shows no error for the aborted upload, and counts it only once', async () => {
      hangUntilAborted();
      drop(remoteFile('old.png', 'image/png'));
      hangUntilAborted();
      drop(remoteFile('old.pdf', 'application/pdf'));
      expect(service.pendingReads()).toBe(2);
      service.restore([], []);
      await flush();
      expect(service.pendingReads()).toBe(0);
      expect(service.files()).toEqual([]);
      expect(service.images()).toEqual([]);
      expect(service.error()).toBeNull();
    });

    it('keeps counting and completes an upload of the new draft', async () => {
      hangUntilAborted();
      drop(remoteFile('old.pdf', 'application/pdf'));
      service.restore([], []);
      const fresh = remoteFile('new.pdf', 'application/pdf');
      drop(fresh);
      expect(service.pendingReads()).toBe(1);
      await flush();
      const signal = upload.mock.calls[1][2] as AbortSignal;
      expect(signal.aborted).toBe(false);
      expect(service.pendingReads()).toBe(0);
      expect(service.files()).toEqual([
        expect.objectContaining({ name: 'new.pdf', uploadId: FILE_ID }),
      ]);
      expect(service.error()).toBeNull();
    });
  });

  it('completes an upload that no draft change supersedes, passing an unaborted signal', async () => {
    const photo = remoteFile('photo.png', 'image/png');
    service.onDrop({
      dataTransfer: { files: [photo] },
      preventDefault: jest.fn(),
      stopPropagation: jest.fn(),
    } as unknown as DragEvent);
    expect(service.pendingReads()).toBe(1);
    await flush();
    expect(upload).toHaveBeenCalledWith(
      photo,
      'image',
      expect.any(AbortSignal),
    );
    expect((upload.mock.calls[0][2] as AbortSignal).aborted).toBe(false);
    expect(service.pendingReads()).toBe(0);
    expect(service.images()).toEqual([
      expect.objectContaining({ name: 'photo.png', uploadId: IMAGE_ID }),
    ]);
    expect(service.error()).toBeNull();
  });
});
