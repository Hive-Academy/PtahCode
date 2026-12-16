// Self-test for check-site.mjs and indexnow.mjs. Run: node --test scripts/seo/check-site.test.mjs
// CI runs this before the real check so a broken checker cannot silently pass.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  checkDist,
  checkLive,
  checkLlmsTxt,
  checkPage,
  checkRobots,
  checkSitemap,
  createReport,
  extractPage,
  hasNoindex,
  headerMayNoindex,
  headerNoindex,
  isSitemapXml,
  logLine,
  normalizeUrl,
  onOrigin,
  parseRobots,
  parseSitemap,
  parseW3cDate,
  decodeEntities,
  robotsAllows,
  robotsBlocksRoot,
  routeForFile,
  routeForUrl,
  stripInert,
  textOf,
} from './check-site.mjs';
import { findKey, INDEXNOW_ENDPOINT, ping, sitemapUrls } from './indexnow.mjs';

const CHECK_SITE = fileURLToPath(new URL('./check-site.mjs', import.meta.url));

const KEY = '0123456789abcdef0123456789abcdef';

function page({
  url = 'https://ptah.live/',
  title = 'PtahCode — Free, open-source AI coding agent desktop app',
  description = 'PtahCode is a free, open-source (MIT) AI coding agent desktop app for Windows, macOS and Linux.',
  h1 = 'PtahCode',
  ogImage = 'https://ptah.live/assets/og/ptah-og-2026.png',
  extraHead = '',
  body = '',
  jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [{ '@type': 'SoftwareApplication', name: 'PtahCode' }],
  },
} = {}) {
  // Attribute order and spacing as Angular's SSR serializer writes them.
  return `<!DOCTYPE html><html lang="en" data-theme="operator"><head>
<meta charset="utf-8"><title>${title}</title><base href="/">
<meta name="description" content="${description}">
<link rel="canonical" href="${url}">
<meta property="og:title" content="${title}"><meta property="og:description" content="${description}">
<meta property="og:url" content="${url}"><meta property="og:image" content="${ogImage}">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="${ogImage}">
${jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>` : ''}
${extraHead}
</head><body class="bg-base-100"><app-root ng-version="21.0.0" ngh="0" ng-server-context="ssg"><main><h1 id="t">${h1}</h1>${body}</main></app-root></body></html>`;
}

function build(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seo-check-'));
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}

const ROBOTS =
  'User-agent: *\nAllow: /\n\nSitemap: https://ptah.live/sitemap.xml\n';
const sitemap = (...paths) =>
  `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${paths
    .map(
      (p) =>
        `<url><loc>https://ptah.live${p}</loc><lastmod>2026-12-15</lastmod></url>`,
    )
    .join('')}</urlset>`;
const LLMS =
  '# PtahCode\n\n> A free AI coding agent.\n\n- [Download](https://ptah.live/download)\n';

function goodSite(overrides = {}) {
  return {
    'index.html': page(),
    'download/index.html': page({
      url: 'https://ptah.live/download',
      h1: 'Download PtahCode',
    }),
    'index.csr.html':
      '<html><head></head><body><app-root></app-root></body></html>',
    'robots.txt': ROBOTS,
    'sitemap.xml': sitemap('/', '/download'),
    'llms.txt': LLMS,
    [`${KEY}.txt`]: KEY,
    ...overrides,
  };
}

const messages = (report, level) =>
  report.items
    .filter((i) => i.level === level)
    .map((i) => `${i.where}: ${i.message}`);

test('a healthy build passes with no errors or warnings', () => {
  const report = checkDist(build(goodSite()));
  assert.deepEqual(messages(report, 'error'), []);
  assert.deepEqual(messages(report, 'warning'), []);
});

test('index.csr.html (the client shell) is not treated as a page', () => {
  assert.equal(routeForFile('index.csr.html'), '/index.csr.html');
  assert.equal(routeForFile(path.join('download', 'index.html')), '/download');
  assert.equal(routeForFile('index.html'), '/');
});

test('an empty prerender is an error', () => {
  const report = checkDist(
    build(
      goodSite({
        'download/index.html':
          '<html><body><app-root></app-root></body></html>',
      }),
    ),
  );
  assert.match(messages(report, 'error').join('\n'), /not prerendered/);
});

test('a new page missing from the sitemap is an error', () => {
  const report = checkDist(
    build(
      goodSite({
        'compare/cursor/index.html': page({
          url: 'https://ptah.live/compare/cursor',
          h1: 'Compare',
        }),
      }),
    ),
  );
  assert.match(
    messages(report, 'error').join('\n'),
    /\/compare\/cursor is missing from the sitemap/,
  );
});

test('a noindex page may stay out of the sitemap', () => {
  const report = checkDist(
    build(
      goodSite({
        'login/index.html': page({
          url: 'https://ptah.live/login',
          extraHead: '<meta name="robots" content="noindex">',
        }),
      }),
    ),
  );
  assert.deepEqual(messages(report, 'error'), []);
});

test('a sitemap URL with no page is an error', () => {
  const report = checkDist(
    build(goodSite({ 'sitemap.xml': sitemap('/', '/download', '/pricing') })),
  );
  assert.match(
    messages(report, 'error').join('\n'),
    /pricing has no prerendered page/,
  );
});

test('broken JSON-LD and a missing SoftwareApplication are errors', () => {
  const html = page().replace(
    /<script type="application\/ld\+json">[\s\S]*?<\/script>/,
    '<script type="application/ld+json">{"@context": }</script>',
  );
  const report = checkDist(build(goodSite({ 'index.html': html })));
  const errors = messages(report, 'error').join('\n');
  assert.match(errors, /not valid JSON/);
  assert.match(errors, /no SoftwareApplication/);
});

test('a canonical that points at another page is an error', () => {
  const report = checkDist(
    build(
      goodSite({ 'download/index.html': page({ url: 'https://ptah.live/' }) }),
    ),
  );
  assert.match(
    messages(report, 'error').join('\n'),
    /does not match the page's own URL/,
  );
});

test('trailing slashes do not matter when comparing URLs', () => {
  assert.equal(
    normalizeUrl('https://ptah.live/download/'),
    normalizeUrl('https://ptah.live/download'),
  );
  assert.equal(
    normalizeUrl('https://ptah.live'),
    normalizeUrl('https://ptah.live/'),
  );
});

test('a relative og:image and a long title are warnings, not errors', () => {
  const report = checkDist(
    build(
      goodSite({
        'index.html': page({
          ogImage: '/assets/og/x.png',
          title: 'x'.repeat(80),
        }),
      }),
    ),
  );
  assert.deepEqual(messages(report, 'error'), []);
  const warnings = messages(report, 'warning').join('\n');
  assert.match(warnings, /og:image "\/assets\/og\/x.png" is relative/);
  assert.match(warnings, /title is 80 characters/);
});

test('FAQPage questions must be visible on the page', () => {
  const faq = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: [
      {
        '@type': 'Question',
        name: 'Is PtahCode free?',
        acceptedAnswer: { '@type': 'Answer', text: 'Yes. It is MIT licensed.' },
      },
    ],
  };
  const extraHead = `<script type="application/ld+json">${JSON.stringify(faq)}</script>`;

  const hidden = createReport();
  checkPage(page({ extraHead }), 'index.html', hidden);
  assert.match(
    messages(hidden, 'error').join('\n'),
    /"Is PtahCode free\?" is not visible/,
  );

  const visible = createReport();
  checkPage(
    page({
      extraHead,
      body: '<h3>Is PtahCode free?</h3><p>Yes. It is MIT licensed.</p>',
    }),
    'index.html',
    visible,
  );
  assert.deepEqual(messages(visible, 'error'), []);
});

test('robots.txt that blocks everything is an error; blocking an AI crawler is a warning', () => {
  const all = createReport();
  checkRobots('User-agent: *\nDisallow: /\n', 'robots.txt', all);
  assert.match(messages(all, 'error').join('\n'), /blocks the whole site/);

  const ai = createReport();
  checkRobots(`${ROBOTS}\nUser-agent: GPTBot\nDisallow: /\n`, 'robots.txt', ai);
  assert.deepEqual(messages(ai, 'error'), []);
  assert.match(messages(ai, 'warning').join('\n'), /blocks GPTBot/);
});

test('robots groups with several user-agent lines share their rules', () => {
  const robots = parseRobots(
    'User-agent: GPTBot\nUser-agent: ClaudeBot\nDisallow: /\n\nUser-agent: *\nAllow: /\n',
  );
  assert.equal(robotsBlocksRoot(robots, 'ClaudeBot'), true);
  assert.equal(robotsBlocksRoot(robots, 'Googlebot'), false);
});

test('llms.txt needs a heading and its ptah.live links must exist in the build', () => {
  const report = checkDist(
    build(
      goodSite({
        'llms.txt': 'PtahCode\n\nSee https://ptah.live/missing-page.\n',
      }),
    ),
  );
  const errors = messages(report, 'error').join('\n');
  assert.match(errors, /must start with a "# Name" heading/);
  assert.match(
    errors,
    /missing-page points at a page that is not in the build/,
  );
  assert.deepEqual(checkLlmsTxt(LLMS, 'llms.txt', createReport()), [
    'https://ptah.live/download',
  ]);
});

test('an IndexNow key file with the wrong content is an error', () => {
  const report = checkDist(
    build(goodSite({ [`${KEY}.txt`]: 'something-else' })),
  );
  assert.match(messages(report, 'error').join('\n'), /IndexNow key file/);
});

test('a build without exactly one IndexNow key file is an error', () => {
  const site = goodSite();
  delete site[`${KEY}.txt`];
  assert.match(
    messages(checkDist(build(site)), 'error').join('\n'),
    /no IndexNow key file/,
  );
  const other = 'fedcba9876543210fedcba9876543210';
  const two = checkDist(build(goodSite({ [`${other}.txt`]: other })));
  assert.match(messages(two, 'error').join('\n'), /2 IndexNow key files/);
});

test('robots.txt: groups for the same agent are combined, and wildcards count', () => {
  const blocks = (text, agent = 'Googlebot') =>
    robotsBlocksRoot(parseRobots(text), agent);
  // Two * groups: the second one's Disallow applies too.
  assert.equal(
    blocks('User-agent: *\nAllow: /docs\n\nUser-agent: *\nDisallow: /\n'),
    true,
  );
  // Two Googlebot groups are merged, so the later Disallow is not ignored.
  assert.equal(
    blocks(
      'User-agent: Googlebot\nDisallow: /private\n\nUser-agent: Googlebot\nDisallow: /\n',
    ),
    true,
  );
  // A Googlebot group overrides the * group.
  assert.equal(
    blocks('User-agent: *\nDisallow: /\n\nUser-agent: Googlebot\nAllow: /\n'),
    false,
  );
  assert.equal(blocks('User-agent: *\nDisallow: /*\n'), true);
  // Longest match wins: the home page stays open.
  assert.equal(blocks('User-agent: *\nDisallow: /*\nAllow: /$\n'), false);
  assert.equal(blocks('User-agent: *\nDisallow:\n'), false);
});

test('a later robots noindex meta wins over an earlier index', () => {
  const report = createReport();
  const p = checkPage(
    page({
      extraHead:
        '<meta name="robots" content="index, follow"><meta name="robots" content="noindex">',
    }),
    'index.html',
    report,
    {
      expectedUrl: 'https://ptah.live/',
    },
  );
  assert.equal(p.noindex, true);
});

test('text inside <template> does not count as visible', () => {
  assert.equal(
    extractPage(
      '<html><body><template><p>Hidden FAQ</p></template><p>Shown</p></body></html>',
    ).bodyText,
    'Shown',
  );
});

test('live mode: a redirecting sitemap page, an empty sitemap and a sitemap loop are errors', async () => {
  const run = async (site, redirects = {}) => {
    const fetchUrl = async (url) =>
      site[url] === undefined
        ? { status: 404, text: '', headers: new Headers() }
        : {
            status: 200,
            text: site[url],
            finalUrl: redirects[url] ?? url,
            headers: new Headers(),
          };
    return messages(
      await checkLive('https://ptah.live', { fetchUrl }),
      'error',
    ).join('\n');
  };
  const redirected = await run(
    {
      'https://ptah.live/robots.txt': ROBOTS,
      'https://ptah.live/sitemap.xml': sitemap('/', '/old'),
      'https://ptah.live/': page(),
      'https://ptah.live/old': page(),
    },
    { 'https://ptah.live/old': 'https://ptah.live/' },
  );
  assert.match(
    redirected,
    /old: redirects to https:\/\/ptah.live\/; list the final URL/,
  );

  const empty = await run({
    'https://ptah.live/robots.txt': ROBOTS,
    'https://ptah.live/sitemap.xml':
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>',
  });
  assert.match(empty, /the sitemap lists no pages/);

  const loop = await run({
    'https://ptah.live/robots.txt': ROBOTS,
    'https://ptah.live/sitemap.xml':
      '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://ptah.live/sitemap.xml</loc></sitemap></sitemapindex>',
  });
  assert.match(loop, /the sitemap lists no pages/);
});

test('extractPage reads unquoted and single-quoted attributes', () => {
  const p = extractPage(
    `<html lang=en><head><title>T</title><meta name=description content='A &amp; B'></head><body><h1>H</h1></body></html>`,
  );
  assert.equal(p.meta.description, 'A & B');
  assert.equal(p.htmlLang, 'en');
});

test('live mode follows robots.txt to the sitemap and flags X-Robots-Tag noindex', async () => {
  const site = {
    'https://ptah.live/robots.txt': { text: ROBOTS },
    'https://ptah.live/sitemap.xml': { text: sitemap('/', '/download') },
    'https://ptah.live/': { text: page() },
    'https://ptah.live/download': {
      text: page({ url: 'https://ptah.live/download' }),
      headers: { 'x-robots-tag': 'noindex' },
    },
    'https://ptah.live/llms.txt': { text: LLMS },
  };
  const fetchUrl = async (url) => {
    const r = site[url];
    if (!r) return { status: 404, text: '', headers: new Headers() };
    return { status: 200, text: r.text, headers: new Headers(r.headers ?? {}) };
  };
  const report = await checkLive('https://ptah.live', { fetchUrl });
  assert.deepEqual(messages(report, 'error'), [
    'https://ptah.live/download: X-Robots-Tag: noindex hides a sitemap page from search',
  ]);
});

test('IndexNow: finds the key, reads the sitemap and posts the URL list', async () => {
  const dir = build({ [`${KEY}.txt`]: `${KEY}\n`, 'robots.txt': ROBOTS });
  assert.equal(findKey(dir), KEY);

  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const body = {
      [`https://ptah.live/${KEY}.txt`]: KEY,
      'https://ptah.live/sitemap.xml': sitemap('/', '/download'),
    }[url];
    if (init?.method === 'POST') return new Response('', { status: 202 });
    return body === undefined
      ? new Response('', { status: 404 })
      : new Response(body, { status: 200 });
  };
  const result = await ping({
    origin: 'https://ptah.live',
    key: KEY,
    fetchImpl,
  });
  assert.deepEqual(result, { status: 202, count: 2, incomplete: false });
  const post = calls.find((c) => c.init?.method === 'POST');
  assert.deepEqual(JSON.parse(post.init.body), {
    host: 'ptah.live',
    key: KEY,
    keyLocation: `https://ptah.live/${KEY}.txt`,
    urlList: ['https://ptah.live/', 'https://ptah.live/download'],
  });
});

