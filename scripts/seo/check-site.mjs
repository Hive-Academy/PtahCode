// SEO and AI-search (GEO) health check for ptah.live.
//
//   node scripts/seo/check-site.mjs --dir dist/ptah-landing-page/browser
//       Checks a static build: every prerendered page, robots.txt,
//       sitemap.xml, llms.txt and the IndexNow key file.
//   node scripts/seo/check-site.mjs --url https://ptah.live [--url https://docs.ptah.live]
//       Checks the live site: the same page checks for every sitemap URL,
//       plus HTTP status and X-Robots-Tag headers.
//
// Errors are things that stop a page from being indexed or quoted correctly
// (no title, no canonical, a noindex, broken JSON-LD, a sitemap that points at
// a page that does not exist, robots.txt that blocks everything). They exit 1.
// Warnings are quality issues (a long title, a relative og:image, an AI
// crawler blocked in robots.txt). They are printed, and annotated on the PR
// in GitHub Actions, but do not fail the run unless --strict is passed.
//
// No dependencies: the HTML is our own prerendered output, so a small
// attribute parser is enough. Exported functions are covered by
// scripts/seo/check-site.test.mjs.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The canonical origin of the marketing site. */
export const SITE_ORIGIN = 'https://ptah.live';

/** Crawlers that feed AI answer engines. Blocking one is a warning, not an error. */
export const AI_CRAWLERS = [
  'GPTBot',
  'OAI-SearchBot',
  'ChatGPT-User',
  'ClaudeBot',
  'Claude-SearchBot',
  'PerplexityBot',
  'Google-Extended',
  'Bingbot',
  'Applebot-Extended',
];

const TITLE_MAX = 65;
const DESCRIPTION_MIN = 50;
const DESCRIPTION_MAX = 170;

// --------------------------------------------------------------------------
// HTML helpers
// --------------------------------------------------------------------------

