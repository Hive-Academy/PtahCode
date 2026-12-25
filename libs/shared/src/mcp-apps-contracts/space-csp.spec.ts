import {
  SPACE_CSP_MAX_BYTES,
  SPACE_CSP_MAX_ORIGINS,
  type SpaceCspOptions,
  buildSpaceCsp,
  classifySpaceServer,
} from './space-csp';

const SUFFIXES = new Set([
  'com',
  'net',
  'org',
  'io',
  'dev',
  'uk',
  'co.uk',
  'github.io',
  'workers.dev',
]);
const publicServer: SpaceCspOptions = {
  serverClass: 'public',
  isPublicSuffix: (host) => SUFFIXES.has(host),
};
const devServer: SpaceCspOptions = {
  ...publicServer,
  serverClass: 'development',
};

const directive = (header: string, name: string): string | undefined =>
  header
    .split('; ')
    .find((part) => part === name || part.startsWith(`${name} `));

describe('classifySpaceServer', () => {
  it.each([
    ['http://127.0.0.1:3000/mcp', 'development'],
    ['http://localhost:3000/mcp', 'development'],
    ['http://[::1]:3000/mcp', 'development'],
    ['https://localhost/mcp', 'development'],
    ['http://localhost.:3000/mcp', 'development'],
    ['https://app.example.com/mcp', 'public'],
    ['https://127.0.0.2/mcp', 'public'],
    ['https://10.0.0.5/mcp', 'public'],
  ] as const)('classifies %p as %p', (url, expected) => {
    expect(classifySpaceServer(url)).toBe(expected);
  });

  it.each(['not a url', 'ftp://example.com/', 'ptah-space://x/'])(
    'returns null for %p',
    (url) => {
      expect(classifySpaceServer(url)).toBeNull();
    },
  );
});

describe('buildSpaceCsp baseline', () => {
  it('writes the strict baseline when the metadata declares nothing', () => {
    const result = buildSpaceCsp(undefined, publicServer);
    expect(result.header).toBe(
      [
        "default-src 'none'",
        "script-src 'self' 'unsafe-inline'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
        "font-src 'self' data:",
        "media-src 'self' data:",
        "connect-src 'none'",
        "frame-src 'none'",
        "object-src 'none'",
        "worker-src 'none'",
        "base-uri 'self'",
        "form-action 'none'",
      ].join('; '),
    );
    expect(result.rejected).toEqual([]);
    expect(result.connectDomains).toEqual([]);
    expect(result.resourceDomains).toEqual([]);
  });

  it('blocks workers explicitly, because workers fall back to script-src', () => {
    const { header } = buildSpaceCsp(
      { resourceDomains: ['https://cdn.example.com'] },
      publicServer,
    );
    expect(directive(header, 'worker-src')).toBe("worker-src 'none'");
  });

  it('never writes unsafe-eval or a wildcard source', () => {
    const { header } = buildSpaceCsp(
      {
        connectDomains: ['https://api.example.com'],
        resourceDomains: ['https://cdn.example.com'],
      },
      publicServer,
    );
    expect(header).not.toMatch(/unsafe-eval|wasm-unsafe-eval|\s\*(\s|;|$)/);
  });

  it('adds resourceDomains to the five resource directives and connectDomains to connect-src', () => {
    const { header, resourceDomains, connectDomains } = buildSpaceCsp(
      {
        connectDomains: ['https://api.example.com', 'wss://live.example.com'],
        resourceDomains: [
          'https://cdn.example.com',
          'https://*.fonts.example.org',
        ],
      },
      publicServer,
    );
    expect(resourceDomains).toEqual([
      'https://cdn.example.com',
      'https://*.fonts.example.org',
    ]);
    expect(connectDomains).toEqual([
      'https://api.example.com',
      'wss://live.example.com',
    ]);
    for (const name of [
      'script-src',
      'style-src',
      'img-src',
      'font-src',
      'media-src',
    ]) {
      expect(directive(header, name)).toContain(
        'https://cdn.example.com https://*.fonts.example.org',
      );
    }
    expect(directive(header, 'connect-src')).toBe(
      'connect-src https://api.example.com wss://live.example.com',
    );
  });
});

describe('buildSpaceCsp normalization', () => {
  it.each([
    ['https://API.Example.COM', 'https://api.example.com'],
    ['https://api.example.com.', 'https://api.example.com'],
    ['https://api.example.com/', 'https://api.example.com'],
    ['https://api.example.com:443', 'https://api.example.com'],
    ['https://api.example.com:8443', 'https://api.example.com:8443'],
    ['https://bücher.example', 'https://xn--bcher-kva.example'],
  ])('writes %p as %p', (input, expected) => {
    expect(
      buildSpaceCsp({ connectDomains: [input] }, publicServer).connectDomains,
    ).toEqual([expected]);
  });

  it('removes duplicates after normalization', () => {
    const result = buildSpaceCsp(
      { connectDomains: ['https://a.example.com', 'https://A.example.com/'] },
      publicServer,
    );
    expect(result.connectDomains).toEqual(['https://a.example.com']);
    expect(result.rejected).toEqual([]);
  });
});

