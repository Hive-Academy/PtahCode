// Tell IndexNow search engines (Bing, Yandex, Seznam, Naver; Bing feeds
// ChatGPT search and Copilot) that a site's pages changed, right after a
// deploy, instead of waiting for the next crawl.
//
//   node scripts/seo/indexnow.mjs --origin https://ptah.live --key-dir apps/ptah-landing-page/public
//
// The key is not a secret: IndexNow proves ownership by fetching
// <origin>/<key>.txt, which must contain the key. The key file lives in the
// site's public/ folder so every deploy serves it. The URL list comes from the
// live sitemap (following every child of a sitemap index), so a new page is announced as
// soon as it is in the sitemap.
//
// This never fails a deploy on its own: callers run it with
// `continue-on-error`, and it exits 1 only so the step shows as failed.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  indexNowKeys,
  parseSitemap,
  REQUEST_TIMEOUT_MS,
} from './check-site.mjs';

export const INDEXNOW_ENDPOINT = 'https://api.indexnow.org/indexnow';

/** The key in a folder: the one file named `<32 hex>.txt` whose content is its own name. */
export function findKey(dir) {
  const keys = indexNowKeys(dir);
  if (keys.length !== 1)
    throw new Error(
      `expected one IndexNow key file in ${dir}, found ${keys.length}`,
    );
  return keys[0];
}

/** IndexNow takes at most this many URLs in one request. */
const MAX_URLS = 10_000;

/**
 * All page URLs in a live sitemap: sitemap.xml, or sitemap-index.xml when
 * there is none, following every child of a sitemap index. `incomplete` is
 * true when a sitemap could not be read or a limit was reached.
 */
export async function sitemapUrls(
  origin,
  fetchText,
  { maxSitemaps = 50 } = {},
) {
  let start = null;
  for (const candidate of [
    `${origin}/sitemap.xml`,
    `${origin}/sitemap-index.xml`,
  ]) {
    const text = await fetchText(candidate).catch(() => null);
    if (text) {
      start = { url: candidate, text };
      break;
    }
  }
  if (!start) return { urls: [], incomplete: false };

  const found = new Set();
  let incomplete = false;
  const queue = [start.url];
  const seen = new Set();
  while (queue.length) {
    const url = queue.shift();
    if (seen.has(url)) continue;
    if (seen.size >= maxSitemaps) {
      incomplete = true;
      break;
    }
    seen.add(url);
    const text =
      url === start.url ? start.text : await fetchText(url).catch(() => null);
    if (!text) {
      incomplete = true;
      continue;
    }
    const { isIndex, locs } = parseSitemap(text);
    if (isIndex) queue.push(...locs);
    else for (const loc of locs) found.add(loc);
  }
  let urls = [...found].filter(
    (u) => u.startsWith(`${origin}/`) || u === origin,
  );
  if (urls.length > MAX_URLS) {
    urls = urls.slice(0, MAX_URLS);
    incomplete = true;
  }
  return { urls, incomplete };
}

export async function ping({ origin, key, fetchImpl = fetch }) {
  // Each request, body included, has a deadline, so a stalled answer cannot hold up the deploy job.
  const fetchText = async (url) => {
    const r = await fetchImpl(url, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.text();
  };

  const served = await fetchText(`${origin}/${key}.txt`).catch(() => '');
  if (served.trim() !== key)
    throw new Error(
      `${origin}/${key}.txt is not live yet; IndexNow would reject the ping`,
    );

  const { urls: urlList, incomplete } = await sitemapUrls(origin, fetchText);
  if (urlList.length === 0)
    throw new Error(`no URLs found in ${origin}'s sitemap`);

  const res = await fetchImpl(INDEXNOW_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({
      host: new URL(origin).host,
      key,
      keyLocation: `${origin}/${key}.txt`,
      urlList,
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  // 200 OK and 202 Accepted are both success.
  if (res.status !== 200 && res.status !== 202) {
    throw new Error(
      `IndexNow answered HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`,
    );
  }
  return { status: res.status, count: urlList.length, incomplete };
}

async function main(argv) {
  let origin = '';
  let keyDir = '';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--origin') origin = argv[++i].replace(/\/+$/, '');
    else if (argv[i] === '--key-dir') keyDir = argv[++i];
  }
  if (!origin || !keyDir) {
    console.error(
      'usage: indexnow.mjs --origin <https://host> --key-dir <public dir>',
    );
    return 2;
  }
  try {
    const { status, count, incomplete } = await ping({
      origin,
      key: findKey(keyDir),
    });
    console.log(
      `IndexNow accepted ${count} URL(s) for ${origin} (HTTP ${status})`,
    );
    if (incomplete) {
      console.log(
        `::warning title=IndexNow::${origin}: some sitemap files could not be read, so some pages were not submitted`,
      );
      return 1;
    }
    return 0;
  } catch (e) {
    console.log(`::warning title=IndexNow::${origin}: ${e.message}`);
    return 1;
  }
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
