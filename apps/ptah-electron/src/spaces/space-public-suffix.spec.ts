import { buildSpaceCsp } from '@ptah-extension/shared/mcp-apps-contracts';
import { isPublicSuffixHost } from './space-public-suffix';

describe('isPublicSuffixHost (public suffix list through tldts)', () => {
  it.each([
    'com',
    'co.uk',
    'github.io',
    'workers.dev',
    'pages.dev',
    'uk',
    'unknowntld',
  ])('marks %p as a public suffix', (host) => {
    expect(isPublicSuffixHost(host)).toBe(true);
  });

  // A `*.X` rule on the list makes every direct child of X a public suffix,
  // so a wildcard on X would cover unrelated tenants.
  it.each(['compute.amazonaws.com', 'elb.amazonaws.com', 'kawasaki.jp'])(
    'marks %p, the parent of a wildcard rule, as a public suffix',
    (host) => {
      expect(isPublicSuffixHost(host)).toBe(true);
    },
  );

  it.each([
    'example.com',
    'example.co.uk',
    'user.github.io',
    'app.workers.dev',
  ])('marks %p as registrable', (host) => {
    expect(isPublicSuffixHost(host)).toBe(false);
  });

  it('lets the CSP builder refuse public-suffix wildcards with the real list', () => {
    const result = buildSpaceCsp(
      { resourceDomains: ['https://*.github.io', 'https://*.cdn.example.com'] },
      { serverClass: 'public', isPublicSuffix: isPublicSuffixHost },
    );
    expect(result.resourceDomains).toEqual(['https://*.cdn.example.com']);
    expect(result.rejected.map((entry) => entry.reason)).toEqual([
      'public-suffix-wildcard',
    ]);
  });
});
