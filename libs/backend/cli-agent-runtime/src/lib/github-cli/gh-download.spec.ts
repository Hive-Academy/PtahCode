import { createHash } from 'node:crypto';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { downloadGh, ghRequest } from './gh-download';
import { ghRelease } from './gh-release-catalog';
import type { GhRequestPort } from './github-ports';

const payload = Buffer.from('fixture archive');
const release = ghRelease('linux', 'x64');
if (!release) throw new Error('Missing Linux fixture release');
const asset = {
  ...release,
  bytes: payload.length,
  sha256: createHash('sha256').update(payload).digest('hex'),
};
async function run(port: GhRequestPort, pin = asset) {
  const dir = await mkdtemp(join(tmpdir(), 'gh-transfer-'));
  const fd = await open(join(dir, 'archive'), 'wx');
  try {
    await downloadGh(pin, fd, new AbortController().signal, port);
  } finally {
    await fd.close();
    await rm(dir, { recursive: true });
  }
}
async function* body() {
  yield payload;
}

describe('downloadGh', () => {
  it.each([
    'http://release-assets.githubusercontent.com/a',
    'https://example.org/a',
    'https://release-assets.githubusercontent.com:444/a',
    'https://user@release-assets.githubusercontent.com/a',
    'https://github.com/other/release',
  ])('refuses redirect %s before contact', async (location) => {
    const request = jest.fn(async () => ({
      status: 302,
      location,
      body: body(),
    }));
    await expect(run({ request })).rejects.toThrow(/^download$/);
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('refuses the fourth redirect and omits signed addresses from errors', async () => {
    const request = jest.fn(async () => ({
      status: 302,
      location:
        'https://release-assets.githubusercontent.com/file?sig=synthetic',
      body: body(),
    }));
    await expect(run({ request })).rejects.toThrow(/^download$/);
    expect(request).toHaveBeenCalledTimes(4);
  });
  it('accepts verified bytes and sends only an address and cancellation signal', async () => {
    const request = jest.fn(async () => ({ status: 200, body: body() }));
    await run({ request });
    expect(request).toHaveBeenCalledWith(asset.url, expect.any(AbortSignal));
  });
  it.each([
    { bytes: payload.length + 1 },
    { bytes: 1 },
    { sha256: '0'.repeat(64) },
  ])('refuses mismatched pin %j', async (delta) => {
    await expect(
      run(
        { request: async () => ({ status: 200, body: body() }) },
        { ...asset, ...delta },
      ),
    ).rejects.toThrow(/^integrity$/);
  });
  it('uses a single credential-free HTTPS request with no cookie headers', async () => {
    const transport = jest.spyOn(https, 'get').mockImplementation(() => {
      const req = new EventEmitter();
      queueMicrotask(() =>
        req.emit('error', new Error('sensitive transport details')),
      );
      return req as ReturnType<typeof https.get>;
    });
    try {
      await expect(run(ghRequest)).rejects.toThrow(/^download$/);
      expect(transport).toHaveBeenCalledWith(
        asset.url,
        { agent: false, signal: expect.any(AbortSignal) },
        expect.any(Function),
      );
    } finally {
      transport.mockRestore();
    }
  });
  it('maps each asset to its recorded member', () => {
    for (const arch of ['x64', 'arm64'] as const) {
      expect(ghRelease('win32', arch)?.member).toBe('bin/gh.exe');
      for (const [platform, name] of [
        ['linux', 'linux'],
        ['darwin', 'macOS'],
      ] as const)
        expect(ghRelease(platform, arch)?.member).toBe(
          `gh_2.108.0_${name}_${arch === 'x64' ? 'amd64' : arch}/bin/gh`,
        );
    }
    expect(ghRelease('linux', 'ia32')).toBeUndefined();
  });
});
