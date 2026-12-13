import type { AllowedAuthority } from './origin-policy';

function escapeAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/** Only transform the trusted, generated copy-renderer output. */
export function rendererHtml(html: string, matched: AllowedAuthority): string {
  const policies = html
    .match(/<meta\b[^>]*>/gi)
    ?.filter((tag) =>
      /\bhttp-equiv\s*=\s*["']?Content-Security-Policy(?:["']|\s|>)/i.test(tag),
    );
  const meta = policies?.[0];
  const connect = /connect-src 'self'(?=;|")/g;
  if (
    !meta ||
    policies.length !== 1 ||
    meta.match(connect)?.length !== 1 ||
    /<script\b/i.test(html.slice(0, html.indexOf(meta)))
  )
    throw Error('renderer build not compatible');
  const { host, port } = matched.authority;
  const secure = matched.scheme === 'https';
  const origin =
    (secure ? 'wss://' : 'ws://') +
    host +
    (port === (secure ? 443 : 80) ? '' : ':' + port);
  const modules: string[] = [];
  const body = html.replace(
    /<script\b([^>]*)>\s*<\/script\s*>/gi,
    (tag: string, attrs: string) => {
      if (!/\stype\s*=\s*["']module["']/i.test(attrs)) return tag;
      const src = /\ssrc\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
      if (!src) throw Error('renderer build not compatible');
      modules.push(src.replaceAll('&amp;', '&'));
      return '';
    },
  );
  const injected =
    meta.replace(connect, "connect-src 'self' " + origin) +
    '<link rel="stylesheet" href="./__ptah/overlay.css">' +
    '<script src="./__ptah/bridge.js" data-ptah-modules="' +
    escapeAttribute(JSON.stringify(modules)) +
    '"></script>';
  return body.replace(meta, () => injected);
}