test('IndexNow: refuses to ping before the key file is live', async () => {
  const fetchImpl = async () => new Response('', { status: 404 });
  await assert.rejects(
    ping({ origin: 'https://ptah.live', key: KEY, fetchImpl }),
    /not live yet/,
  );
});

test('IndexNow: follows a sitemap index (the docs site)', async () => {
  const fetchText = async (url) => {
    if (url === 'https://docs.ptah.live/sitemap-index.xml')
      return '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://docs.ptah.live/sitemap-0.xml</loc></sitemap></sitemapindex>';
    if (url === 'https://docs.ptah.live/sitemap-0.xml')
      return '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://docs.ptah.live/</loc></url><url><loc>https://docs.ptah.live/a/</loc></url></urlset>';
    throw new Error('404');
  };
  assert.deepEqual(await sitemapUrls('https://docs.ptah.live', fetchText), {
    urls: ['https://docs.ptah.live/', 'https://docs.ptah.live/a/'],
    incomplete: false,
  });
});

test('IndexNow: a bare xmlns on the first sitemap falls back to the next', async () => {
  for (const root of ['<urlset xmlns>', '<s:urlset xmlns:s>']) {
    const fetchText = async (url) => {
      if (url === 'https://docs.ptah.live/sitemap.xml')
        return `${root}<url><loc>https://docs.ptah.live/old/</loc></url></urlset>`;
      if (url === 'https://docs.ptah.live/sitemap-index.xml')
        return '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://docs.ptah.live/</loc></url></urlset>';
      throw new Error('404');
    };
    assert.deepEqual(await sitemapUrls('https://docs.ptah.live', fetchText), {
      urls: ['https://docs.ptah.live/'],
      incomplete: false,
    });
  }
});