/** Parse the attributes of one start tag (`<meta a="b" c>`) into a lower-cased map. */
export function parseAttributes(tag) {
  const attrs = {};
  const body = tag.replace(/^<[a-zA-Z0-9-]+/, '').replace(/\/?>$/, '');
  const re =
    /([^\s"'=<>`/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(body))) {
    attrs[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

/** Decode the few entities Angular's serializer emits in attributes and text. */
export function decodeEntities(text) {
  return text
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) =>
      String.fromCodePoint(parseInt(n, 16)),
    )
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/**
 * Drop everything a browser never renders as page content: comments, the raw
 * text of <script> and <style>, and whole <template> subtrees, nested ones
 * included. One left-to-right pass, so a "<!--" inside a style or script is
 * text there, not a comment. Tags that remain are live.
 */
export function stripInert(html) {
  const token = /<!--|<(script|style)\b[^>]*>|<(\/?)template\b[^>]*>/gi;
  let out = '';
  let depth = 0; // <template> nesting
  let from = 0; // start of the live text not yet copied
  let m;
  while ((m = token.exec(html))) {
    const before = html.slice(from, m.index);
    let resume;
    if (m[0] === '<!--') {
      const close = html.indexOf('-->', token.lastIndex);
      resume = close < 0 ? html.length : close + 3;
    } else if (m[1]) {
      const close = html
        .slice(token.lastIndex)
        .search(new RegExp(`</${m[1]}\\s*>`, 'i'));
      resume =
        close < 0
          ? html.length
          : html.indexOf('>', token.lastIndex + close) + 1;
    } else if (!m[2]) {
      if (depth === 0) out += before + ' ';
      depth++;
      from = token.lastIndex;
      continue;
    } else {
      if (depth > 0) depth--;
      else out += before + ' ';
      from = token.lastIndex;
      continue;
    }
    if (depth === 0) out += before + ' ';
    from = resume;
    token.lastIndex = resume;
  }
  // An unclosed <template> hides the rest of the document.
  return depth === 0 ? out + html.slice(from) : out;
}

/** Visible-ish text of an HTML fragment: tags and inert content removed, whitespace collapsed. */
export function textOf(html) {
  return decodeEntities(stripInert(html).replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/** Pull the SEO-relevant facts out of one HTML document. */
export function extractPage(html) {
  const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? '';
  const body = html.match(/<body\b[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? html;

  const titles = [...head.matchAll(/<title\b[^>]*>([\s\S]*?)<\/title>/gi)].map(
    (m) => textOf(m[1]),
  );

  const liveHead = stripInert(head);
  const meta = {};
  // Every live robots directive counts: a later noindex wins over an earlier
  // index. Tags inside comments, scripts or templates do nothing in a browser.
  const robotsMeta = [];
  for (const m of stripInert(html).matchAll(/<meta\b[^>]*>/gi)) {
    const a = parseAttributes(m[0]);
    const key = (a.name ?? a.property ?? '').toLowerCase();
    if (key === 'robots' || key === 'googlebot')
      robotsMeta.push((a.content ?? '').toLowerCase());
    if (key && !(key in meta) && liveHead.includes(m[0]))
      meta[key] = a.content ?? '';
  }

  const canonicals = [...liveHead.matchAll(/<link\b[^>]*>/gi)]
    .map((m) => parseAttributes(m[0]))
    .filter((a) =>
      (a.rel ?? '').toLowerCase().split(/\s+/).includes('canonical'),
    )
    .map((a) => a.href ?? '');

  const htmlLang =
    parseAttributes((html.match(/<html\b[^>]*>/i) ?? ['<html>'])[0]).lang ?? '';

  const h1s = [...body.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) =>
    textOf(m[1]),
  );

  const jsonLd = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    .filter((m) =>
      /application\/ld\+json/i.test(
        parseAttributes(`<script${m[1]}>`).type ?? '',
      ),
    )
    .map((m) => m[2]);

  return {
    titles,
    meta,
    robotsMeta,
    canonicals,
    htmlLang,
    h1s,
    jsonLd,
    bodyText: textOf(body),
  };
}

/** Every node in a JSON-LD document, flattening `@graph` and arrays. */
export function jsonLdNodes(doc) {
  const out = [];
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    out.push(node);
    if (node['@graph']) walk(node['@graph']);
  };
  walk(doc);
  return out;
}

const typesOf = (node) => [].concat(node['@type'] ?? []);

// --------------------------------------------------------------------------
// URL helpers
// --------------------------------------------------------------------------

/** Compare URLs without caring about a trailing slash on a non-root path. */
export function normalizeUrl(url) {
  try {
    const u = new URL(url);
    u.hash = '';
    let p = u.pathname.replace(/\/index\.html$/, '/');
    if (p.length > 1) p = p.replace(/\/+$/, '');
    return `${u.origin}${p}${u.search}`;
  } catch {
    return url;
  }
}

/** The site path a built file is served at: `download/index.html` -> `/download`. */
export function routeForFile(relPath) {
  const p = `/${relPath.split(path.sep).join('/')}`.replace(
    /\/index\.html$/,
    '/',
  );
  return p.length > 1 ? p.replace(/\/$/, '') : '/';
}

// --------------------------------------------------------------------------
// Checks
// --------------------------------------------------------------------------

/** A collector for errors and warnings, each tied to a file or URL. */
export function createReport() {
  const items = [];
  return {
    items,
    error: (where, message) => items.push({ level: 'error', where, message }),
    warn: (where, message) => items.push({ level: 'warning', where, message }),
    get errors() {
      return items.filter((i) => i.level === 'error');
    },
    get warnings() {
      return items.filter((i) => i.level === 'warning');
    },
  };
}

/**
 * Check one page. `expectedUrl` is the absolute URL the page is served at; the
 * canonical must point at it (or the page is excluded from the sitemap).
 * Returns the facts so site-level checks can reuse them.
 */
export function checkPage(
  html,
  where,
  report,
  { expectedUrl, origin = SITE_ORIGIN } = {},
) {
  const page = extractPage(html);
  const { titles, meta, canonicals, h1s, jsonLd } = page;

  page.noindex = page.robotsMeta.some((r) => /\b(noindex|none)\b/.test(r));

  // Title
  if (titles.length === 0 || !titles[0]) report.error(where, 'missing <title>');
  else {
    if (titles.length > 1)
      report.error(where, `${titles.length} <title> elements`);
    if (titles[0].length > TITLE_MAX)
      report.warn(
        where,
        `title is ${titles[0].length} characters; search results cut it after about ${TITLE_MAX - 5}`,
      );
  }

  // Description
  const description = meta['description'] ?? '';
  if (!description) report.error(where, 'missing meta description');
  else if (
    description.length < DESCRIPTION_MIN ||
    description.length > DESCRIPTION_MAX
  )
    report.warn(
      where,
      `meta description is ${description.length} characters (aim for ${DESCRIPTION_MIN}-${DESCRIPTION_MAX - 10})`,
    );

  // Canonical
  if (canonicals.length === 0)
    report.error(where, 'missing <link rel="canonical">');
  else if (canonicals.length > 1)
    report.error(where, `${canonicals.length} canonical links`);
  else {
    const c = canonicals[0];
    if (!/^https:\/\//.test(c))
      report.error(where, `canonical "${c}" is not an absolute https URL`);
    else if (!c.startsWith(origin))
      report.error(where, `canonical "${c}" points off ${origin}`);
    else if (
      expectedUrl &&
      !page.noindex &&
      normalizeUrl(c) !== normalizeUrl(expectedUrl)
    )
      report.error(
        where,
        `canonical "${c}" does not match the page's own URL ${expectedUrl}`,
      );
  }
  page.canonical = canonicals[0] ?? '';

  // Language
  if (!page.htmlLang) report.warn(where, '<html> has no lang attribute');

  // Headings
  if (h1s.length === 0) report.error(where, 'no <h1> (empty prerender?)');
  else if (h1s.length > 1)
    report.warn(where, `${h1s.length} <h1> elements; use one per page`);
  else if (!h1s[0]) report.error(where, '<h1> is empty');

  // Social preview
  for (const key of [
    'og:title',
    'og:description',
    'og:image',
    'og:url',
    'twitter:card',
  ]) {
    if (!meta[key]) report.warn(where, `missing ${key}`);
  }
  for (const key of ['og:image', 'twitter:image']) {
    const v = meta[key];
    if (v && !/^https:\/\//.test(v))
      report.warn(
        where,
        `${key} "${v}" is relative; LinkedIn, Slack and others need an absolute https URL`,
      );
  }
  if (
    meta['og:url'] &&
    page.canonical &&
    normalizeUrl(meta['og:url']) !== normalizeUrl(page.canonical)
  )
    report.warn(
      where,
      `og:url "${meta['og:url']}" differs from the canonical "${page.canonical}"`,
    );

  // Structured data
  page.nodes = [];
  jsonLd.forEach((raw, i) => {
    try {
      page.nodes.push(...jsonLdNodes(JSON.parse(raw)));
    } catch (e) {
      report.error(
        where,
        `JSON-LD block ${i + 1} is not valid JSON: ${e.message}`,
      );
    }
  });
  for (const node of page.nodes) {
    if (
      node['@context'] &&
      !/schema\.org/.test(JSON.stringify(node['@context']))
    )
      report.warn(where, `JSON-LD @context is not schema.org`);
  }

  // FAQPage markup only counts, and is only allowed, when the questions are visible.
  for (const faq of page.nodes.filter((n) => typesOf(n).includes('FAQPage'))) {
    const questions = [].concat(faq.mainEntity ?? []);
    if (questions.length === 0) report.error(where, 'FAQPage has no questions');
    for (const q of questions) {
      const name = (q?.name ?? '').trim();
      const answer = textOf(q?.acceptedAnswer?.text ?? '');
      if (!name || !answer)
        report.error(
          where,
          'FAQPage question without a name or an accepted answer',
        );
      else if (!page.bodyText.includes(name))
        report.error(
          where,
          `FAQPage question "${name}" is not visible on the page`,
        );
      else if (!page.bodyText.includes(answer))
        report.error(
          where,
          `FAQPage answer to "${name}" does not match the visible text`,
        );
    }
  }

  return page;
}

/** Parse robots.txt into groups of { agents, allow[], disallow[] } plus sitemap lines. */
export function parseRobots(text) {
  const groups = [];
  const sitemaps = [];
  let current = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (key === 'user-agent') {
      if (!lastWasAgent || !current) {
        current = { agents: [], allow: [], disallow: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (key === 'sitemap') sitemaps.push(value);
    else if (current && key === 'allow') current.allow.push(value);
    else if (current && key === 'disallow') current.disallow.push(value);
  }
  return { groups, sitemaps };
}

/** True when a robots.txt path pattern (with `*` and a trailing `$`) matches `urlPath`. */
export function robotsRuleMatches(pattern, urlPath) {
  if (!pattern) return false; // an empty Disallow allows everything
  const anchored = pattern.endsWith('$');
  const body = (anchored ? pattern.slice(0, -1) : pattern)
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${body}${anchored ? '$' : ''}`).test(urlPath);
}

/**
 * Whether `agent` may crawl `urlPath`, as Google reads robots.txt: only the
 * most specific user-agent token that matches the agent counts, the rules of
 * every group naming that token are combined (or of every `*` group when no
 * token matches), the longest matching rule wins, and Allow wins a tie.
 */
export function robotsAllows(robots, agent, urlPath = '/') {
  const name = agent.toLowerCase();
  const tokens = robots.groups
    .flatMap((g) => g.agents)
    .filter((a) => a !== '*' && name.startsWith(a));
  const token = tokens.reduce((a, b) => (b.length > a.length ? b : a), '');
  let groups = token
    ? robots.groups.filter((g) => g.agents.includes(token))
    : [];
  if (groups.length === 0)
    groups = robots.groups.filter((g) => g.agents.includes('*'));
  let best = null;
  for (const g of groups) {
    for (const [rules, allow] of [
      [g.allow, true],
      [g.disallow, false],
    ]) {
      for (const rule of rules) {
        if (!robotsRuleMatches(rule, urlPath)) continue;
        if (
          !best ||
          rule.length > best.length ||
          (rule.length === best.length && allow)
        )
          best = { length: rule.length, allow };
      }
    }
  }
  return best ? best.allow : true;
}

/** True when the robots rules for `agent` block the site root. */
export function robotsBlocksRoot(robots, agent) {
  return !robotsAllows(robots, agent, '/');
}

export function checkRobots(
  text,
  where,
  report,
  { origin = SITE_ORIGIN } = {},
) {
  const robots = parseRobots(text);
  if (robotsBlocksRoot(robots, 'Googlebot'))
    report.error(where, 'robots.txt blocks the whole site for Googlebot');
  for (const bot of AI_CRAWLERS) {
    if (robotsBlocksRoot(robots, bot))
      report.warn(
        where,
        `robots.txt blocks ${bot}, so AI answers cannot cite the site`,
      );
  }
  if (robots.sitemaps.length === 0)
    report.warn(where, 'robots.txt has no Sitemap: line');
  for (const s of robots.sitemaps) {
    if (!s.startsWith(`${origin}/`))
      report.warn(where, `Sitemap: ${s} is not on ${origin}`);
  }
  return robots;
}

/** Parse the <loc> values out of a sitemap or sitemap index. */
/** True when a response body is a sitemap, not an HTML error page served with 200. */
export function isSitemapXml(text) {
  // The document's first element, after the XML prolog, comments and doctype.
  const rest = (text ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/^(?:\s+|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>]*>)*/i, '');
  return /^<(?:[\w.-]+:)?(urlset|sitemapindex)\b/i.test(rest);
}

export function parseSitemap(xml) {
  const isIndex = /<sitemapindex\b/i.test(xml);
  const locs = [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)].map((m) =>
    decodeEntities(m[1]),
  );
  return { isIndex, locs };
}

export function checkSitemap(
  xml,
  where,
  report,
  { origin = SITE_ORIGIN } = {},
) {
  if (!isSitemapXml(xml)) {
    report.error(where, 'sitemap is not a <urlset> or <sitemapindex>');
    return { isIndex: false, locs: [] };
  }
  const sitemap = parseSitemap(xml);
  if (sitemap.locs.length === 0) report.error(where, 'sitemap lists no URLs');
  const seen = new Set();
  for (const loc of sitemap.locs) {
    if (!loc.startsWith(`${origin}/`) && loc !== origin)
      report.error(where, `sitemap URL ${loc} is not on ${origin}`);
    const key = normalizeUrl(loc);
    if (seen.has(key)) report.warn(where, `sitemap lists ${loc} twice`);
    seen.add(key);
  }
  for (const m of xml.matchAll(/<lastmod>\s*([^<]+?)\s*<\/lastmod>/gi)) {
    const d = Date.parse(m[1]);
    if (Number.isNaN(d)) report.error(where, `lastmod "${m[1]}" is not a date`);
    else if (d > Date.now() + 36 * 3600 * 1000)
      report.warn(where, `lastmod ${m[1]} is in the future`);
  }
  return sitemap;
}

/** llms.txt: an H1, a one-paragraph summary as a blockquote, and working https links. */
export function checkLlmsTxt(text, where, report) {
  const lines = text.split(/\r?\n/);
  const first = lines.find((l) => l.trim());
  if (!first || !/^# \S/.test(first))
    report.error(where, 'llms.txt must start with a "# Name" heading');
  if (!lines.some((l) => /^> \S/.test(l)))
    report.warn(where, 'llms.txt has no "> summary" line');
  const links = [
    ...[...text.matchAll(/\]\((\S+?)\)/g)].map((m) => m[1]),
    ...[...text.matchAll(/(?<![(\w])(https?:\/\/[^\s)>\]]+)/g)].map((m) =>
      m[1].replace(/[.,;:]+$/, ''),
    ),
  ];
  for (const link of links) {
    if (/^http:\/\//.test(link))
      report.warn(where, `llms.txt link ${link} is not https`);
  }
  return [...new Set(links.filter((l) => /^https:\/\//.test(l)))];
}

// --------------------------------------------------------------------------
// Static build mode
// --------------------------------------------------------------------------

function listHtml(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listHtml(full, base));
    else if (entry.name === 'index.html') out.push(path.relative(base, full));
  }
  return out;
}

const INDEXNOW_KEY_FILE = /^[0-9a-f]{32}\.txt$/;

/** The IndexNow keys in a folder: files named `<32 hex>.txt` whose content is their own name. */
export function indexNowKeys(dir) {
  return fs
    .readdirSync(dir)
    .filter((f) => INDEXNOW_KEY_FILE.test(f))
    .map((f) => f.replace(/\.txt$/, ''))
    .filter(
      (k) => fs.readFileSync(path.join(dir, `${k}.txt`), 'utf8').trim() === k,
    );
}

/** Check a static build directory. Returns the report. */
export function checkDist(dir, { origin = SITE_ORIGIN } = {}) {
  const report = createReport();
  if (!fs.existsSync(dir)) {
    report.error(dir, 'build directory does not exist');
    return report;
  }
  const read = (rel) => {
    const f = path.join(dir, rel);
    return fs.existsSync(f) && fs.statSync(f).isFile()
      ? fs.readFileSync(f, 'utf8')
      : null;
  };

  const pages = new Map(); // route -> page facts
  for (const rel of listHtml(dir)) {
    const route = routeForFile(rel);
    const html = fs.readFileSync(path.join(dir, rel), 'utf8');
    if (/<app-root>\s*<\/app-root>/.test(html)) {
      report.error(rel, 'empty <app-root>: the page was not prerendered');
      continue;
    }
    pages.set(
      route,
      checkPage(html, rel, report, {
        expectedUrl: `${origin}${route === '/' ? '/' : route}`,
        origin,
      }),
    );
  }
  if (!pages.has('/'))
    report.error(dir, 'no prerendered home page (index.html)');

  const home = pages.get('/');
  if (
    home &&
    !home.nodes.some((n) => typesOf(n).includes('SoftwareApplication'))
  )
    report.error('index.html', 'home page has no SoftwareApplication JSON-LD');

  const robotsTxt = read('robots.txt');
  if (robotsTxt === null) report.error('robots.txt', 'missing');
  else checkRobots(robotsTxt, 'robots.txt', report, { origin });

  const sitemapXml = read('sitemap.xml');
  if (sitemapXml === null) report.error('sitemap.xml', 'missing');
  else {
    const { locs } = checkSitemap(sitemapXml, 'sitemap.xml', report, {
      origin,
    });
    const inSitemap = new Set(locs.map(normalizeUrl));
    for (const loc of locs) {
      const route = new URL(loc).pathname.replace(/\/$/, '') || '/';
      const page = pages.get(route);
      if (!page)
        report.error(
          'sitemap.xml',
          `${loc} has no prerendered page in the build`,
        );
      else if (page.noindex)
        report.error(
          'sitemap.xml',
          `${loc} is marked noindex but listed in the sitemap`,
        );
    }
    for (const [route, page] of pages) {
      if (page.noindex) continue;
      const url = normalizeUrl(`${origin}${route}`);
      if (!inSitemap.has(url))
        report.error(
          'sitemap.xml',
          `prerendered page ${route} is missing from the sitemap (add it, or mark the page noindex)`,
        );
    }
  }

  const llms = read('llms.txt');
  if (llms === null)
    report.warn(
      'llms.txt',
      'missing; AI engines read it for a quotable summary',
    );
  else {
    for (const link of checkLlmsTxt(llms, 'llms.txt', report)) {
      if (!link.startsWith(`${origin}/`) && link !== origin) continue;
      const p = new URL(link).pathname;
      const route = p.replace(/\/$/, '') || '/';
      if (!pages.has(route) && read(p.replace(/^\//, '')) === null)
        report.error(
          'llms.txt',
          `link ${link} points at a page that is not in the build`,
        );
    }
  }

  // IndexNow: the post-deploy ping needs exactly one key file holding its own name.
  const keyFiles = fs.readdirSync(dir).filter((f) => INDEXNOW_KEY_FILE.test(f));
  const keys = indexNowKeys(dir);
  for (const f of keyFiles) {
    if (!keys.includes(f.replace(/\.txt$/, '')))
      report.error(f, 'IndexNow key file must contain only its own key');
  }
  if (keyFiles.length === 0)
    report.error(
      dir,
      'no IndexNow key file (<32 hex characters>.txt); the post-deploy IndexNow ping needs one',
    );
  else if (keys.length > 1)
    report.error(dir, `${keys.length} IndexNow key files; keep exactly one`);

  return report;
}

// --------------------------------------------------------------------------
// Live mode
// --------------------------------------------------------------------------

const UA =
  'PtahCode-site-check/1.0 (+https://github.com/Hive-Academy/PtahCode)';

/** Each request, body included, must finish within this, so one stalled answer cannot use up the job. */
export const REQUEST_TIMEOUT_MS = 20_000;
/** Most sitemap files and pages one live check reads; more is reported as an error. */
export const MAX_SITEMAPS = 50;
export const MAX_PAGES = 1000;
const PAGE_CONCURRENCY = 6;
/**
 * A live check starts no request after this and aborts the ones in flight, so
 * it always prints its findings before the workflow step's own limit.
 */
export const LIVE_DEADLINE_MS = 240_000;
const MAX_TIMER_MS = 2 ** 31 - 1;

/** The per-request timeout, plus `signal` when the caller has one. */
export function requestSignal(signal) {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

async function get(url, { signal } = {}) {
  // The signal also aborts reading the body.
  const res = await fetch(url, {
    redirect: 'follow',
    headers: { 'user-agent': UA },
    signal: requestSignal(signal),
  });
  return {
    status: res.status,
    redirected: res.redirected,
    finalUrl: res.url,
    headers: res.headers,
    text: await res.text(),
  };
}

/** Check a deployed site through its robots.txt and sitemap. Returns the report. */
export async function checkLive(
  origin,
  { fetchUrl = get, deadlineMs = LIVE_DEADLINE_MS } = {},
) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), deadlineMs);
  timer.unref?.();
  try {
    return await checkLiveUntil(origin, fetchUrl, stop.signal, deadlineMs);
  } finally {
    clearTimeout(timer);
  }
}

async function checkLiveUntil(origin, fetchUrl, stopSignal, deadlineMs) {
  const report = createReport();
  origin = origin.replace(/\/+$/, '');
  const timedOut = () => stopSignal.aborted;
  const fetchAny = (url) => fetchUrl(url, { signal: stopSignal });

  const fetchOk = async (url, what) => {
    try {
      const r = await fetchAny(url);
      if (r.status !== 200) {
        report.error(url, `${what} returned HTTP ${r.status}`);
        return null;
      }
      return r;
    } catch (e) {
      // A request cut off by the time limit is counted once, at the end.
      if (!timedOut())
        report.error(url, `${what} could not be fetched: ${e.message}`);
      return null;
    }
  };

  // A missing robots.txt means "crawl everything", so it is only a warning.
  const robots = await fetchAny(`${origin}/robots.txt`).catch(() => null);
  const sitemapUrls = [];
  if (robots?.status === 200)
    sitemapUrls.push(
      ...checkRobots(robots.text, `${origin}/robots.txt`, report, { origin })
        .sitemaps,
    );
  else if (!timedOut())
    report.warn(
      `${origin}/robots.txt`,
      `no robots.txt (HTTP ${robots?.status ?? 'error'}); crawlers have to guess where the sitemap is`,
    );
  if (sitemapUrls.length === 0 && !timedOut()) {
    // Astro/Starlight writes sitemap-index.xml; most other sites write sitemap.xml.
    for (const candidate of [
      `${origin}/sitemap.xml`,
      `${origin}/sitemap-index.xml`,
    ]) {
      if (timedOut()) break;
      const r = await fetchAny(candidate).catch(() => null);
      // A soft 404 page served with 200 is not a sitemap; try the next name.
      if (r?.status === 200 && isSitemapXml(r.text)) {
        sitemapUrls.push(candidate);
        break;
      }
    }
    if (sitemapUrls.length === 0 && !timedOut())
      report.error(
        origin,
        'no sitemap found at /sitemap.xml or /sitemap-index.xml',
      );
  }

  const pageUrls = new Set();
  const queue = [...sitemapUrls];
  const seenMaps = new Set();
  while (queue.length && !timedOut()) {
    const url = queue.shift();
    if (seenMaps.has(url)) continue;
    if (seenMaps.size >= MAX_SITEMAPS) {
      report.error(
        origin,
        `stopped after ${MAX_SITEMAPS} sitemap files; pages in the rest were not checked`,
      );
      break;
    }
    seenMaps.add(url);
    const r = await fetchOk(url, 'sitemap');
    if (!r) continue;
    const { isIndex, locs } = checkSitemap(r.text, url, report, { origin });
    if (isIndex) queue.push(...locs);
    else for (const loc of locs) pageUrls.add(loc);
  }
  if (sitemapUrls.length > 0 && pageUrls.size === 0 && !timedOut())
    report.error(origin, 'the sitemap lists no pages');

  // Every sitemap page, a few at a time.
  const pages = [...pageUrls];
  if (pages.length > MAX_PAGES)
    report.error(
      origin,
      `the sitemap lists ${pages.length} pages; only the first ${MAX_PAGES} were checked`,
    );
  const todo = pages.slice(0, MAX_PAGES);
  const total = todo.length;
  let checked = 0;
  const checkOne = async (url) => {
    const r = await fetchOk(url, 'page');
    if (!timedOut()) checked++;
    if (!r) return;
    // Any redirect counts, even one that only adds or drops a slash.
    const moved =
      r.redirected ||
      (r.finalUrl && new URL(r.finalUrl).href !== new URL(url).href);
    if (moved) {
      report.error(
        url,
        `redirects to ${r.finalUrl}; list the final URL in the sitemap instead`,
      );
      return;
    }
    const xRobots = (r.headers.get?.('x-robots-tag') ?? '').toLowerCase();
    if (/noindex/.test(xRobots))
      report.error(
        url,
        `X-Robots-Tag: ${xRobots} hides a sitemap page from search`,
      );
    const page = checkPage(r.text, url, report, { expectedUrl: url, origin });
    if (page.noindex)
      report.error(url, 'page in the sitemap is marked noindex');
  };
  const workers = Array.from(
    { length: Math.min(PAGE_CONCURRENCY, todo.length) },
    async () => {
      while (todo.length && !timedOut()) await checkOne(todo.shift());
    },
  );
  await Promise.all(workers);

  if (timedOut()) {
    report.error(
      origin,
      `stopped at the ${Math.round(deadlineMs / 1000)}-second time limit after checking ${checked} of the ${total} pages found so far; the rest were not checked`,
    );
    return report;
  }

  const llms = await fetchAny(`${origin}/llms.txt`).catch(() => null);
  if (timedOut()) {
    report.error(
      origin,
      `stopped at the ${Math.round(deadlineMs / 1000)}-second time limit while reading llms.txt; all ${total} pages were checked`,
    );
    return report;
  }
  if (llms?.status === 200)
    checkLlmsTxt(llms.text, `${origin}/llms.txt`, report);

  return report;
}

// --------------------------------------------------------------------------
// CLI
// --------------------------------------------------------------------------

export function printReport(
  report,
  { label, github = !!process.env.GITHUB_ACTIONS } = {},
) {
  for (const { level, where, message } of report.items) {
    if (github) {
      // One annotation per finding; `where` is a build-relative file or a URL.
      console.log(`::${level} title=SEO check::${where}: ${message}`);
    } else {
      console.log(
        `${level === 'error' ? 'ERROR' : 'warn '}  ${where}: ${message}`,
      );
    }
  }
  console.log(
    `${label}: ${report.errors.length} error(s), ${report.warnings.length} warning(s)`,
  );
}

async function main(argv) {
  const dirs = [];
  const urls = [];
  let strict = false;
  let deadlineMs = LIVE_DEADLINE_MS;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dir') dirs.push(argv[++i]);
    else if (argv[i] === '--deadline') {
      deadlineMs = Number(argv[++i]) * 1000;
      // setTimeout fires at once for delays above 2^31 - 1 ms (about 24 days).
      if (
        !Number.isFinite(deadlineMs) ||
        deadlineMs <= 0 ||
        deadlineMs > MAX_TIMER_MS
      ) {
        console.error('--deadline takes a number of seconds, up to 2147483');
        return 2;
      }
    } else if (argv[i] === '--url') urls.push(argv[++i]);
    else if (argv[i] === '--strict') strict = true;
    else {
      console.error(`unknown argument ${argv[i]}`);
      return 2;
    }
  }
  if (!dirs.length && !urls.length) {
    console.error(
      'usage: check-site.mjs --dir <build dir> | --url <origin> [--deadline <seconds>] [--strict]',
    );
    return 2;
  }
  let failed = false;
  for (const dir of dirs) {
    const report = checkDist(dir);
    printReport(report, { label: dir });
    failed ||=
      report.errors.length > 0 || (strict && report.warnings.length > 0);
  }
  for (const url of urls) {
    const report = await checkLive(url, { deadlineMs });
    printReport(report, { label: url, github: false });
    failed ||=
      report.errors.length > 0 || (strict && report.warnings.length > 0);
  }
  return failed ? 1 : 0;
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
) {
  // exitCode, not exit(): Node then writes all of a long report to a pipe first.
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
