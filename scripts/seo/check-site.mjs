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

import { randomUUID } from 'node:crypto';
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
const NAMED_ENTITIES = {
  quot: '"',
  apos: "'",
  lt: '<',
  gt: '>',
  nbsp: ' ',
  amp: '&',
};

/**
 * Decode character references and the few named entities Angular's
 * serializer emits, in one pass, so an "&" that a reference produces never
 * starts another one. A reference to no real character is left as written.
 */
export function decodeEntities(text) {
  return text.replace(
    /&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|(quot|apos|lt|gt|nbsp|amp));/g,
    (ref, dec, hex, name) => {
      if (name) return NAMED_ENTITIES[name];
      const cp = dec !== undefined ? Number(dec) : parseInt(hex, 16);
      return cp <= 0x10ffff ? String.fromCodePoint(cp) : ref;
    },
  );
}

// The rest of a tag after its name: attributes up to the ">" that ends it. A
// ">" inside a quoted attribute value (content="A > B") does not end the tag;
// a quote only opens a value right after "=", as in the HTML tokenizer. The
// three alternatives never match the same text, so a tag with no closing ">"
// fails in one pass instead of backtracking through every split.
const TAG_ATTRS = `(?:=\\s*"[^"]*"|=\\s*'[^']*'|=(?!\\s*["'])|[^>=])*`;
const TAG_REST = `${TAG_ATTRS}>`;
// What stripInert leaves in place of a text-only element's content when it is
// given a `raw` table: a random key and the index of that element's record in
// the table. The key is new for each document, so text in the source can never
// pass for a slot, and the source itself is left as it is.
const rawSlot = (key, index) => `\uE000${key}:${index}\uE001`;
// A tag as stripInert copies it: a "<" or ">" inside a quoted attribute value
// becomes a reference, so no later scan can take tag-like text in a value
// (content="How to write a <title>") for an element. parseAttributes decodes
// the references, so every value reads as it did.
const inertTag = (tag) =>
  tag.replace(
    /(=\s*)("[^"]*"|'[^']*')/g,
    (_, eq, value) => eq + value.replace(/</g, '&lt;').replace(/>/g, '&gt;'),
  );

/**
 * Drop everything that is not live markup: comments, the text of elements
 * whose content is never parsed as tags (<script>, <style>, <textarea>,
 * <title> and the like), and whole <template> subtrees, nested ones included.
 * One left-to-right pass, so a "<!--" inside a style or script is text there,
 * not a comment. Tags that remain are live. With a `raw` array, those
 * text-only elements keep their tags, and their content moves into `raw` as
 * { name, tag, text } (the element name in lower case, its opening tag and its
 * content), leaving a slot with `key` and its index in its place: text
 * inside a script can then
 * never be read as a tag, such as a "</head>" in a string (JSON-LD and the
 * title are read back from `raw`, by the element that held them).
 */