test('IndexNow: reads every sitemap in an index and says when one is missing', async () => {
  const index =
    '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://docs.ptah.live/sitemap-0.xml</loc></sitemap>' +
    '<sitemap><loc>https://docs.ptah.live/sitemap-1.xml</loc></sitemap>' +
    '<sitemap><loc>https://docs.ptah.live/sitemap-2.xml</loc></sitemap></sitemapindex>';
  const files = {
    'https://docs.ptah.live/sitemap-index.xml': index,
    'https://docs.ptah.live/sitemap-0.xml':
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://docs.ptah.live/</loc></url></urlset>',
    'https://docs.ptah.live/sitemap-1.xml':
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://docs.ptah.live/b/</loc></url></urlset>',
  };
  const fetchText = async (url) => {
    if (files[url] === undefined) throw new Error('404');
    return files[url];
  };
  assert.deepEqual(await sitemapUrls('https://docs.ptah.live', fetchText), {
    urls: ['https://docs.ptah.live/', 'https://docs.ptah.live/b/'],
    incomplete: true,
  });
});

test('IndexNow: findKey needs exactly one valid key file', () => {
  assert.throws(() => findKey(build({ 'robots.txt': ROBOTS })), /found 0/);
  const other = 'fedcba9876543210fedcba9876543210';
  assert.throws(
    () => findKey(build({ [`${KEY}.txt`]: KEY, [`${other}.txt`]: other })),
    /found 2/,
  );
});

test('live mode: no robots.txt is a warning and sitemap-index.xml is found (the docs site)', async () => {
  const site = {
    'https://docs.ptah.live/sitemap-index.xml':
      '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://docs.ptah.live/sitemap-0.xml</loc></sitemap></sitemapindex>',
    'https://docs.ptah.live/sitemap-0.xml':
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://docs.ptah.live/</loc></url></urlset>',
    'https://docs.ptah.live/': page({ url: 'https://docs.ptah.live/' }),
  };
  const fetchUrl = async (url) =>
    site[url] === undefined
      ? { status: 404, text: '', headers: new Headers() }
      : { status: 200, text: site[url], headers: new Headers() };
  const report = await checkLive('https://docs.ptah.live', { fetchUrl });
  assert.deepEqual(messages(report, 'error'), []);
  assert.match(messages(report, 'warning').join('\n'), /no robots.txt/);
});

test('robots meta inside a comment, script or template does not count', () => {
  const report = createReport();
  const p = checkPage(
    page({
      extraHead:
        '<!-- <meta name="robots" content="noindex"> -->' +
        '<script>const t = \'<meta name="robots" content="noindex">\';</script>' +
        '<template><meta name="robots" content="noindex"></template>',
    }),
    'index.html',
    report,
    { expectedUrl: 'https://ptah.live/' },
  );
  assert.equal(p.noindex, false);
});

test('text after a nested </template> is still hidden', () => {
  assert.equal(
    stripInert(
      '<p>A</p><template><template>x</template>Hidden answer</template><p>B</p>',
    ).replace(/<[^>]+>|\s+/g, ''),
    'AB',
  );
  assert.equal(
    extractPage(
      '<html><body><p>Shown</p><template><template></template>Hidden</template></body></html>',
    ).bodyText,
    'Shown',
  );
});

test('live mode stops at its time limit and reports how far it got', async () => {
  const site = {
    'https://ptah.live/robots.txt':
      'User-agent: *\nAllow: /\nSitemap: https://ptah.live/sitemap.xml\n',
    'https://ptah.live/sitemap.xml':
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://ptah.live/</loc></url><url><loc>https://ptah.live/slow</loc></url></urlset>',
    'https://ptah.live/': page(),
  };
  const fetchUrl = (url, { signal } = {}) =>
    url === 'https://ptah.live/slow'
      ? new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(new Error('aborted'))),
        )
      : Promise.resolve(
          site[url] === undefined
            ? { status: 404, text: '', headers: new Headers() }
            : { status: 200, text: site[url], headers: new Headers() },
        );
  const report = await checkLive('https://ptah.live', {
    fetchUrl,
    deadlineMs: 50,
  });
  const errors = messages(report, 'error');
  assert.equal(errors.length, 1, errors.join('\n'));
  assert.match(errors[0], /time limit after checking 1 of the 2 pages/);
});

test('live mode: a soft 404 at /sitemap.xml does not hide sitemap-index.xml', async () => {
  const site = {
    'https://docs.ptah.live/sitemap.xml': '<html><body>Not found</body></html>',
    'https://docs.ptah.live/sitemap-index.xml':
      '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://docs.ptah.live/sitemap-0.xml</loc></sitemap></sitemapindex>',
    'https://docs.ptah.live/sitemap-0.xml':
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://docs.ptah.live/</loc></url></urlset>',
    'https://docs.ptah.live/': page({ url: 'https://docs.ptah.live/' }),
  };
  const fetchUrl = async (url) =>
    site[url] === undefined
      ? { status: 404, text: '', headers: new Headers() }
      : { status: 200, text: site[url], headers: new Headers() };
  const report = await checkLive('https://docs.ptah.live', { fetchUrl });
  assert.deepEqual(messages(report, 'error'), []);
});

test('IndexNow: a page that is not a sitemap is skipped and marks the list incomplete', async () => {
  const files = {
    'https://docs.ptah.live/sitemap.xml': '<html><body>Not found</body></html>',
    'https://docs.ptah.live/sitemap-index.xml':
      '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://docs.ptah.live/sitemap-0.xml</loc></sitemap>' +
      '<sitemap><loc>https://docs.ptah.live/sitemap-1.xml</loc></sitemap></sitemapindex>',
    'https://docs.ptah.live/sitemap-0.xml':
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://docs.ptah.live/</loc></url></urlset>',
    'https://docs.ptah.live/sitemap-1.xml': '<html>oops</html>',
  };
  const fetchText = async (url) => {
    if (files[url] === undefined) throw new Error('404');
    return files[url];
  };
  assert.deepEqual(await sitemapUrls('https://docs.ptah.live', fetchText), {
    urls: ['https://docs.ptah.live/'],
    incomplete: true,
  });
});

