// node --test scripts/landing/write-release-snapshot.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { RELEASES_API, trimReleases, writeSnapshot } from './write-release-snapshot.mjs';

const apiRelease = (tag, extra = {}) => ({
  tag_name: tag,
  name: `PtahCode ${tag}`,
  published_at: '2026-12-15T14:55:21Z',
  html_url: `https://github.com/Hive-Academy/PtahCode/releases/tag/${tag}`,
  body: 'long release notes',
  author: { login: 'someone' },
  assets: [{ name: 'Ptah-2.1.3.AppImage', size: 123, browser_download_url: 'https://example.invalid/a', uploader: {} }],
  ...extra,
});

test('keeps only the fields the download page reads, and drops drafts', () => {
  const out = trimReleases([apiRelease('electron-v2.1.3'), apiRelease('electron-v2.1.4', { draft: true })]);
  assert.deepEqual(out, [
    {
      tag_name: 'electron-v2.1.3',
      name: 'PtahCode electron-v2.1.3',
      published_at: '2026-12-15T14:55:21Z',
      html_url: 'https://github.com/Hive-Academy/PtahCode/releases/tag/electron-v2.1.3',
      assets: [{ name: 'Ptah-2.1.3.AppImage', size: 123, browser_download_url: 'https://example.invalid/a' }],
    },
  ]);
});

test('writes releases.json with the token when one is set', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-snapshot-'));
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return new Response(JSON.stringify([apiRelease('electron-v2.1.3')]), { status: 200 });
  };
  const result = await writeSnapshot(dir, { fetchImpl, token: 't0k' });
  assert.equal(seen.url, RELEASES_API);
  assert.equal(seen.init.headers.authorization, 'Bearer t0k');
  assert.equal(result.latest, 'electron-v2.1.3');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'releases.json'), 'utf8'))[0].tag_name, 'electron-v2.1.3');
});

test('a failed or empty API answer writes nothing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-snapshot-'));
  await assert.rejects(
    writeSnapshot(dir, { fetchImpl: async () => new Response('', { status: 403 }), token: '' }),
    /HTTP 403/,
  );
  await assert.rejects(
    writeSnapshot(dir, { fetchImpl: async () => new Response('[]', { status: 200 }), token: '' }),
    /no published releases/,
  );
  assert.equal(fs.existsSync(path.join(dir, 'releases.json')), false);
});

test('gives up on a stalled answer instead of holding up the build', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-snapshot-'));
  // Headers arrive, but the body never finishes.
  const stalled = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('[')); } });
  await assert.rejects(
    writeSnapshot(dir, { fetchImpl: async () => new Response(stalled, { status: 200 }), token: '', timeoutMs: 50 }),
    /no full answer within/,
  );
  assert.equal(fs.existsSync(path.join(dir, 'releases.json')), false);
});
