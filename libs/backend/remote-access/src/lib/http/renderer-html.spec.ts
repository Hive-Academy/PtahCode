import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { rendererHtml } from './renderer-html';

const root = resolve(__dirname, '../../../../../..');
const { secureRendererHtml } = createRequire(__filename)(
  resolve(root, 'apps/ptah-electron/scripts/copy-renderer.js'),
) as { secureRendererHtml: (html: string) => { html: string } };
const input = readFileSync(
  resolve(root, 'apps/ptah-extension-webview/src/index.html'),
  'utf8',
);
const { html } = secureRendererHtml(
  input.replace(
    '</body>',
    '<link rel="modulepreload" href="lazy.js"><script src="poly.js" type="module"></script><script type="module" src="main.js"></script></body>',
  ),
);
const local = {
  class: 'loopback',
  scheme: 'http',
  authority: { host: 'localhost', port: 1234 },
} as const;
it('injects the bridge first, retaining preloads and the lifted theme', () => {
  const result = rendererHtml(html, local);
  expect(result).toContain("connect-src 'self' ws://localhost:1234");
  expect(result).toContain(
    'data-ptah-modules="[&quot;poly.js&quot;,&quot;main.js&quot;]"',
  );
  expect(result).toContain('rel="modulepreload"');
  expect(result).not.toContain('type="module"');
  expect(result.indexOf('bridge.js')).toBeLessThan(result.indexOf('inline-'));
  expect(result).toContain('./__ptah/overlay.css');
  expect(html).not.toContain('bridge.js');
  expect(
    rendererHtml(html, {
      class: 'tailnet-manual',
      scheme: 'https',
      authority: { host: 'example.net', port: 443 },
    }),
  ).toContain("connect-src 'self' wss://example.net;");
});
it.each(['', html + html, html.replace("connect-src 'self'", '')])(
  'fails closed on incompatible builds',
  (value) => expect(() => rendererHtml(value, local)).toThrow('not compatible'),
);