test('IndexNow: when sitemap reading runs out of time, the URLs found so far are still sent', async () => {
  const files = {
    'https://docs.ptah.live/sitemap-index.xml':
      '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://docs.ptah.live/sitemap-0.xml</loc></sitemap>' +
      '<sitemap><loc>https://docs.ptah.live/slow.xml</loc></sitemap></sitemapindex>',
    'https://docs.ptah.live/sitemap-0.xml':
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://docs.ptah.live/</loc></url></urlset>',
    [`https://docs.ptah.live/${KEY}.txt`]: KEY,
  };
  const posted = [];
  const fetchImpl = (url, init = {}) => {
    if (url === 'https://api.indexnow.org/indexnow') {
      posted.push(JSON.parse(init.body).urlList);
      return Promise.resolve(new Response('', { status: 200 }));
    }
    if (url.endsWith('/slow.xml'))
      return new Promise((_, reject) =>
        init.signal.addEventListener('abort', () =>
          reject(new Error('aborted')),
        ),
      );
    return Promise.resolve(
      files[url] === undefined
        ? new Response('', { status: 404 })
        : new Response(files[url], { status: 200 }),
    );
  };
  const result = await ping({
    origin: 'https://docs.ptah.live',
    key: KEY,
    fetchImpl,
    discoveryDeadlineMs: 50,
  });
  assert.deepEqual(result, { status: 200, count: 1, incomplete: true });
  assert.deepEqual(posted, [['https://docs.ptah.live/']]);
});

test('a "<!--" inside a style or script does not hide the markup after it', () => {
  const html =
    '<style>a::before { content: "<!--"; }</style><link rel="canonical" href="https://ptah.live/">' +
    '<script>const s = "<!-- <template>";</script><p>Visible</p>';
  const live = stripInert(html);
  assert.match(live, /rel="canonical"/);
  assert.match(live, /Visible/);
});

test('robots.txt: only the most specific matching user-agent group counts', () => {
  const robots = parseRobots(
    'User-agent: Google\nDisallow: /\n\nUser-agent: Googlebot\nAllow: /\n',
  );
  assert.equal(robotsAllows(robots, 'Googlebot', '/'), true);
  assert.equal(robotsBlocksRoot(robots, 'Googlebot'), false);
  assert.equal(robotsAllows(robots, 'Google-Extended', '/'), false);
});

test('a sitemap is recognised by its root element only', () => {
  assert.equal(
    isSitemapXml(
      '<?xml version="1.0"?>\n<!-- made by x --><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>',
    ),
    true,
  );
  assert.equal(
    isSitemapXml(
      '\uFEFF<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></sitemapindex>',
    ),
    true,
  );
  assert.equal(
    isSitemapXml('<!doctype html><html><!-- <urlset> --></html>'),
    false,
  );
});

test('live mode: a sitemap URL that redirects only to add a slash is an error', async () => {
  const site = {
    'https://ptah.live/robots.txt':
      'User-agent: *\nAllow: /\nSitemap: https://ptah.live/sitemap.xml\n',
    'https://ptah.live/sitemap.xml':
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://ptah.live/download</loc></url></urlset>',
    'https://ptah.live/download': page({ url: 'https://ptah.live/download' }),
  };
  const fetchUrl = async (url) =>
    site[url] === undefined
      ? { status: 404, text: '', headers: new Headers() }
      : {
          status: 200,
          text: site[url],
          headers: new Headers(),
          redirected: url.endsWith('/download'),
          finalUrl: url.endsWith('/download') ? `${url}/` : url,
        };
  const report = await checkLive('https://ptah.live', { fetchUrl });
  assert.match(messages(report, 'error').join('\n'), /download: redirects to/);
});

test('live mode: running out of time on robots.txt is not reported as a missing sitemap', async () => {
  const fetchUrl = (url, { signal } = {}) =>
    new Promise((_, reject) => {
      if (signal.aborted) reject(new Error('aborted'));
      signal.addEventListener('abort', () => reject(new Error('aborted')));
    });
  const report = await checkLive('https://ptah.live', {
    fetchUrl,
    deadlineMs: 30,
  });
  const errors = messages(report, 'error');
  assert.equal(errors.length, 1, errors.join('\n'));
  assert.match(errors[0], /time limit/);
  assert.deepEqual(messages(report, 'warning'), []);
});

test('live mode: a time limit reached while reading llms.txt is reported', async () => {
  const site = {
    'https://ptah.live/robots.txt':
      'User-agent: *\nAllow: /\nSitemap: https://ptah.live/sitemap.xml\n',
    'https://ptah.live/sitemap.xml':
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://ptah.live/</loc></url></urlset>',
    'https://ptah.live/': page(),
  };
  const fetchUrl = (url, { signal } = {}) =>
    url.endsWith('/llms.txt')
      ? new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(new Error('aborted'))),
        )
      : Promise.resolve({
          status: 200,
          text: site[url],
          headers: new Headers(),
        });
  const report = await checkLive('https://ptah.live', {
    fetchUrl,
    deadlineMs: 50,
  });
  assert.match(
    messages(report, 'error').join('\n'),
    /time limit while reading llms.txt/,
  );
});

test('IndexNow: when sitemap.xml lists no pages, sitemap-index.xml is tried', async () => {
  const files = {
    'https://docs.ptah.live/sitemap.xml':
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>',
    'https://docs.ptah.live/sitemap-index.xml':
      '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://docs.ptah.live/sitemap-0.xml</loc></sitemap></sitemapindex>',
    'https://docs.ptah.live/sitemap-0.xml':
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://docs.ptah.live/</loc></url></urlset>',
  };
  const fetchText = async (url) => {
    if (files[url] === undefined) throw new Error('404');
    return files[url];
  };
  assert.deepEqual(await sitemapUrls('https://docs.ptah.live', fetchText), {
    urls: ['https://docs.ptah.live/'],
    incomplete: false,
  });
});

test('commented-out or template markup does not count as a title, JSON-LD or heading', () => {
  const p = extractPage(
    page({
      extraHead:
        '<!-- <title>Old</title> --><!-- <script type="application/ld+json">{"@type":"FAQPage"}</script> -->',
      h1: 'Real',
      body: '<template><h1>Draft</h1></template>',
    }),
  );
  assert.equal(p.titles.length, 1);
  assert.deepEqual(p.h1s, ['Real']);
  assert.ok(!JSON.stringify(p.jsonLd).includes('FAQPage'));
});

test('max-image-preview:none is not noindex; a crawler-scoped X-Robots-Tag only binds that crawler', () => {
  assert.equal(hasNoindex('max-image-preview:none'), false);
  assert.equal(hasNoindex('index, follow, NONE'), true);
  assert.equal(headerNoindex('max-image-preview:none'), false);
  assert.equal(headerNoindex('otherbot: noindex'), false);
  assert.equal(headerNoindex('googlebot: noindex'), true);
  assert.equal(headerNoindex('otherbot: noindex, googlebot: none'), true);
  assert.equal(headerNoindex('unavailable_after: 2027-01-01, noindex'), true);
});

test('parseSitemap reads real <loc> elements only: comments, CDATA and prefixes', () => {
  const xml = `<?xml version="1.0"?><!-- <sitemapindex> --><s:urlset xmlns:s="http://www.sitemaps.org/schemas/sitemap/0.9">
<!-- <s:url><s:loc>https://ptah.live/gone</s:loc></s:url> -->
<s:url><s:loc>https://ptah.live/</s:loc></s:url>
<s:url><s:loc><![CDATA[https://ptah.live/download]]></s:loc></s:url></s:urlset>`;
  assert.deepEqual(parseSitemap(xml), {
    isIndex: false,
    locs: ['https://ptah.live/', 'https://ptah.live/download'],
    lastmods: [],
  });
  assert.deepEqual(parseSitemap('<html><loc>x</loc></html>'), {
    isIndex: false,
    locs: [],
    lastmods: [],
  });
});

test('routeForUrl matches the build route of a page', () => {
  assert.equal(
    routeForUrl('https://ptah.live/download/index.html'),
    '/download',
  );
  assert.equal(routeForUrl('https://ptah.live/download/'), '/download');
  assert.equal(routeForUrl('https://ptah.live/'), '/');
  assert.equal(routeForUrl('https://ptah.live/index.html'), '/');
});