describe('buildSpaceCsp rejections', () => {
  const rejectReason = (
    value: unknown,
    options = publicServer,
    list = 'connectDomains',
  ) => {
    const result = buildSpaceCsp({ [list]: [value] }, options);
    expect(result.connectDomains).toEqual([]);
    expect(result.resourceDomains).toEqual([]);
    expect(result.rejected).toHaveLength(1);
    return result.rejected[0].reason;
  };

  it.each([
    "'unsafe-eval'",
    "'wasm-unsafe-eval'",
    "'unsafe-hashes'",
    "'strict-dynamic'",
    "'nonce-abc'",
    "'sha256-abc'",
    "'self'",
    "'none'",
  ])('refuses the CSP keyword %p', (value) => {
    expect(rejectReason(value)).toBe('keyword');
  });

  it.each([
    'https://a.example.com; script-src *',
    'https://a.example.com,https://b.example.com',
    'https://a.example.com https://b.example.com',
    'https://a.example.com\n',
    'https://a"b.example.com',
  ])('refuses the injection %p', (value) => {
    expect(rejectReason(value)).toBe('forbidden-character');
  });

  it.each([
    'data:',
    'blob:',
    'filesystem:',
    'https:',
    'wss:',
    'ptah-space:',
    'ptah-artifact:',
  ])('refuses the bare scheme %p', (value) => {
    expect(rejectReason(value)).toBe('scheme-only');
  });

  it.each([
    'data://x.example.com',
    'blob://x.example.com',
    'ptah-space://x.example.com',
    'javascript://x.example.com',
    'ftp://x.example.com',
    'http://api.example.com',
    'ws://api.example.com',
  ])('refuses the scheme of %p for a public server', (value) => {
    expect(rejectReason(value)).toBe('scheme-not-allowed');
  });

  it.each(['wss://live.example.com', 'ws://127.0.0.1:4000'])(
    'refuses the socket origin %p in resourceDomains',
    (value) => {
      expect(rejectReason(value, devServer, 'resourceDomains')).toBe(
        'scheme-not-allowed',
      );
    },
  );

  it.each([
    '*',
    'https://*',
    'https://a.*.example.com',
    'https://*example.com',
    'https://*.*.example.com',
  ])('refuses the wildcard form %p', (value) => {
    expect(rejectReason(value)).toBe('wildcard-position');
  });

  it.each([
    'https://*.com',
    'https://*.co.uk',
    'https://*.github.io',
    'https://*.workers.dev',
  ])('refuses the public-suffix wildcard %p', (value) => {
    expect(rejectReason(value)).toBe('public-suffix-wildcard');
  });

  it('accepts a wildcard below a registrable domain', () => {
    expect(
      buildSpaceCsp(
        { resourceDomains: ['https://*.example.co.uk'] },
        publicServer,
      ).resourceDomains,
    ).toEqual(['https://*.example.co.uk']);
  });

  it.each([
    'https://127.0.0.1',
    'https://127.1',
    'https://2130706433',
    'https://0x7f000001',
    'https://0.0.0.0',
    'https://10.1.2.3',
    'https://172.16.0.1',
    'https://192.168.1.1',
    'https://169.254.169.254',
    'https://100.64.0.1',
    'https://8.8.8.8',
    'https://[::1]',
    'https://[::]',
    'https://[fc00::1]',
    'https://[fe80::1]',
    'https://[::ffff:127.0.0.1]',
    'https://[::ffff:169.254.169.254]',
  ])('refuses the IP literal %p for a public server', (value) => {
    expect(rejectReason(value)).toBe('ip-literal');
  });

  it.each([
    'https://localhost',
    'https://localhost.',
    'https://app.localhost',
    'https://localhost.localdomain',
    'https://nas.lan',
    'https://router.home',
    'https://printer.local',
    'https://metadata.google.internal',
    'https://svc.internal',
    'https://*.internal',
    'https://*.local',
    'https://intranet',
    'https://router.home.arpa',
  ])('refuses the local name %p for a public server', (value) => {
    expect(rejectReason(value)).toBe('local-name');
  });

  it.each([
    'https://a.example.com/path',
    'https://a.example.com?x=1',
    'https://a.example.com#x',
    'https://user:pw@a.example.com',
    'https://a.example.com:99999',
    'example.com',
    'https://',
    'https:///',
  ])('refuses the malformed origin %p', (value) => {
    expect(rejectReason(value)).toBe('invalid-origin');
  });

  it.each([
    'https://%2a.com',
    'https://%2a.co.uk',
    'https://%2a.%2a.example.com',
    'https://a%2ab.example.com',
    'https://a%3bb.example.com',
    'https://a%2cb.example.com',
    'https://a%27b.example.com',
    'https://a%22b.example.com',
    'https://%6c%6fcalhost',
  ])('refuses the percent-encoded host %p', (value) => {
    expect(rejectReason(value)).toBe('forbidden-character');
  });

  it.each([
    'https://a_b.example.com',
    'https://a!b.example.com',
    'https://a$b.example.com',
  ])('refuses the host %p that is not letters, digits and hyphens', (value) => {
    expect(rejectReason(value)).toBe('invalid-origin');
  });

  it('refuses a value that is not a string', () => {
    expect(rejectReason(42)).toBe('not-a-string');
  });

  it('refuses a host longer than 253 characters', () => {
    const host = `${'a'.repeat(60)}.`.repeat(5) + 'example.com';
    expect(rejectReason(`https://${host}`)).toBe('too-long');
  });

  it('records a list that is not an array without widening the CSP', () => {
    const result = buildSpaceCsp(
      { connectDomains: 'https://a.example.com' },
      publicServer,
    );
    expect(result.connectDomains).toEqual([]);
    expect(result.rejected).toEqual([
      {
        list: 'connectDomains',
        value: 'https://a.example.com',
        reason: 'not-an-array',
      },
    ]);
    expect(directive(result.header, 'connect-src')).toBe("connect-src 'none'");
  });

  it('keeps the logged value short and free of control characters', () => {
    const result = buildSpaceCsp(
      { connectDomains: [`'unsafe-eval'\n${'x'.repeat(500)}`] },
      publicServer,
    );
    expect(result.rejected[0].value.length).toBeLessThanOrEqual(200);
    // eslint-disable-next-line no-control-regex
    expect(result.rejected[0].value).not.toMatch(/[\u0000-\u001f\u007f]/);
  });
});

