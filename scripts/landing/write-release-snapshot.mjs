// Write the newest PtahCode releases into the landing build as releases.json.
//
//   node scripts/landing/write-release-snapshot.mjs dist/ptah-landing-page/browser
//
// The download page reads /releases.json first (GitHubReleaseService), so the
// release card shows without waiting on the GitHub API and survives that API's
// per-visitor rate limit; it then refreshes from the API. Only the fields the
// page uses are kept. Uses GITHUB_TOKEN when set. Never fails the build: with
// no snapshot the page falls back to the API, as before.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const RELEASES_API = 'https://api.github.com/repos/Hive-Academy/PtahCode/releases?per_page=3';

/** Keep what GitHubReleaseService parses; drop drafts. */
export function trimReleases(data) {
  if (!Array.isArray(data)) throw new Error('GitHub answered with something other than a release list');
  return data
    .filter((r) => r && !r.draft && typeof r.tag_name === 'string')
    .map((r) => ({
      tag_name: r.tag_name,
      name: r.name ?? r.tag_name,
      published_at: r.published_at,
      html_url: r.html_url,
      assets: (r.assets ?? []).map((a) => ({
        name: a.name,
        size: a.size,
        browser_download_url: a.browser_download_url,
      })),
    }));
}

/** How long the build waits for GitHub's whole answer before it ships without a snapshot. */
export const SNAPSHOT_TIMEOUT_MS = 15_000;

export async function writeSnapshot(
  outDir,
  { fetchImpl = fetch, token = process.env.GITHUB_TOKEN, timeoutMs = SNAPSHOT_TIMEOUT_MS } = {},
) {
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'PtahCode-landing-build' };
  if (token) headers.authorization = `Bearer ${token}`;

  // One deadline covers the request and reading the body, so a stalled answer
  // can never hold up the deploy.
  const controller = new AbortController();
  const timedOut = new Promise((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
  });
  const timer = setTimeout(
    () => controller.abort(new Error(`GitHub API gave no full answer within ${timeoutMs / 1000} s`)),
    timeoutMs,
  );
  let releases;
  try {
    releases = await Promise.race([
      (async () => {
        const res = await fetchImpl(RELEASES_API, { headers, signal: controller.signal });
        if (!res.ok) throw new Error(`GitHub API answered HTTP ${res.status}`);
        return trimReleases(await res.json());
      })(),
      timedOut,
    ]);
  } finally {
    clearTimeout(timer);
  }

  if (releases.length === 0) throw new Error('no published releases');
  const file = path.join(outDir, 'releases.json');
  fs.writeFileSync(file, JSON.stringify(releases));
  return { file, count: releases.length, latest: releases[0].tag_name };
}

async function main(argv) {
  const outDir = argv[0];
  if (!outDir || !fs.existsSync(outDir)) {
    console.log(`release snapshot skipped: build directory "${outDir ?? ''}" not found`);
    return 0;
  }
  try {
    const { file, count, latest } = await writeSnapshot(outDir);
    console.log(`release snapshot: wrote ${count} release(s), newest ${latest}, to ${file}`);
  } catch (e) {
    console.log(`release snapshot skipped (the download page will use the GitHub API): ${e.message}`);
  }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