test('a sitemap page that robots.txt blocks for Googlebot is an error', () => {
  const report = checkDist(
    build(
      goodSite({
        'robots.txt':
          'User-agent: *\nAllow: /\nDisallow: /download\n\nSitemap: https://ptah.live/sitemap.xml\n',
      }),
    ),
  );
  assert.ok(
    messages(report, 'error').some((m) =>
      /download is listed in the sitemap but robots.txt blocks Googlebot/.test(
        m,
      ),
    ),
  );
});

function liveFetch(site) {
  const fetched = [];
  const fetchUrl = async (url) => {
    fetched.push(url);
    const r = site[url];
    if (r instanceof Error) throw r;
    if (r === undefined)
      return { status: 404, text: '', headers: new Headers() };
    if (typeof r === 'string')
      return { status: 200, text: r, headers: new Headers() };
    return {
      status: r.status ?? 200,
      text: r.text ?? '',
      headers: new Headers(r.headers ?? {}),
    };
  };
  return { fetchUrl, fetched };
}

test('live mode: robots.txt failures, blocked pages and other sites', async () => {
  const pages = {
    'https://ptah.live/sitemap.xml': sitemap('/', '/download'),
    'https://ptah.live/': page(),
    'https://ptah.live/download': page({ url: 'https://ptah.live/download' }),
    'https://ptah.live/llms.txt': LLMS,
  };
  const run = async (site) => {
    const { fetchUrl, fetched } = liveFetch({ ...pages, ...site });
    const report = await checkLive('https://ptah.live', { fetchUrl });
    return { report, fetched };
  };

  const down = await run({ 'https://ptah.live/robots.txt': { status: 503 } });
  assert.match(
    messages(down.report, 'error').join('\n'),
    /robots.txt: robots.txt returned HTTP 503/,
  );
  const limited = await run({
    'https://ptah.live/robots.txt': { status: 429 },
  });
  assert.match(messages(limited.report, 'error').join('\n'), /HTTP 429/);
  const broken = await run({
    'https://ptah.live/robots.txt': new Error('connection reset'),
  });
  assert.match(
    messages(broken.report, 'error').join('\n'),
    /could not be fetched \(connection reset\)/,
  );
  const missing = await run({});
  assert.deepEqual(messages(missing.report, 'error'), []);
  assert.match(
    messages(missing.report, 'warning').join('\n'),
    /no robots.txt \(HTTP 404\)/,
  );

  const blocked = await run({
    'https://ptah.live/robots.txt':
      'User-agent: *\nDisallow: /download\n\nSitemap: https://ptah.live/sitemap.xml\n',
  });
  assert.deepEqual(messages(blocked.report, 'error'), [
    'https://ptah.live/download: is listed in the sitemap but robots.txt blocks Googlebot from it',
  ]);

  const scoped = await run({
    'https://ptah.live/robots.txt': ROBOTS,
    'https://ptah.live/download': {
      text: page({ url: 'https://ptah.live/download' }),
      headers: { 'x-robots-tag': 'otherbot: noindex' },
    },
  });
  assert.deepEqual(messages(scoped.report, 'error'), []);

  const elsewhere = await run({
    'https://ptah.live/robots.txt': ROBOTS,
    'https://ptah.live/sitemap.xml':
      '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://evil.example/s.xml</loc></sitemap><sitemap><loc>https://ptah.live/pages.xml</loc></sitemap></sitemapindex>',
    'https://ptah.live/pages.xml': sitemap('/'),
  });
  assert.ok(
    !elsewhere.fetched.some((u) => !u.startsWith('https://ptah.live/')),
  );
  assert.match(
    messages(elsewhere.report, 'error').join('\n'),
    /sitemap URL https:\/\/evil.example\/s.xml is not on https:\/\/ptah.live/,
  );
});

test('IndexNow: never fetches a sitemap or a redirect on another site', async () => {
  const fetched = [];
  const fetchImpl = async (url, init) => {
    fetched.push(url);
    if (init?.method === 'POST') return new Response('', { status: 202 });
    const body = {
      [`https://ptah.live/${KEY}.txt`]: KEY,
      'https://ptah.live/sitemap.xml':
        '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://evil.example/s.xml</loc></sitemap><sitemap><loc>https://ptah.live/moved.xml</loc></sitemap><sitemap><loc>https://ptah.live/pages.xml</loc></sitemap></sitemapindex>',
      'https://ptah.live/pages.xml': sitemap('/'),
    }[url];
    if (url === 'https://ptah.live/moved.xml')
      return new Response('', {
        status: 301,
        headers: { location: 'https://evil.example/moved.xml' },
      });
    return body === undefined
      ? new Response('', { status: 404 })
      : new Response(body, { status: 200 });
  };
  const result = await ping({
    origin: 'https://ptah.live',
    key: KEY,
    fetchImpl,
  });
  assert.deepEqual(result, { status: 202, count: 1, incomplete: true });
  assert.ok(
    !fetched.some(
      (u) => !u.startsWith('https://ptah.live/') && u !== INDEXNOW_ENDPOINT,
    ),
  );
});

test('the CLI needs a value after --dir and --url', () => {
  for (const flag of ['--dir', '--url']) {
    const r = spawnSync(process.execPath, [CHECK_SITE, flag], {
      encoding: 'utf8',
    });
    assert.equal(r.status, 2);
    assert.match(r.stderr, new RegExp(`${flag} needs a value`));
  }
});

test('a FAQPage question whose name or answer is not text is an error, not a crash', () => {
  const report = createReport();
  checkPage(
    page({
      jsonLd: {
        '@context': 'https://schema.org',
        '@graph': [
          { '@type': 'SoftwareApplication', name: 'PtahCode' },
          {
            '@type': 'FAQPage',
            mainEntity: [
              { name: { a: 1 }, acceptedAnswer: { text: 'x' } },
              { name: 'Q', acceptedAnswer: { text: 42 } },
            ],
          },
        ],
      },
    }),
    'index.html',
    report,
  );
  assert.equal(
    messages(report, 'error').filter((m) =>
      /FAQPage question without a name or an accepted answer/.test(m),
    ).length,
    2,
  );
});

test('a relative or off-site sitemap URL is reported and the check goes on', () => {
  const report = checkDist(
    build(
      goodSite({
        'sitemap.xml': sitemap('/', '/download').replace(
          '</urlset>',
          '<url><loc>/pricing</loc></url><url><loc>https://other.example/x</loc></url></urlset>',
        ),
      }),
    ),
  );
  const errors = messages(report, 'error').join('\n');
  assert.match(errors, /sitemap URL \/pricing is not on https:\/\/ptah.live/);
  assert.match(errors, /sitemap URL https:\/\/other.example\/x is not on/);
  assert.doesNotMatch(errors, /has no prerendered page/);
});

test('image locs inside a sitemap entry are not pages, and CDATA is read literally', () => {
  const xml = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
<url><loc>https://ptah.live/</loc><image:image><image:loc>https://ptah.live/a.png</image:loc></image:image></url>
<url><image:image><image:loc>https://ptah.live/b.png</image:loc></image:image><loc><![CDATA[https://ptah.live/s?a=1&amp;b=2]]></loc></url></urlset>`;
  assert.deepEqual(parseSitemap(xml).locs, [
    'https://ptah.live/',
    'https://ptah.live/s?a=1&amp;b=2',
  ]);
  assert.deepEqual(
    parseSitemap(
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://ptah.live/s?a=1&amp;b=2</loc></url></urlset>',
    ).locs,
    ['https://ptah.live/s?a=1&b=2'],
  );
});

test('a robots meta tag shown as text in a textarea or title does not count', () => {
  const p = extractPage(
    page({
      body: '<textarea><meta name="robots" content="noindex"></textarea>',
    }),
  );
  assert.deepEqual(p.robotsMeta, []);
  assert.equal(p.titles.length, 1);
});

