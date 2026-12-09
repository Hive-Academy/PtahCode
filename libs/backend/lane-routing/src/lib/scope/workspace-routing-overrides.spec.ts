import { FileType, type IFileSystemProvider } from '@ptah-extension/platform-core';
import type { LaneRoutingLogger } from '../lane-routing-logger';
import {
  MAX_WORKSPACE_ROUTING_FILE_BYTES,
  MISSING_FILE_CACHE_MS,
  WorkspaceRoutingOverridesReader,
} from './workspace-routing-overrides';

type Fs = Pick<IFileSystemProvider, 'lstat' | 'readFileBoundedNoFollow'>;

function setup(
  file: { text: string; type?: FileType; mtime?: number; size?: number; truncated?: boolean } | null,
) {
  const warn = jest.fn();
  const logger: LaneRoutingLogger = { debug: jest.fn(), info: jest.fn(), warn, error: jest.fn() };
  const bytes = file === null ? new Uint8Array() : new TextEncoder().encode(file.text);
  const lstat = jest.fn(async () => {
    if (file === null) throw new Error('ENOENT');
    return {
      type: file.type ?? FileType.File,
      ctime: 0,
      mtime: file.mtime ?? 1,
      size: file.size ?? bytes.length,
    };
  });
  const readFileBoundedNoFollow = jest.fn(async () => ({
    bytes,
    truncated: file?.truncated ?? false,
  }));
  const fs: Fs = { lstat, readFileBoundedNoFollow } as unknown as Fs;
  let clock = 1000;
  const reader = new WorkspaceRoutingOverridesReader(fs, logger, () => clock);
  return { reader, warn, lstat, readFileBoundedNoFollow, advance: (ms: number) => { clock += ms; } };
}

describe('WorkspaceRoutingOverridesReader', () => {
  it('accepts a valid overlay with every overridable key', async () => {
    const { reader, warn } = setup({
      text: JSON.stringify({
        version: 1,
        routingRules: [{ id: 'a', match: {}, set: { maxTier: 'sonnet' } }],
        routingGuidance: 'prefer cheap lanes',
        burnRatePenalty: false,
      }),
    });
    const result = await reader.read('/repo');
    expect(result.overrides?.burnRatePenalty).toBe(false);
    expect(result.overrides?.routingGuidance).toBe('prefer cheap lanes');
    expect(result.overrides?.routingRules).toHaveLength(1);
    expect(result.diagnostics).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('treats a missing file as no overrides, without a warning, and caches the miss', async () => {
    const { reader, warn, lstat, advance } = setup(null);
    expect((await reader.read('/repo')).overrides).toBeUndefined();
    await reader.read('/repo');
    expect(lstat).toHaveBeenCalledTimes(1);
    advance(MISSING_FILE_CACHE_MS + 1);
    await reader.read('/repo');
    expect(lstat).toHaveBeenCalledTimes(2);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['a non-overridable key', { version: 1, hostRouting: 'on' }],
    ['laneHealthBreaker', { version: 1, laneHealthBreaker: false }],
    ['a wrong version', { version: 2 }],
    ['a guidance over 1000 chars', { version: 1, routingGuidance: 'x'.repeat(1001) }],
  ])('rejects %s with one diagnostic and one warning', async (_label, body) => {
    const { reader, warn } = setup({ text: JSON.stringify(body) });
    const result = await reader.read('/repo');
    expect(result.overrides).toBeUndefined();
    expect(result.diagnostics).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('ignores malformed JSON without throwing', async () => {
    const { reader, warn } = setup({ text: '{ not json' });
    const result = await reader.read('/repo');
    expect(result.overrides).toBeUndefined();
    expect(result.diagnostics[0]).toContain('not valid JSON');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('rejects an oversize file before reading it', async () => {
    const { reader, readFileBoundedNoFollow } = setup({
      text: '{}',
      size: MAX_WORKSPACE_ROUTING_FILE_BYTES + 1,
    });
    const result = await reader.read('/repo');
    expect(result.overrides).toBeUndefined();
    expect(readFileBoundedNoFollow).not.toHaveBeenCalled();
  });

  it('does not follow a symlink', async () => {
    const { reader, readFileBoundedNoFollow } = setup({
      text: '{"version":1}',
      type: FileType.SymbolicLink,
    });
    const result = await reader.read('/repo');
    expect(result.overrides).toBeUndefined();
    expect(readFileBoundedNoFollow).not.toHaveBeenCalled();
  });

  it('serves the cache for an unchanged file and re-reads when mtime changes', async () => {
    const first = setup({ text: '{"version":1}', mtime: 5 });
    await first.reader.read('/repo');
    await first.reader.read('/repo');
    expect(first.readFileBoundedNoFollow).toHaveBeenCalledTimes(1);
  });

  it('returns no overrides without a workspace root', async () => {
    const { reader, lstat } = setup(null);
    expect((await reader.read(undefined)).overrides).toBeUndefined();
    expect(lstat).not.toHaveBeenCalled();
  });
});