export function stripInert(html, { raw = null, key = '' } = {}) {
  const token = new RegExp(
    // Every other complete tag is a token too, so a scan resumes after the
    // tag's last ">" and never inside one of its quoted values.
    `<!--|<(script|style|textarea|title|xmp|iframe|noembed|noframes)(?=[\\s/>])${TAG_REST}|<(\\/?)(template)(?=[\\s/>])${TAG_REST}|<\\/?[a-zA-Z][^\\s/>]*${TAG_REST}`,
    'gi',
  );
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
      const closeAt = close < 0 ? html.length : token.lastIndex + close;
      resume = close < 0 ? html.length : html.indexOf('>', closeAt) + 1;
      if (raw && depth === 0) {
        raw.push({
          name: m[1].toLowerCase(),
          tag: html.slice(m.index, token.lastIndex),
          text: html.slice(token.lastIndex, closeAt),
        });
        out +=
          before +
          inertTag(html.slice(m.index, token.lastIndex)) +
          rawSlot(key, raw.length - 1) +
          html.slice(closeAt, resume);
        from = resume;
        token.lastIndex = resume;
        continue;
      }
    } else if (!m[3]) {
      // Any other tag: copied as it stands, outside a template.
      if (depth === 0) out += before + inertTag(m[0]);
      from = token.lastIndex;
      continue;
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

/** True when a robots directive list ("noindex, nofollow") holds noindex or none as a whole directive. */
export function hasNoindex(directives) {
  return directives
    .toLowerCase()
    .split(',')
    .some((d) => ['noindex', 'none'].includes(d.trim()));
}

/** Directive names that take a value after a colon; any other "name:" starts a crawler-scoped list. */
const VALUED_DIRECTIVES = new Set([
  'max-snippet',
  'max-image-preview',
  'max-video-preview',
  'unavailable_after',
  'indexifembedded',
]);

/**
 * True when an X-Robots-Tag header hides the page from `agent`: a noindex or
 * none that is unscoped or scoped to that crawler ("googlebot: noindex").
 * Pass an array to give each header line on its own: a crawler name scopes
 * only the rest of its own line. A string is read as one line.
 */
export function headerNoindex(header, agent = 'googlebot') {
  return xRobotsDirectives(header, agent).some((d) => d.applies);
}

/**
 * True when a joined X-Robots-Tag value (fetch() joins repeated header lines
 * with ", " and loses the line breaks) holds a bare noindex or none after
 * another crawler's name. Read as one line it binds only that crawler; sent as
 * a line of its own it binds `agent` too. The value alone cannot tell which.
 */
export function headerMayNoindex(header, agent = 'googlebot') {
  return xRobotsDirectives(header, agent).some((d) => !d.applies && !d.named);
}

/** The noindex and none directives of each X-Robots-Tag line, with their scope. */
function xRobotsDirectives(header, agent) {
  const out = [];
  for (const line of Array.isArray(header) ? header : [header]) {
    let scope = null; // null: applies to every crawler
    for (const raw of String(line).toLowerCase().split(',')) {
      let d = raw.trim();
      const m = d.match(/^([a-z0-9_.-]+)\s*:\s*(.*)$/);
      const named = Boolean(m && !VALUED_DIRECTIVES.has(m[1]));
      if (named) {
        scope = m[1];
        d = m[2].trim();
      }
      if (['noindex', 'none'].includes(d))
        out.push({ applies: scope === null || scope === agent, named });
    }
  }
  return out;
}

/** Visible-ish text of an HTML fragment: tags and inert content removed, whitespace collapsed. */
const ANY_TAG = new RegExp(`<[/!?]?[a-zA-Z]${TAG_REST}`, 'g');

export function textOf(html) {
  return decodeEntities(stripInert(html).replace(ANY_TAG, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/** Pull the SEO-relevant facts out of one HTML document. */
export function extractPage(source) {
  // Only live elements count: comments and <template> content are dropped
  // first. Text-only elements (script, style, title, textarea and the like)
  // keep their tags, but their content waits in `raw`, so a "</head>" or a
  // "<meta>" inside a script's string never counts as markup.
  const raw = [];
  const slotKey = randomUUID();
  const html = stripInert(source, { raw, key: slotKey });
  // The text-only elements named `name` whose content sat in `fragment`, read
  // by the record stripInert made for each, never by tag-like text around it.
  const rawIn = (fragment, name) =>
    [...fragment.matchAll(new RegExp(rawSlot(slotKey, '(\\d+)'), 'g'))]
      .map((m) => raw[Number(m[1])])
      .filter((r) => r?.name === name);
  const tag = (name, flags = 'i') =>
    new RegExp(`<${name}(?=[\\s/>])${TAG_REST}`, flags);
  const head =
    html.match(
      // "</head>" may be left out: then the <body> start tag ends the head.
      new RegExp(
        `<head(?=[\\s/>])${TAG_REST}([\\s\\S]*?)(?:<\\/head\\s*>|(?=<body(?=[\\s/>])))`,
        'i',
      ),
    )?.[1] ?? '';
  const body =
    html.match(
      new RegExp(`<body(?=[\\s/>])${TAG_REST}([\\s\\S]*)<\\/body\\s*>`, 'i'),
    )?.[1] ?? html;

  // The title is text only: its content is read as it stands, with
  // references decoded.
  const titles = rawIn(head, 'title').map((r) =>
    decodeEntities(r.text).replace(/\s+/g, ' ').trim(),
  );

  const liveHead = stripInert(head);
  const meta = {};
  // Every live robots directive counts: a later noindex wins over an earlier
  // index. Tags inside comments, scripts or templates do nothing in a browser.
  const robotsMeta = [];
  for (const m of stripInert(html).matchAll(tag('meta', 'gi'))) {
    const a = parseAttributes(m[0]);
    const key = (a.name ?? a.property ?? '').toLowerCase();
    if (key === 'robots' || key === 'googlebot')
      robotsMeta.push((a.content ?? '').toLowerCase());
    if (key && !(key in meta) && liveHead.includes(m[0]))
      meta[key] = a.content ?? '';
  }

  const canonicals = [...liveHead.matchAll(tag('link', 'gi'))]
    .map((m) => parseAttributes(m[0]))
    .filter((a) =>
      (a.rel ?? '').toLowerCase().split(/\s+/).includes('canonical'),
    )
    .map((a) => a.href ?? '');

  const htmlLang =
    parseAttributes((html.match(tag('html')) ?? ['<html>'])[0]).lang ?? '';

  const h1s = [
    ...stripInert(body).matchAll(
      new RegExp(`<h1(?=[\\s/>])${TAG_REST}([\\s\\S]*?)<\\/h1\\s*>`, 'gi'),
    ),
  ].map((m) => textOf(m[1]));

  // A JSON-LD block is a live <script> (one inside a <textarea> is text) of
  // type application/ld+json; its text comes back from `raw`.
  const jsonLd = rawIn(html, 'script')
    .filter(
      (r) =>
        (parseAttributes(r.tag).type ?? '')
          .split(';')[0]
          .trim()
          .toLowerCase() === 'application/ld+json',
    )
    .map((r) => r.text);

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

/** The build route a site URL maps to, the same key as routeForFile: /download/index.html is /download. */
export function routeForUrl(url) {
  const p = new URL(url).pathname.replace(/\/index\.html$/, '/');
  return p.length > 1 ? p.replace(/\/+$/, '') : '/';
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

  page.noindex = page.robotsMeta.some(hasNoindex);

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
    // The scheme, "//" and a host must be written out: the URL parser
    // repairs "https:ptah.live", "https:\\ptah.live" or "https:///ptah.live"
    // into https://ptah.live/, which a crawler need not do. It also drops
    // tabs and line breaks anywhere and trims control characters and spaces
    // at the ends, so "https://&#9;/ptah.live/" or a trailing &#1; would pass.
    const url =
      /^https:\/\/[^/\\?#]/i.test(c) &&
      !/[\p{Cc}\s]/u.test(c) &&
      URL.canParse(c)
        ? new URL(c)
        : null;
    if (url?.protocol !== 'https:')
      report.error(where, `canonical "${c}" is not an absolute https URL`);
    // Compare parsed origins: https://PTAH.LIVE/ is the site, and
    // https://ptah.live.example/ is not, though it starts the same way.
    else if (url.origin !== new URL(origin).origin)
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
      const rawName = q?.name;
      const rawAnswer = q?.acceptedAnswer?.text;
      const name = typeof rawName === 'string' ? rawName.trim() : '';
      const answer = typeof rawAnswer === 'string' ? textOf(rawAnswer) : '';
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
    // As in Google's parser, only a rule ends a run of user-agent lines; a
    // Sitemap: or other line between them leaves them in one group.
    if (key === 'sitemap') sitemaps.push(value);
    else if (key === 'allow' || key === 'disallow') {
      lastWasAgent = false;
      if (current) current[key].push(robotsEscape(value));
    }
  }
  return { groups, sitemaps };
}

/**
 * A robots.txt path or pattern in one spelling, as Google compares them:
 * non-ASCII characters percent-encoded as UTF-8 and every %xx escape in
 * upper case, so "/café" and "/caf%c3%a9" match the same URLs.
 */
export function robotsEscape(path) {
  return path
    .replace(/%[0-9a-fA-F]{2}/g, (e) => e.toUpperCase())
    .replace(/[^\p{ASCII}]+/gu, (chars) =>
      [...new TextEncoder().encode(chars)]
        .map((b) => `%${b.toString(16).toUpperCase().padStart(2, '0')}`)
        .join(''),
    );
}

/** True when a robots.txt path pattern (with `*` and a trailing `$`) matches `urlPath`. */
export function robotsRuleMatches(pattern, urlPath) {
  if (!pattern) return false; // an empty Disallow allows everything
  pattern = robotsEscape(pattern);
  urlPath = robotsEscape(urlPath);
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

/** robotsAllows for a full URL: its path and query, as crawlers match them. */
export function robotsAllowsUrl(robots, agent, url) {
  const u = new URL(url);
  return robotsAllows(robots, agent, `${u.pathname}${u.search}`);
}

/** True when the robots rules for `agent` block the site root. */
export function robotsBlocksRoot(robots, agent) {
  return !robotsAllows(robots, agent, '/');
}

/**
 * True when `url` is an absolute http(s) URL on the same origin as `origin`
 * (":443" and case included). A blob: URL reports its inner origin, so the
 * scheme is checked too.
 */
export function onOrigin(url, origin) {
  const u = URL.parse(url);
  return (
    u !== null &&
    (u.protocol === 'https:' || u.protocol === 'http:') &&
    u.origin === URL.parse(origin)?.origin
  );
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
    if (!onOrigin(s, origin))
      report.warn(where, `Sitemap: ${s} is not on ${origin}`);
  }
  return robots;
}

// The characters of an XML name (letters and digits of any script included),
// less the colon, which splits a prefix from the local name.
const XML_NAME = '[\\p{L}\\p{M}\\p{N}_.\\-\\u00B7\\u203F\\u2040]+';

/** The namespace the Sitemap protocol puts <urlset> and <sitemapindex> in. */
export const SITEMAP_NS = 'http://www.sitemaps.org/schemas/sitemap/0.9';

/**
 * The sitemap root of a response body, or null when the body is not a
 * sitemap (an HTML error page served with 200, or a root outside the Sitemap
 * namespace, which search engines reject).
 */
function sitemapRoot(text) {
  // The document's first element, after the XML prolog, comments and doctype.
  const rest = (text ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/^(?:\s+|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>]*>)*/i, '');
  const m = rest.match(
    new RegExp(
      `^<(?:(${XML_NAME}):)?(urlset|sitemapindex)((?:\\s+[^\\s=/><]+(?:\\s*=\\s*(?:"[^"<]*"|'[^'<]*'|[^\\s>"'<][^\\s><]*))?)*)\\s*\\/?>`,
      'iu',
    ),
  );
  if (!m) return null;
  // The root's own declaration for its prefix (xmlns:p) or, with none, the
  // default one (xmlns) must name the Sitemap namespace.
  const prefix = m[1] ?? '';
  const declares = prefix ? `xmlns:${prefix}` : 'xmlns';
  for (const a of m[3].matchAll(
    /\s+([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/gy,
  )) {
    if (a[1] !== declares) continue;
    // XML attribute values are always quoted; an unquoted or missing value
    // (a bare xmlns) is malformed.
    const value = a[2] ?? a[3];
    if (value === undefined) return null;
    if (decodeEntities(value) !== SITEMAP_NS) return null;
    return { prefix, name: m[2].toLowerCase() };
  }
  return null;
}

export function isSitemapXml(text) {
  return sitemapRoot(text) !== null;
}

// One XML token: a comment, CDATA, a processing instruction or doctype, a
// start, end or empty-element tag, or a run of text. An unquoted attribute
// value never starts with a quote, so a quoted value has only one reading and
// a tag with no closing ">" fails in one pass instead of backtracking. No
// attribute takes a "<" (XML forbids it in values), so a broken tag fails at
// the next "<" and many broken tags in a row are read in one pass.
const XML_TOKEN = new RegExp(
  [
    '<!--[\\s\\S]*?(?:-->|$)',
    '<!\\[CDATA\\[([\\s\\S]*?)(?:\\]\\]>|$)',
    // A processing instruction runs to its own "?>", whatever it holds.
    '<\\?[\\s\\S]*?(?:\\?>|$)',
    '<!DOCTYPE[^[>]*(?:\\[[\\s\\S]*?\\][^>]*)?>?',
    '<![^>]*>?',
    `<(\\/?)(${XML_NAME}(?::${XML_NAME})?)((?:\\s+[^\\s=/><]+(?:\\s*=\\s*(?:"[^"<]*"|'[^'<]*'|[^\\s>"'<][^\\s><]*))?)*)\\s*(\\/?)>`,
    '[^<]+',
    '<',
  ].join('|'),
  'gu',
);

/**
 * The root type and <loc> values of a sitemap or sitemap index, read from
 * live elements only (comments dropped), with CDATA allowed. Elements are
 * matched by namespace, not by prefix: an entry is a direct child of the
 * root in the root's namespace, and its loc is a direct child of the entry
 * in that same namespace, so an extension's own <loc> (image, video, or one
 * that sets its own default namespace) is never read as a page. Each
 * <lastmod> directly inside an entry is read the same way, into `lastmods`. A document that is
 * not a sitemap has no locs.
 */
export function parseSitemap(xml) {
  if (!sitemapRoot(xml)) return { isIndex: false, locs: [], lastmods: [] };
  const stack = []; // { ns: Map of prefix -> URI, uri, local }
  let root = null;
  let entry = null; // the open entry: { loc, lastmod }
  let field = null; // the entry's open <loc> or <lastmod>: { name, text }
  const locs = [];
  const lastmods = [];
  for (const m of xml.matchAll(XML_TOKEN)) {
    const [tok, cdata, close, qname, attrs, empty] = m;
    if (qname === undefined) {
      // Text directly inside an entry's <loc> or <lastmod>; CDATA is literal.
      if (field && stack.length === 3) {
        if (cdata !== undefined) field.text += cdata;
        else if (!tok.startsWith('<')) field.text += decodeEntities(tok);
      }
      continue;
    }
    if (close) {
      // Pop to the matching open element; a stray end tag changes nothing.
      const i = stack.findLastIndex((e) => e.qname === qname);
      if (i < 0) continue;
      while (stack.length > i) {
        const depth = stack.length;
        stack.pop();
        if (depth === 3 && field) {
          // An entry's first loc counts; every lastmod is checked.
          if (field.name === 'lastmod') entry.lastmods.push(field.text.trim());
          else if (!entry.loc) entry.loc = field.text.trim();
          field = null;
        } else if (depth === 2 && entry) {
          if (entry.loc) locs.push(entry.loc);
          // One at a time: spreading a huge list would pass too many arguments.
          for (const lastmod of entry.lastmods) lastmods.push(lastmod);
          entry = null;
        }
      }
      continue;
    }
    const parent = stack.at(-1);
    const ns = new Map(parent?.ns);
    // Read the attributes one by one, from the start, so only an attribute
    // named exactly xmlns or xmlns:prefix declares a namespace (not
    // data-xmlns, nor text inside another attribute's value).
    for (const a of (attrs ?? '').matchAll(
      /\s+([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/gy,
    )) {
      if (a[1] !== 'xmlns' && !a[1].startsWith('xmlns:')) continue;
      const value = decodeEntities(a[2] ?? a[3] ?? a[4] ?? '');
      ns.set(a[1] === 'xmlns' ? '' : a[1].slice(6), value);
    }
    const colon = qname.indexOf(':');
    const prefix = colon < 0 ? '' : qname.slice(0, colon);
    const local = qname.slice(colon + 1).toLowerCase();
    // An undeclared prefix stands for itself, so it still matches its own kind.
    const uri = ns.has(prefix) ? ns.get(prefix) : prefix ? `?${prefix}` : '';
    const el = { qname, ns, uri, local };
    const depth = stack.length + 1;
    if (depth === 1) root = el;
    else if (
      depth === 2 &&
      uri === root.uri &&
      local === (root.local === 'sitemapindex' ? 'sitemap' : 'url')
    )
      entry = { loc: '', lastmods: [] };
    else if (
      depth === 3 &&
      entry &&
      !field &&
      uri === root.uri &&
      ((local === 'loc' && !entry.loc) || local === 'lastmod')
    )
      field = { name: local, text: '' };
    if (empty) {
      if (depth === 2 && entry) entry = null;
      if (depth === 3 && field) {
        // <lastmod/> is an empty lastmod, as <lastmod></lastmod> is.
        if (field.name === 'lastmod') entry.lastmods.push('');
        field = null;
      }
      continue;
    }
    stack.push(el);
  }
  return { isIndex: root?.local === 'sitemapindex', locs, lastmods };
}

// The W3C Datetime forms the Sitemap protocol allows for <lastmod>: a year,
// a month, a day, or a day with a time and a time zone.
const W3C_DATE =
  /^(\d{4})(?:-(\d{2})(?:-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-](\d{2}):(\d{2})))?)?)?$/;

/**
 * The time a <lastmod> value stands for, or NaN when it is not a W3C Datetime
 * or names a day or time that does not exist (2026-02-30, 25:00). Date.parse
 * alone accepts both, and other forms such as "May 1 2026".
 */
export function parseW3cDate(value) {
  const m = W3C_DATE.exec(value);
  if (!m) return NaN;
  const [, y, mo = '01', d = '01', h = '00', mi = '00', s = '00', , oh, om] = m;
  const daysInMonth = new Date(Date.UTC(+y, +mo, 0)).getUTCDate();
  if (+mo < 1 || +mo > 12 || +d < 1 || +d > daysInMonth) return NaN;
  if (+h > 23 || +mi > 59 || +s > 59) return NaN;
  if (oh !== undefined && (+oh > 23 || +om > 59)) return NaN;
  return Date.parse(value);
}

export function checkSitemap(
  xml,
  where,
  report,
  { origin = SITE_ORIGIN } = {},
) {
  if (!isSitemapXml(xml)) {
    report.error(
      where,
      `sitemap is not a <urlset> or <sitemapindex> in the Sitemap namespace ${SITEMAP_NS}`,
    );
    return { isIndex: false, locs: [], lastmods: [] };
  }
  const sitemap = parseSitemap(xml);
  if (sitemap.locs.length === 0) report.error(where, 'sitemap lists no URLs');
  const seen = new Set();
  for (const loc of sitemap.locs) {
    if (!onOrigin(loc, origin))
      report.error(where, `sitemap URL ${loc} is not on ${origin}`);
    const key = normalizeUrl(loc);
    if (seen.has(key)) report.warn(where, `sitemap lists ${loc} twice`);
    seen.add(key);
  }
  for (const lastmod of sitemap.lastmods) {
    const d = parseW3cDate(lastmod);
    if (Number.isNaN(d))
      report.error(where, `lastmod "${lastmod}" is not a date`);
    else if (d > Date.now() + 36 * 3600 * 1000)
      report.warn(where, `lastmod ${lastmod} is in the future`);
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
  let robots = null;
  if (robotsTxt === null) report.error('robots.txt', 'missing');
  else robots = checkRobots(robotsTxt, 'robots.txt', report, { origin });

  const sitemapXml = read('sitemap.xml');
  if (sitemapXml === null) report.error('sitemap.xml', 'missing');
  else {
    const { locs } = checkSitemap(sitemapXml, 'sitemap.xml', report, {
      origin,
    });
    const inSitemap = new Set(locs.map(normalizeUrl));
    // checkSitemap already reported each URL that is invalid or on another
    // site; only the site's own URLs are compared with the build.
    const siteOrigin = new URL(origin).origin;
    for (const loc of locs) {
      if (URL.parse(loc)?.origin !== siteOrigin) continue;
      const route = routeForUrl(loc);
      const page = pages.get(route);
      if (robots && !robotsAllowsUrl(robots, 'Googlebot', loc))
        report.error(
          'sitemap.xml',
          `${loc} is listed in the sitemap but robots.txt blocks Googlebot from it`,
        );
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
      if (!onOrigin(link, origin)) continue;
      const p = new URL(link).pathname;
      const route = routeForUrl(link);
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

const MAX_REDIRECTS = 5;

/**
 * Fetch a URL, following up to five redirects by hand. With `origin`, a
 * redirect that leaves that origin is not followed: the 3xx answer comes back
 * as it is, so the checker never sends a request to another site.
 */
async function get(url, { signal, origin } = {}) {
  // One time limit covers every redirect hop and the body.
  const requestStop = requestSignal(signal);
  let current = url;
  for (let hop = 0; ; hop++) {
    const res = await fetch(current, {
      redirect: 'manual',
      headers: { 'user-agent': UA },
      signal: requestStop,
    });
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      const next = new URL(location, current).href;
      const leaves = origin && !onOrigin(next, origin);
      if (!leaves && hop < MAX_REDIRECTS) {
        await res.body?.cancel();
        current = next;
        continue;
      }
      await res.body?.cancel();
      return {
        status: res.status,
        redirected: true,
        finalUrl: next,
        headers: res.headers,
        text: '',
      };
    }
    return {
      status: res.status,
      redirected: hop > 0,
      finalUrl: current,
      headers: res.headers,
      text: await res.text(),
    };
  }
}

/** Check a deployed site through its robots.txt and sitemap. Returns the report. */
export async function checkLive(
  origin,
  { fetchUrl = get, deadlineMs = LIVE_DEADLINE_MS } = {},
) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), deadlineMs);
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
  const siteOrigin = new URL(origin).origin;
  // Only URLs on the site being checked are fetched; a sitemap that points
  // elsewhere is reported, not followed.
  const fetchAny = async (url) => {
    if (!onOrigin(url, siteOrigin))
      throw new Error(`not fetched because it is not on ${siteOrigin}`);
    return fetchUrl(url, { signal: stopSignal, origin: siteOrigin });
  };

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

  // Any 2xx answer is the robots file. A missing robots.txt (4xx) means
  // "crawl everything", so it is only a warning. A server error, 429 or failed request makes Google stop crawling
  // the site, so that is an error.
  let robotsError = null;
  const robots = await fetchAny(`${origin}/robots.txt`).catch((e) => {
    robotsError = e;
    return null;
  });
  const sitemapUrls = [];
  let robotsRules = null;
  if (robots && robots.status >= 200 && robots.status < 300) {
    robotsRules = checkRobots(robots.text, `${origin}/robots.txt`, report, {
      origin,
    });
    sitemapUrls.push(...robotsRules.sitemaps);
  } else if (!timedOut()) {
    const status = robots?.status;
    if (!robots || status === 429 || status >= 500)
      report.error(
        `${origin}/robots.txt`,
        robots
          ? `robots.txt returned HTTP ${status}; Google stops crawling a site while its robots.txt fails`
          : `robots.txt could not be fetched (${robotsError?.message ?? 'error'}); Google stops crawling a site while its robots.txt fails`,
      );
    else
      report.warn(
        `${origin}/robots.txt`,
        `no robots.txt (HTTP ${status}); crawlers have to guess where the sitemap is`,
      );
  }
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
    // checkSitemap already reports a URL on another site; it is not fetched.
    const own = locs.filter((loc) => onOrigin(loc, siteOrigin));
    if (isIndex) queue.push(...own);
    else for (const loc of own) pageUrls.add(loc);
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
    if (robotsRules && !robotsAllowsUrl(robotsRules, 'Googlebot', url))
      report.error(
        url,
        'is listed in the sitemap but robots.txt blocks Googlebot from it',
      );
    const xRobots = r.headers.get?.('x-robots-tag') ?? '';
    if (headerNoindex(xRobots))
      report.error(
        url,
        `X-Robots-Tag: ${xRobots} hides a sitemap page from search`,
      );
    else if (headerMayNoindex(xRobots))
      report.warn(
        url,
        `X-Robots-Tag: ${xRobots} may hide a sitemap page from Google; if the noindex came on a header line of its own, it applies to every crawler`,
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

/**
 * Text from a response made safe for one workflow log line: GitHub Actions
 * reads a line that starts with "::" as a command, so a line break in a
 * fetched value must never start a new line. In an annotation the breaks are
 * escaped as GitHub documents; elsewhere they become spaces.
 */
export function logLine(text, { annotation = false } = {}) {
  const s = String(text);
  return annotation
    ? s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
    : s.replace(/\p{Cc}+/gu, ' ');
}

export function printReport(
  report,
  { label, github = !!process.env.GITHUB_ACTIONS } = {},
) {
  for (const { level, where, message } of report.items) {
    if (github) {
      // One annotation per finding; `where` is a build-relative file or a URL.
      console.log(
        `::${level} title=SEO check::${logLine(`${where}: ${message}`, { annotation: true })}`,
      );
    } else {
      console.log(
        `${level === 'error' ? 'ERROR' : 'warn '}  ${logLine(`${where}: ${message}`)}`,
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
    // An option needs a value of its own: "--url --strict" lacks one.
    if (
      ['--dir', '--url', '--deadline'].includes(argv[i]) &&
      (!argv[i + 1] || argv[i + 1].startsWith('--'))
    ) {
      console.error(`${argv[i]} needs a value`);
      return 2;
    } else if (argv[i] === '--dir') dirs.push(argv[++i]);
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