test('IndexNow: a relative child sitemap does not stop the valid ones from being sent', async () => {
  const fetchText = async (url) => {
    if (url === 'https://ptah.live/sitemap.xml')
      return '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://ptah.live/pages.xml</loc></sitemap><sitemap><loc>/broken.xml</loc></sitemap></sitemapindex>';
    if (url === 'https://ptah.live/pages.xml') return sitemap('/');
    throw new Error('404');
  };
  assert.deepEqual(await sitemapUrls('https://ptah.live', fetchText), {
    urls: ['https://ptah.live/'],
    incomplete: true,
  });
});

test('IndexNow: one time limit covers a whole redirect chain', async () => {
  const signals = [];
  const fetchImpl = async (url, init) => {
    if (init?.method === 'POST') return new Response('', { status: 202 });
    signals.push(init.signal);
    if (url === `https://ptah.live/${KEY}.txt`)
      return new Response('', {
        status: 301,
        headers: { location: `/k/${KEY}.txt` },
      });
    if (url === `https://ptah.live/k/${KEY}.txt`)
      return new Response(KEY, { status: 200 });
    if (url === 'https://ptah.live/sitemap.xml')
      return new Response(sitemap('/'), { status: 200 });
    return new Response('', { status: 404 });
  };
  await ping({ origin: 'https://ptah.live', key: KEY, fetchImpl });
  assert.equal(signals[0], signals[1]);
});

test('sitemap entries are matched by namespace, not by prefix', () => {
  const ns = 'http://www.sitemaps.org/schemas/sitemap/0.9';
  const xml = `<s:urlset xmlns:s="${ns}" xmlns:t="${ns}">
<url xmlns="${ns}"><loc>https://ptah.live/a</loc></url>
<t:url><t:loc>https://ptah.live/b</t:loc></t:url>
<s:url><s:loc>https://ptah.live/c</s:loc></s:url></s:urlset>`;
  assert.deepEqual(parseSitemap(xml).locs, [
    'https://ptah.live/a',
    'https://ptah.live/b',
    'https://ptah.live/c',
  ]);
});

test('an extension that sets its own default namespace keeps its loc out of the page list', () => {
  const xml = `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<url><video xmlns="https://example.com/video"><loc>https://ptah.live/v.mp4</loc></video><loc>https://ptah.live/watch</loc></url></urlset>`;
  assert.deepEqual(parseSitemap(xml).locs, ['https://ptah.live/watch']);
});

test('a custom element named like a text-only tag does not hide the page', () => {
  const p = extractPage(
    page({
      h1: 'Ptah',
      body: '<title-bar>Menu</title-bar><script-loader></script-loader><h1>Second</h1>',
    }),
  );
  assert.deepEqual(p.h1s, ['Ptah', 'Second']);
});

test('a processing instruction holding ">" and tag-like text does not hide the sitemap', () => {
  const xml = `<?xml version="1.0"?><?note a > b <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"> ?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://ptah.live/pages.xml</loc></sitemap></sitemapindex>`;
  assert.deepEqual(parseSitemap(xml), {
    isIndex: true,
    locs: ['https://ptah.live/pages.xml'],
    lastmods: [],
  });
});

test('non-ASCII element names keep sitemap nesting right', () => {
  const ns = 'http://www.sitemaps.org/schemas/sitemap/0.9';
  const xml = `<urlset xmlns="${ns}" xmlns:é="${ns}">
<url><vidéo xmlns="https://example.com/v"><loc>https://ptah.live/v.mp4</loc></vidéo><loc>https://ptah.live/watch</loc></url>
<é:url><é:loc>https://ptah.live/b</é:loc></é:url></urlset>`;
  assert.deepEqual(parseSitemap(xml).locs, [
    'https://ptah.live/watch',
    'https://ptah.live/b',
  ]);
});

test('a bad character reference in another attribute does not stop the sitemap read', () => {
  const xml =
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url data-x="&#99999999;"><loc>https://ptah.live/a</loc></url></urlset>';
  assert.deepEqual(parseSitemap(xml).locs, ['https://ptah.live/a']);
  assert.equal(decodeEntities('&#99999999;'), '&#99999999;');
});

test('references are decoded once, so a namespace URI cannot turn into another', () => {
  const xml = `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<url><x xmlns="http://www.sitemaps.org/schemas/sitemap/0.&#38;#x39;"><loc>https://ptah.live/x.png</loc></x><loc>https://ptah.live/page</loc></url></urlset>`;
  assert.deepEqual(parseSitemap(xml).locs, ['https://ptah.live/page']);
  assert.equal(decodeEntities('&#38;#x39;'), '&#x39;');
});

test('a ">" inside a quoted attribute value does not end the tag', () => {
  const p = extractPage(
    '<html><head><title>T</title><meta name="description" content="Fast > slow"></head>' +
      '<body><h1 title="a>b">Real</h1><p data-x="1>2">Shown</p></body></html>',
  );
  assert.equal(p.meta.description, 'Fast > slow');
  assert.deepEqual(p.h1s, ['Real']);
  assert.equal(p.bodyText, 'Real Shown');
});

test('text inside a script or textarea never counts as markup', () => {
  const p = extractPage(
    '<html><head><title>T</title><script>var end = "</head>";</script>' +
      '<link rel="canonical" href="https://ptah.live/"></head><body><h1>H</h1>' +
      '<textarea><script type="application/ld+json">{"@type":"FAQPage"}</script></textarea>' +
      '<script type="application/ld+json">{"@type":"Organization"}</script></body></html>',
  );
  assert.deepEqual(p.canonicals, ['https://ptah.live/']);
  assert.deepEqual(p.jsonLd, ['{"@type":"Organization"}']);
});

test('a Sitemap: line between user-agent lines keeps them in one group', () => {
  const robots = parseRobots(
    'User-agent: Googlebot\nSitemap: https://ptah.live/sitemap.xml\nUser-agent: otherbot\nDisallow: /\n',
  );
  assert.equal(robotsAllows(robots, 'Googlebot', '/'), false);
  assert.deepEqual(robots.sitemaps, ['https://ptah.live/sitemap.xml']);
});

test('robots rules match non-ASCII paths in either spelling', () => {
  const plain = parseRobots('User-agent: *\nDisallow: /café\n');
  assert.equal(robotsAllows(plain, 'Googlebot', '/caf%C3%A9'), false);
  assert.equal(robotsAllows(plain, 'Googlebot', '/caf%c3%a9/menu'), false);
  const encoded = parseRobots('User-agent: *\nDisallow: /caf%c3%a9\n');
  assert.equal(robotsAllows(encoded, 'Googlebot', '/café'), false);
  assert.equal(robotsAllows(encoded, 'Googlebot', '/cafe'), true);
});

test('only attributes named xmlns or xmlns:prefix declare a namespace', () => {
  const ns = 'http://www.sitemaps.org/schemas/sitemap/0.9';
  assert.deepEqual(
    parseSitemap(
      `<urlset xmlns="${ns}"><url data-xmlns="urn:other"><loc>https://ptah.live/</loc></url>` +
        `<url title='xmlns="urn:x"'><loc>https://ptah.live/download</loc></url></urlset>`,
    ).locs,
    ['https://ptah.live/', 'https://ptah.live/download'],
  );
});

test('XML names may hold the connector characters U+203F and U+2040', () => {
  const ns = 'http://www.sitemaps.org/schemas/sitemap/0.9';
  assert.deepEqual(
    parseSitemap(
      `<urlset xmlns="${ns}"><url><a\u203Fb><loc>https://ptah.live/x</loc></a\u203Fb>` +
        `<loc>https://ptah.live/y</loc></url></urlset>`,
    ).locs,
    ['https://ptah.live/y'],
  );
});

