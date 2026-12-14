/**
 * Neither picker may write the user's absolute file paths into the log. The
 * log is kept on disk and goes into bug reports, while the picked paths are
 * the user's private directory layout (TASK_2026_2470).
 */
import 'reflect-metadata';
import { MAX_IMAGE_SIZE_BYTES } from '@ptah-extension/shared';

import {
  FilePickerRpcHandlers,
  ImagePickerRpcHandlers,
} from './file-rpc.handlers';

jest.mock('fs/promises', () => ({ ...jest.requireActual('fs/promises') }));
/** The mocked module object. Spy here: `import * as fs` has non-configurable getters. */
const fsModule = jest.requireMock<typeof import('fs/promises')>('fs/promises');

type RpcMethod = (params?: unknown) => Promise<unknown>;

/** A directory the user would not want in a log, and never a real path. */
const PRIVATE_DIR = '/fake/private/dir';
const PICKED = `${PRIVATE_DIR}/photo.png`;

/**
 * Everything a logger mock received, as one searchable string. `Error` fields
 * are non-enumerable, so a plain `JSON.stringify` of the calls drops the
 * message and the stack and would pass whatever the handler logged.
 */
function loggedText(...calls: readonly unknown[][]): string {
  return JSON.stringify(calls, (_key, value: unknown) =>
    value instanceof Error
      ? { name: value.name, message: value.message, stack: value.stack }
      : value,
  );
}

describe('ImagePickerRpcHandlers — file:pick-images', () => {
  const warn = jest.fn();
  const error = jest.fn();
  const openFiles = jest.fn<Promise<readonly string[]>, [unknown]>();

  function build(): RpcMethod {
    const methods = new Map<string, RpcMethod>();
    new ImagePickerRpcHandlers(
      { warn, error } as never,
      {
        registerMethod: (name: string, handler: RpcMethod) =>
          methods.set(name, handler),
      } as never,
      { openFiles } as never,
    ).register();
    const method = methods.get('file:pick-images');
    if (!method) throw new Error('file:pick-images was not registered');
    return method;
  }

  /** Everything this handler logged, as one searchable string. */
  function logged(): string {
    return loggedText(warn.mock.calls, error.mock.calls);
  }

  beforeEach(() => {
    jest.restoreAllMocks();
    warn.mockClear();
    error.mockClear();
    openFiles.mockReset().mockResolvedValue([PICKED]);
  });

  it('names an oversized file by its basename only', async () => {
    jest
      .spyOn(fsModule, 'stat')
      .mockResolvedValue({ size: MAX_IMAGE_SIZE_BYTES + 1 } as never);

    await expect(build()()).resolves.toEqual({ images: [] });

    expect(warn).toHaveBeenCalledWith(
      'RPC: file:pick-images skipping oversized file',
      { name: 'photo.png', size: MAX_IMAGE_SIZE_BYTES + 1 },
    );
    expect(logged()).not.toContain(PRIVATE_DIR);
  });

  it('names an unsupported image by its basename only', async () => {
    jest.spyOn(fsModule, 'stat').mockResolvedValue({ size: 64 } as never);
    jest
      .spyOn(fsModule, 'readFile')
      .mockResolvedValue(Buffer.from('not an image at all'));

    await expect(build()()).resolves.toEqual({ images: [] });

    expect(warn).toHaveBeenCalledWith(
      'RPC: file:pick-images skipping unsupported image (no matching magic bytes)',
      { name: 'photo.png' },
    );
    expect(logged()).not.toContain(PRIVATE_DIR);
  });

  it('keeps the failed path out of the log and still answers', async () => {
    const failure = Object.assign(
      new Error(`ENOENT: no such file or directory, open '${PICKED}'`),
      { code: 'ENOENT' },
    );
    failure.name = 'Error';
    jest.spyOn(fsModule, 'stat').mockRejectedValue(failure);

    await expect(build()()).resolves.toEqual({ images: [] });

    expect(error).toHaveBeenCalledTimes(1);
    const [message, loggedError] = error.mock.calls[0] as [string, Error];
    expect(message).toBe('RPC: file:pick-images failed');
    expect(loggedError.message).toBe('Error');
    expect(logged()).not.toContain(PRIVATE_DIR);
    expect(logged()).not.toContain('photo.png');
  });

  it('drops a hostile error name that quotes the path', async () => {
    const failure = new Error('read failed');
    // `name` is set by whoever threw, so it is untrusted input too.
    failure.name = `Error at ${PICKED}`;
    jest.spyOn(fsModule, 'stat').mockRejectedValue(failure);

    await expect(build()()).resolves.toEqual({ images: [] });

    const [, loggedError] = error.mock.calls[0] as [string, Error];
    expect(loggedError.message).toBe('other');
    expect(logged()).not.toContain(PRIVATE_DIR);
  });

  it('attaches a supported image under the cap by its basename', async () => {
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(8),
    ]);
    jest.spyOn(fsModule, 'stat').mockResolvedValue({ size: png.length } as never);
    jest.spyOn(fsModule, 'readFile').mockResolvedValue(png);

    await expect(build()()).resolves.toEqual({
      images: [
        {
          data: png.toString('base64'),
          mediaType: 'image/png',
          name: 'photo.png',
        },
      ],
    });
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });
});

describe('FilePickerRpcHandlers — file:pick', () => {
  const error = jest.fn();
  const openFiles = jest.fn<Promise<readonly string[]>, [unknown]>();

  function build(): RpcMethod {
    const methods = new Map<string, RpcMethod>();
    new FilePickerRpcHandlers(
      { error } as never,
      {
        registerMethod: (name: string, handler: RpcMethod) =>
          methods.set(name, handler),
      } as never,
      { openFiles } as never,
    ).register();
    const method = methods.get('file:pick');
    if (!method) throw new Error('file:pick was not registered');
    return method;
  }

  beforeEach(() => {
    jest.restoreAllMocks();
    error.mockClear();
    openFiles.mockReset();
  });

  it('keeps the failed path out of the log and still answers', async () => {
    openFiles.mockRejectedValue(
      Object.assign(
        new Error(`EACCES: permission denied, open '${PICKED}'`),
        { code: 'EACCES' },
      ),
    );

    await expect(build()()).resolves.toEqual({ files: [] });

    expect(error).toHaveBeenCalledTimes(1);
    const [message, loggedError] = error.mock.calls[0] as [string, Error];
    expect(message).toBe('RPC: file:pick failed');
    expect(loggedError.message).toBe('Error');
    expect(loggedText(error.mock.calls)).not.toContain(PRIVATE_DIR);
  });

  it('still reports the picked paths to the caller', async () => {
    openFiles.mockResolvedValue([PICKED]);
    jest.spyOn(fsModule, 'stat').mockResolvedValue({ size: 12 } as never);

    await expect(build()()).resolves.toEqual({
      files: [{ path: PICKED, size: 12 }],
    });
    expect(error).not.toHaveBeenCalled();
  });
});
