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
  isSitemapXml,
  logLine,
  onOrigin,
  parseSitemap,
  REQUEST_TIMEOUT_MS,
  requestSignal,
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
 * Sitemap reading stops after this, leaving the deploy step (3 minutes) time
 * for the key check and the POST; whatever was found by then is submitted.
 */
export const DISCOVERY_DEADLINE_MS = 90_000;
const SITEMAP_CONCURRENCY = 4;
const MAX_REDIRECTS = 5;

/** Run `fn` over `items`, `limit` at a time. */
async function eachLimited(items, limit, fn) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      await fn(items[i], i);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
}

/**
 * All page URLs in a live sitemap: sitemap.xml, or sitemap-index.xml when
 * there is none, following every child of a sitemap index a few at a time.
 * `incomplete` is true when a sitemap could not be read (or was not a
 * sitemap), a limit was reached, or the time ran out; the URLs found until
 * then are still returned. `fetchText(url, { signal })` returns the body.
 */
export async function sitemapUrls(
  origin,
  fetchText,
  { maxSitemaps = 50, deadlineMs = DISCOVERY_DEADLINE_MS } = {},
) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), deadlineMs);
  // Reading a large sitemap is synchronous, so the timer can fire late: check
  // the clock too.
  const endsAt = Date.now() + deadlineMs;
  const timedOut = () => stop.signal.aborted || Date.now() >= endsAt;
  const siteOrigin = new URL(origin).origin;
  // A body that is not a sitemap (an HTML page served with 200) counts as
  // unread, and so does a sitemap on another site, which is never fetched.
  const read = async (url) => {
    if (!onOrigin(url, siteOrigin)) return null;
    const text = await fetchText(url, { signal: stop.signal }).catch(
      () => null,
    );
    return isSitemapXml(text) ? text : null;
  };

  try {
    const found = new Set();
    let incomplete = false;
    const seen = new Set();
    const eligible = () => [...found].filter((u) => onOrigin(u, siteOrigin));

    // Walk one sitemap tree, one level at a time so the URL order stays stable.
    const walk = async (rootUrl, rootText) => {
      let level = [rootUrl];
      // The root text is already in hand, so its URLs count even when the
      // time ran out while it was read; only further requests stop.
      let first = true;
      while (level.length && (first || !timedOut())) {
        first = false;
        const batch = [];
        for (const url of level) {
          if (seen.has(url)) continue;
          if (seen.size >= maxSitemaps) {
            incomplete = true;
            break;
          }
          seen.add(url);
          batch.push(url);
        }
        const results = new Array(batch.length).fill(null);
        await eachLimited(batch, SITEMAP_CONCURRENCY, async (url, i) => {
          const text =
            url === rootUrl ? rootText : timedOut() ? null : await read(url);
          if (text) results[i] = parseSitemap(text);
          else incomplete = true;
        });
        level = [];
        for (const r of results) {
          if (!r) continue;
          if (r.isIndex) level.push(...r.locs);
          else for (const loc of r.locs) found.add(loc);
        }
      }
    };

    // Try the next root name while the trees read so far give no pages.
    for (const candidate of [
      `${origin}/sitemap.xml`,
      `${origin}/sitemap-index.xml`,
    ]) {
      if (timedOut() || eligible().length > 0) break;
      if (seen.has(candidate)) continue;
      const text = await read(candidate);
      if (text) await walk(candidate, text);
    }
    if (timedOut()) incomplete = true;

    let urls = eligible();
    if (urls.length > MAX_URLS) {
      urls = urls.slice(0, MAX_URLS);
      incomplete = true;
    }
    return { urls, incomplete };
  } finally {
    clearTimeout(timer);
  }
}

export async function ping({
  origin,
  key,
  fetchImpl = fetch,
  discoveryDeadlineMs = DISCOVERY_DEADLINE_MS,
}) {
  // Each request, body included, has a deadline, so a stalled answer cannot
  // hold up the deploy job. Redirects are followed by hand and only on the
  // site itself, so nothing is fetched from another host.
  const siteOrigin = new URL(origin).origin;
  const fetchText = async (url, { signal } = {}) => {
    // One time limit covers every redirect hop and the body.
    const requestStop = requestSignal(signal);
    let current = url;
    for (let hop = 0; ; hop++) {
      if (!onOrigin(current, siteOrigin))
        throw new Error(`${current} is not on ${siteOrigin}`);
      const r = await fetchImpl(current, {
        redirect: 'manual',
        signal: requestStop,
      });
      const location = r.headers?.get?.('location');
      if (r.status >= 300 && r.status < 400 && location) {
        await r.body?.cancel?.();
        if (hop >= MAX_REDIRECTS) throw new Error('too many redirects');
        current = new URL(location, current).href;
        continue;
      }
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.text();
    }
  };

  const served = await fetchText(`${origin}/${key}.txt`).catch(() => '');
  if (served.trim() !== key)
    throw new Error(
      `${origin}/${key}.txt is not live yet; IndexNow would reject the ping`,
    );

  const { urls: urlList, incomplete } = await sitemapUrls(origin, fetchText, {
    deadlineMs: discoveryDeadlineMs,
  });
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
    if (argv[i] === '--origin') origin = (argv[++i] ?? '').replace(/\/+$/, '');
    else if (argv[i] === '--key-dir') keyDir = argv[++i] ?? '';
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
        `::warning title=IndexNow::${origin}: some sitemap files could not be read in time, so some pages were not submitted`,
      );
      return 1;
    }
    return 0;
  } catch (e) {
    console.log(
      `::warning title=IndexNow::${logLine(`${origin}: ${e.message}`, { annotation: true })}`,
    );
    return 1;
  }
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