test('a URL with the default port is on the site', () => {
  const report = createReport();
  checkRobots(
    'User-agent: *\nAllow: /\nSitemap: https://ptah.live:443/sitemap.xml\n',
    'robots.txt',
    report,
  );
  checkSitemap(
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://ptah.live:443/download</loc></url></urlset>`,
    'sitemap.xml',
    report,
  );
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.warnings, []);
});

test('lastmod is read from live entries only', () => {
  const report = createReport();
  const sitemap = checkSitemap(
    `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">` +
      `<?note <lastmod>not a date</lastmod> ?><url><loc>https://ptah.live/</loc>` +
      `<lastmod>2026-12-01</lastmod><image:image xmlns:image="urn:img"><image:lastmod>bad</image:lastmod></image:image></url></urlset>`,
    'sitemap.xml',
    report,
  );
  assert.deepEqual(sitemap.lastmods, ['2026-12-01']);
  assert.deepEqual(report.errors, []);
  const bad = createReport();
  checkSitemap(
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://ptah.live/</loc><lastmod>soon</lastmod></url></urlset>`,
    'sitemap.xml',
    bad,
  );
  assert.match(bad.errors.map((e) => e.message).join('\n'), /lastmod "soon"/);
});

test('any 2xx robots.txt answer is read as the robots file', async () => {
  // The sitemap is only where the 203 body says, so skipping the body fails.
  const { fetchUrl, fetched } = liveFetch({
    'https://ptah.live/robots.txt': {
      status: 203,
      text: 'User-agent: *\nAllow: /\n\nSitemap: https://ptah.live/pages.xml\n',
    },
    'https://ptah.live/pages.xml': sitemap('/'),
    'https://ptah.live/': page(),
    'https://ptah.live/llms.txt': LLMS,
  });
  const report = await checkLive('https://ptah.live', { fetchUrl });
  const all = [...report.errors, ...report.warnings]
    .map((e) => e.message)
    .join('\n');
  assert.doesNotMatch(all, /robots\.txt/);
  assert.ok(fetched.includes('https://ptah.live/pages.xml'));
  assert.deepEqual(report.errors, []);
});

test('X-Robots-Tag: a crawler name scopes only its own header line', () => {
  assert.equal(headerNoindex(['bingbot: noindex', 'noindex']), true);
  assert.equal(headerNoindex(['bingbot: noindex, nofollow']), false);
  assert.equal(headerNoindex(['bingbot: noindex', 'nofollow']), false);
  // fetch() joins repeated lines with ", ", so a bare noindex after another
  // crawler's name may have been a line of its own: a warning, not an error.
  assert.equal(headerNoindex('bingbot: noindex, noindex'), false);
  assert.equal(headerMayNoindex('bingbot: noindex, noindex'), true);
  assert.equal(headerMayNoindex('bingbot: nofollow, none'), true);
  assert.equal(headerMayNoindex('bingbot: noindex, nofollow'), false);
  assert.equal(headerMayNoindex('noindex'), false);
});

test('live mode: an X-Robots-Tag that may be scoped to another crawler is a warning', async () => {
  const { fetchUrl } = liveFetch({
    'https://ptah.live/robots.txt': ROBOTS,
    'https://ptah.live/sitemap.xml': sitemap('/'),
    'https://ptah.live/': {
      text: page(),
      headers: { 'x-robots-tag': 'bingbot: nofollow, noindex' },
    },
    'https://ptah.live/llms.txt': LLMS,
  });
  const report = await checkLive('https://ptah.live', { fetchUrl });
  assert.deepEqual(report.errors, []);
  assert.match(
    report.warnings.map((w) => w.message).join('\n'),
    /may hide a sitemap page from Google/,
  );
});

test('only http and https URLs count as on the site', () => {
  assert.equal(onOrigin('https://ptah.live:443/x', 'https://ptah.live'), true);
  assert.equal(
    onOrigin('blob:https://ptah.live/x', 'https://ptah.live'),
    false,
  );
  assert.equal(onOrigin('/x', 'https://ptah.live'), false);
  const report = createReport();
  checkSitemap(
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>blob:https://ptah.live/x</loc></url></urlset>`,
    'sitemap.xml',
    report,
  );
  assert.match(
    report.errors.map((e) => e.message).join('\n'),
    /blob:https:\/\/ptah\.live\/x is not on/,
  );
});

test('every lastmod of an entry is checked, not only the first', () => {
  const report = createReport();
  const sitemap = checkSitemap(
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://ptah.live/</loc>` +
      `<lastmod>2026-12-01</lastmod><lastmod>soon</lastmod></url></urlset>`,
    'sitemap.xml',
    report,
  );
  assert.deepEqual(sitemap.lastmods, ['2026-12-01', 'soon']);
  assert.match(
    report.errors.map((e) => e.message).join('\n'),
    /lastmod "soon"/,
  );
});

test('a tag with no closing ">" fails fast instead of backtracking', () => {
  const attrs = Array.from({ length: 40 }, (_, i) => ` a${i}="v${i}"`).join('');
  const html = `<html><head><title>T</title><meta${attrs}`;
  const started = performance.now();
  extractPage(html);
  textOf(`<p${attrs}`);
  assert.ok(performance.now() - started < 1000);
});

test('a sitemap tag with no closing ">" fails fast instead of backtracking', () => {
  const ns = 'http://www.sitemaps.org/schemas/sitemap/0.9';
  const attrs = Array.from({ length: 40 }, (_, i) => ` a${i}="b c"`).join('');
  const started = performance.now();
  assert.equal(isSitemapXml(`<urlset xmlns="${ns}"${attrs}!`), false);
  parseSitemap(`<urlset xmlns="${ns}"><url${attrs}!`);
  assert.ok(performance.now() - started < 1000);
});

test('many broken sitemap tags after a valid entry are read in one pass', () => {
  const ns = 'http://www.sitemaps.org/schemas/sitemap/0.9';
  const tail = '<url a="b" c=d '.repeat(20_000);
  const started = performance.now();
  const { locs } = parseSitemap(
    `<urlset xmlns="${ns}"><url><loc>https://ptah.live/</loc></url>${tail}`,
  );
  assert.ok(performance.now() - started < 1000);
  assert.deepEqual(locs, ['https://ptah.live/']);
});

test('IndexNow: discovery that runs past its deadline keeps the root and is incomplete', async () => {
  // A slow synchronous step keeps the timer from firing; the clock still
  // shows that the time ran out, and the root already read still counts.
  const index =
    '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://docs.ptah.live/sitemap-0.xml</loc></sitemap></sitemapindex>';
  const urlset =
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://docs.ptah.live/</loc></url></urlset>';
  const block = () => {
    const end = Date.now() + 80;
    while (Date.now() < end);
  };
  assert.deepEqual(
    await sitemapUrls(
      'https://docs.ptah.live',
      async () => {
        block();
        return urlset;
      },
      { deadlineMs: 20 },
    ),
    { urls: ['https://docs.ptah.live/'], incomplete: true },
  );

  // After the time runs out, no child sitemap is requested.
  const asked = [];
  const result = await sitemapUrls(
    'https://docs.ptah.live',
    async (url) => {
      asked.push(url);
      block();
      return url.endsWith('/sitemap.xml') ? index : urlset;
    },
    { deadlineMs: 20 },
  );
  assert.deepEqual(asked, ['https://docs.ptah.live/sitemap.xml']);
  assert.equal(result.incomplete, true);
});

test('IndexNow: a root read past the deadline still reaches the ping', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (init?.method === 'POST') return new Response('', { status: 202 });
    if (url === `https://ptah.live/${KEY}.txt`)
      return new Response(KEY, { status: 200 });
    if (url === 'https://ptah.live/sitemap.xml') {
      const end = Date.now() + 80;
      while (Date.now() < end);
      return new Response(sitemap('/'), { status: 200 });
    }
    return new Response('', { status: 404 });
  };
  const result = await ping({
    origin: 'https://ptah.live',
    key: KEY,
    fetchImpl,
    discoveryDeadlineMs: 20,
  });
  assert.deepEqual(result, { status: 202, count: 1, incomplete: true });
  const post = calls.find((c) => c.init?.method === 'POST');
  assert.deepEqual(JSON.parse(post.init.body).urlList, ['https://ptah.live/']);
});