describe('buildSpaceCsp development server', () => {
  it.each([
    ['connectDomains', 'http://127.0.0.1:4000'],
    ['connectDomains', 'ws://localhost:4000'],
    ['resourceDomains', 'http://127.0.0.1:4001'],
    ['resourceDomains', 'https://cdn.example.com'],
  ])('accepts %p %p', (list, value) => {
    const result = buildSpaceCsp({ [list]: [value] }, devServer);
    expect(result.rejected).toEqual([]);
  });

  it.each([
    ['http://127.0.0.2:4000', 'ip-literal'],
    ['http://10.0.0.5', 'ip-literal'],
    ['http://app.localhost', 'local-name'],
    ['http://[::1]:4000', 'ip-literal'],
    ['http://api.example.com', 'scheme-not-allowed'],
  ])('still refuses %p (%p)', (value, reason) => {
    const result = buildSpaceCsp({ connectDomains: [value] }, devServer);
    expect(result.rejected.map((entry) => entry.reason)).toEqual([reason]);
  });
});

describe('buildSpaceCsp limits', () => {
  it(`keeps at most ${SPACE_CSP_MAX_ORIGINS} origins in each list`, () => {
    const values = Array.from(
      { length: 40 },
      (_, i) => `https://h${i}.example.com`,
    );
    const result = buildSpaceCsp({ connectDomains: values }, publicServer);
    expect(result.connectDomains).toHaveLength(SPACE_CSP_MAX_ORIGINS);
    expect(
      result.rejected.every((entry) => entry.reason === 'list-limit'),
    ).toBe(true);
    expect(result.rejected).toHaveLength(8);
  });

  it('examines a bounded number of raw entries', () => {
    const values = Array.from({ length: 10_000 }, () => "'unsafe-eval'");
    const result = buildSpaceCsp({ connectDomains: values }, publicServer);
    expect(result.rejected.length).toBeLessThanOrEqual(
      SPACE_CSP_MAX_ORIGINS * 2 + 1,
    );
    expect(result.rejected[result.rejected.length - 1].reason).toBe(
      'list-limit',
    );
  });

  it(`keeps the header within ${SPACE_CSP_MAX_BYTES} bytes`, () => {
    const label = 'a'.repeat(63);
    const values = Array.from(
      { length: 32 },
      (_, i) => `https://${label}.${label}.h${i}.example.com`,
    );
    const result = buildSpaceCsp(
      { resourceDomains: values, connectDomains: values },
      publicServer,
    );
    expect(
      new TextEncoder().encode(result.header).byteLength,
    ).toBeLessThanOrEqual(SPACE_CSP_MAX_BYTES);
    expect(result.rejected.some((entry) => entry.reason === 'csp-size')).toBe(
      true,
    );
  });
});

describe('buildSpaceCsp ignored lists', () => {
  it('ignores frameDomains and baseUriDomains in milestone 1 and reports them', () => {
    const result = buildSpaceCsp(
      {
        frameDomains: ['https://embed.example.com'],
        baseUriDomains: ['https://cdn.example.com'],
      },
      publicServer,
    );
    expect(result.ignored).toEqual(['frameDomains', 'baseUriDomains']);
    expect(directive(result.header, 'frame-src')).toBe("frame-src 'none'");
    expect(directive(result.header, 'base-uri')).toBe("base-uri 'self'");
  });
});
