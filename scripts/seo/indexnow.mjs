// Tell IndexNow search engines (Bing, Yandex, Seznam, Naver; Bing feeds
// ChatGPT search and Copilot) that a site's pages changed, right after a
// deploy, instead of waiting for the next crawl.
//
//   node scripts/seo/indexnow.mjs --origin https://ptah.live --key-dir apps/ptah-landing-page/public
//
// The key is not a secret: IndexNow proves ownership by fetching
// <origin>/<key>.txt, which must contain the key. The key file lives in the
// site's public/ folder so every deploy serves it. The URL list comes from the
// live sitemap (following a sitemap index), so a new page is announced as
// soon as it is in the sitemap.
//
// This never fails a deploy on its own: callers run it with
// `continue-on-error`, and it exits 1 only so the step shows as failed.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSitemap } from './check-site.mjs';

export const INDEXNOW_ENDPOINT = 'https://api.indexnow.org/indexnow';

/** The key in a folder: the one file named `<32 hex>.txt` whose content is its own name. */
export function findKey(dir) {
  const keys = fs
    .readdirSync(dir)
    .filter((f) => /^[0-9a-f]{32}\.txt$/.test(f))
    .map((f) => f.replace(/\.txt$/, ''))
    .filter((k) => fs.readFileSync(path.join(dir, `${k}.txt`), 'utf8').trim() === k);
  if (keys.length !== 1) throw new Error(`expected one IndexNow key file in ${dir}, found ${keys.length}`);
  return keys[0];
}

/** All page URLs in a live sitemap, following one level of sitemap index. */
export async function sitemapUrls(origin, fetchText) {
  const out = [];
  const queue = [`${origin}/sitemap.xml`, `${origin}/sitemap-index.xml`];
  const seen = new Set();
  while (queue.length && seen.size < 20) {
    const url = queue.shift();
    if (seen.has(url)) continue;
    seen.add(url);
    const text = await fetchText(url).catch(() => null);
    if (!text) continue;
    const { isIndex, locs } = parseSitemap(text);
    if (isIndex) queue.push(...locs);
    else out.push(...locs);
    if (out.length) break; // the first sitemap that lists pages is enough
  }
  return [...new Set(out)].filter((u) => u.startsWith(`${origin}/`) || u === origin);
}

export async function ping({ origin, key, fetchImpl = fetch }) {
  const fetchText = async (url) => {
    const r = await fetchImpl(url);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.text();
  };

  const served = await fetchText(`${origin}/${key}.txt`).catch(() => '');
  if (served.trim() !== key) throw new Error(`${origin}/${key}.txt is not live yet; IndexNow would reject the ping`);

  const urlList = await sitemapUrls(origin, fetchText);
  if (urlList.length === 0) throw new Error(`no URLs found in ${origin}'s sitemap`);

  const res = await fetchImpl(INDEXNOW_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ host: new URL(origin).host, key, keyLocation: `${origin}/${key}.txt`, urlList }),
  });
  // 200 OK and 202 Accepted are both success.
  if (res.status !== 200 && res.status !== 202) {
    throw new Error(`IndexNow answered HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  return { status: res.status, count: urlList.length };
}

async function main(argv) {
  let origin = '';
  let keyDir = '';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--origin') origin = argv[++i].replace(/\/+$/, '');
    else if (argv[i] === '--key-dir') keyDir = argv[++i];
  }
  if (!origin || !keyDir) {
    console.error('usage: indexnow.mjs --origin <https://host> --key-dir <public dir>');
    return 2;
  }
  try {
    const { status, count } = await ping({ origin, key: findKey(keyDir) });
    console.log(`IndexNow accepted ${count} URL(s) for ${origin} (HTTP ${status})`);
    return 0;
  } catch (e) {
    console.log(`::warning title=IndexNow::${origin}: ${e.message}`);
    return 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