test('the CLI needs a value after --dir, --url and --deadline, not another option', () => {
  for (const flag of ['--dir', '--url', '--deadline']) {
    const r = spawnSync(process.execPath, [CHECK_SITE, flag, '--strict'], {
      encoding: 'utf8',
    });
    assert.equal(r.status, 2);
    assert.match(r.stderr, new RegExp(`${flag} needs a value`));
  }
});

test('a title or JSON-LD is read from its own element, not from tag-like attribute text', () => {
  const html =
    '<html><head><script data-x="<title>99"></script>' +
    '<script data-y="<title "></script><title>Real title</title>' +
    '<script type="application/ld+json">{"@type":"Organization"}</script>' +
    '</head><body></body></html>';
  const page = extractPage(html);
  assert.deepEqual(page.titles, ['Real title']);
  assert.deepEqual(page.jsonLd, ['{"@type":"Organization"}']);
});

test('an entry with a very long list of lastmods does not throw', () => {
  const lastmods = '<lastmod>2026-12-01</lastmod>'.repeat(200_000);
  const { lastmods: read } = parseSitemap(
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://ptah.live/</loc>${lastmods}</url></urlset>`,
  );
  assert.equal(read.length, 200_000);
});

test('an empty lastmod is reported in both of its spellings', () => {
  for (const empty of ['<lastmod/>', '<lastmod></lastmod>']) {
    const report = createReport();
    checkSitemap(
      `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://ptah.live/</loc>${empty}</url></urlset>`,
      'sitemap.xml',
      report,
    );
    assert.match(
      report.errors.map((e) => e.message).join('\n'),
      /lastmod "" is not a date/,
      empty,
    );
  }
});

test('private-use characters in the page are read as they are', () => {
  const page = extractPage(
    '<html><head><title>A \uE000 B</title>' +
      '<link rel="canonical" href="https://ptah.live/\uE0001\uE001">' +
      '</head><body></body></html>',
  );
  assert.deepEqual(page.titles, ['A \uE000 B']);
  assert.deepEqual(page.canonicals, ['https://ptah.live/\uE0001\uE001']);
});

test('tag-like text inside a quoted attribute is never an element', () => {
  const p = extractPage(
    '<html><head><meta name="description" content="How to write a <title>">' +
      '<title>Real title</title>' +
      `<meta name="x" content='<link rel="canonical" href="https://evil.example/">'>` +
      '<link rel="canonical" href="https://ptah.live/"></head>' +
      '<body><div data-x=\'<meta name="robots" content="noindex">\'>' +
      '<h1 title="</h1>">Hello</h1></div></body></html>',
  );
  assert.deepEqual(p.titles, ['Real title']);
  assert.equal(p.meta.description, 'How to write a <title>');
  assert.deepEqual(p.canonicals, ['https://ptah.live/']);
  assert.deepEqual(p.robotsMeta, []);
  assert.deepEqual(p.h1s, ['Hello']);
});

test('a head without </head> ends where <body> starts', () => {
  const p = extractPage(
    '<html><head><title>T</title><link rel="canonical" href="https://ptah.live/">' +
      '<body><h1>Hi</h1><link rel="canonical" href="https://ptah.live/b"></body></html>',
  );
  assert.deepEqual(p.titles, ['T']);
  assert.deepEqual(p.canonicals, ['https://ptah.live/']);
});

test('JSON-LD counts only the exact application/ld+json type', () => {
  const p = extractPage(
    '<html><head><script type="application/ld+json-example">{"a":1}</script>' +
      '<script type="Application/LD+JSON; charset=utf-8">{"b":2}</script>' +
      '</head><body></body></html>',
  );
  assert.deepEqual(p.jsonLd, ['{"b":2}']);
});

test('lastmod must be a W3C date that exists', () => {
  for (const ok of [
    '2026',
    '2026-05',
    '2026-02-28',
    '2028-02-29',
    '2026-05-01T10:00+02:00',
    '2026-12-15T10:00:00.000Z',
  ])
    assert.ok(!Number.isNaN(parseW3cDate(ok)), ok);
  for (const bad of [
    '2026-02-30',
    '2026-13-01',
    '2026-02-29',
    '2026-05-01T25:00Z',
    '2026-05-01T10:00',
    'May 1 2026',
    '2026-5-1',
  ])
    assert.ok(Number.isNaN(parseW3cDate(bad)), bad);
  const report = createReport();
  checkSitemap(
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://ptah.live/</loc><lastmod>2026-02-30</lastmod></url></urlset>`,
    'sitemap.xml',
    report,
  );
  assert.match(report.errors[0].message, /lastmod "2026-02-30" is not a date/);
});

test('a sitemap root must be in the Sitemap namespace', () => {
  const ns = 'http://www.sitemaps.org/schemas/sitemap/0.9';
  assert.equal(isSitemapXml('<urlset></urlset>'), false);
  assert.equal(isSitemapXml('<urlset xmlns="urn:other"></urlset>'), false);
  assert.equal(isSitemapXml(`<urlset data-xmlns="${ns}"></urlset>`), false);
  assert.equal(isSitemapXml(`<s:urlset xmlns="${ns}"></s:urlset>`), false);
  assert.equal(isSitemapXml(`<s:urlset xmlns:s="${ns}"></s:urlset>`), true);
  assert.equal(isSitemapXml(`<sitemapindex xmlns='${ns}'/>`), true);
  assert.equal(isSitemapXml(`<urlset xmlns=${ns}></urlset>`), false);
  assert.equal(isSitemapXml(`<s:urlset xmlns:s=${ns}></s:urlset>`), false);
  assert.equal(isSitemapXml('<urlset xmlns></urlset>'), false);
  assert.equal(isSitemapXml('<s:urlset xmlns:s></s:urlset>'), false);
  const report = createReport();
  checkSitemap(
    '<urlset><url><loc>https://ptah.live/</loc></url></urlset>',
    'sitemap.xml',
    report,
  );
  assert.match(report.errors[0].message, /Sitemap namespace/);
});

test('the canonical origin is compared after parsing the URL', () => {
  const errorsFor = (href) => {
    const report = createReport();
    checkPage(
      page().replace(
        '<link rel="canonical" href="https://ptah.live/">',
        `<link rel="canonical" href="${href}">`,
      ),
      'index.html',
      report,
      { expectedUrl: 'https://ptah.live/' },
    );
    return report.errors.map((e) => e.message).join('\n');
  };
  assert.doesNotMatch(errorsFor('https://PTAH.LIVE/'), /canonical/);
  assert.match(errorsFor('https://ptah.live.example/'), /points off/);
  assert.match(errorsFor('http://ptah.live/'), /not an absolute https URL/);
  assert.match(errorsFor('https://'), /not an absolute https URL/);
  assert.match(errorsFor('https:ptah.live/'), /not an absolute https URL/);
  assert.match(errorsFor('https:\\\\ptah.live/'), /not an absolute https URL/);
  assert.match(errorsFor('https:///ptah.live/'), /not an absolute https URL/);
  assert.match(errorsFor('https://\\ptah.live/'), /not an absolute https URL/);
  assert.match(
    errorsFor('https://&#9;/ptah.live/'),
    /not an absolute https URL/,
  );
  assert.match(
    errorsFor('https://ptah.live/&#10;'),
    /not an absolute https URL/,
  );
  assert.match(
    errorsFor('https://ptah.live/&#1;'),
    /not an absolute https URL/,
  );
});

test('fetched text never starts a new workflow log line', () => {
  assert.equal(
    logLine('bad\n::error::x 100%', { annotation: true }),
    'bad%0A::error::x 100%25',
  );
  assert.equal(logLine('bad\r\n::error::x'), 'bad ::error::x');
});
