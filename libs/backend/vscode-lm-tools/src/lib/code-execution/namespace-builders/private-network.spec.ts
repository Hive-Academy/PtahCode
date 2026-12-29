import {
  blockProfileDebugPort,
  classifyHost,
  createCachedLookup,
  hostBlockedReason,
  resolveHostClass,
  urlBlockedReason,
  type HostClass,
  type HostLookup,
} from './private-network';

function lookupOf(
  ...addresses: string[]
): jest.Mock<ReturnType<HostLookup>, Parameters<HostLookup>> {
  return jest.fn<ReturnType<HostLookup>, Parameters<HostLookup>>(async () =>
    addresses.map((address) => ({ address })),
  );
}

function failingLookup(code: string): HostLookup {
  return async () => {
    throw Object.assign(new Error(code), { code });
  };
}

describe('classifyHost', () => {
  it.each<[string, HostClass]>([
    ['localhost', 'loopback'],
    ['LOCALHOST.', 'loopback'],
    ['app.localhost', 'loopback'],
    ['127.0.0.1', 'loopback'],
    ['127.255.255.254', 'loopback'],
    ['::1', 'loopback'],
    ['[::1]', 'loopback'],
    ['0:0:0:0:0:0:0:1', 'loopback'],
    ['0.0.0.0', 'private'],
    ['0.1.2.3', 'private'],
    ['10.0.0.0', 'private'],
    ['10.255.255.255', 'private'],
    ['100.64.0.0', 'private'],
    ['100.127.255.255', 'private'],
    ['169.254.0.1', 'private'],
    ['172.16.0.0', 'private'],
    ['172.31.255.255', 'private'],
    ['192.168.0.1', 'private'],
    ['224.0.0.1', 'private'],
    ['239.255.255.255', 'private'],
    ['255.255.255.255', 'private'],
    ['::', 'private'],
    ['fc00::1', 'private'],
    ['fdff:ffff::1', 'private'],
    ['fe80::1', 'private'],
    ['fe80::1%eth0', 'private'],
    ['febf::1', 'private'],
    ['ff02::1', 'private'],
    ['169.254.169.254', 'metadata'],
    ['169.254.170.2', 'metadata'],
    ['169.254.170.23', 'metadata'],
    ['100.100.100.200', 'metadata'],
    ['fd00:ec2::254', 'metadata'],
    ['[fd00:ec2::254]', 'metadata'],
    ['metadata.google.internal', 'metadata'],
    ['Metadata.Google.Internal.', 'metadata'],
    ['9.255.255.255', 'public'],
    ['11.0.0.0', 'public'],
    ['100.63.255.255', 'public'],
    ['100.128.0.0', 'public'],
    ['126.255.255.255', 'public'],
    ['128.0.0.0', 'public'],
    ['169.253.255.255', 'public'],
    ['169.255.0.0', 'public'],
    ['172.15.255.255', 'public'],
    ['172.32.0.0', 'public'],
    ['192.167.255.255', 'public'],
    ['192.169.0.0', 'public'],
    ['223.255.255.255', 'public'],
    ['2606:4700:4700::1111', 'public'],
    ['example.com', 'public'],
    ['notlocalhost', 'public'],
    ['localhost.example.com', 'public'],
    ['', 'invalid'],
    ['[]', 'invalid'],
    ['1:2:3', 'invalid'],
  ])('classifies %p as %s', (host, expected) => {
    expect(classifyHost(host)).toBe(expected);
  });

  it.each<[string, HostClass]>([
    ['::ffff:10.0.0.1', 'private'],
    ['::ffff:a00:1', 'private'],
    ['::ffff:127.0.0.1', 'loopback'],
    ['::ffff:169.254.169.254', 'metadata'],
    ['::ffff:93.184.216.34', 'public'],
    ['64:ff9b::a00:1', 'private'],
    ['64:ff9b::5db8:d822', 'public'],
  ])('classifies the IPv4 address inside %p as %s', (host, expected) => {
    expect(classifyHost(host)).toBe(expected);
  });

  it.each<[string, HostClass]>([
    ['http://2130706433/', 'loopback'],
    ['http://0x7f.1/', 'loopback'],
    ['http://0177.0.0.1/', 'loopback'],
    ['http://0xa9fea9fe/', 'metadata'],
    ['http://[::ffff:10.0.0.1]/', 'private'],
    ['http://[::FFFF:7f00:1]/', 'loopback'],
  ])('classifies the host of %p as %s', (url, expected) => {
    expect(classifyHost(new URL(url).hostname)).toBe(expected);
  });
});

describe('resolveHostClass', () => {
  it.each<[string[], HostClass]>([
    [['93.184.216.34'], 'public'],
    [['93.184.216.34', '2606:4700:4700::1111'], 'public'],
    [['10.0.0.5'], 'private'],
    [['93.184.216.34', '10.0.0.5'], 'private'],
    [['10.0.0.5', '93.184.216.34'], 'private'],
    [['10.0.0.5', '127.0.0.1'], 'loopback'],
    [['127.0.0.1', '169.254.169.254', '93.184.216.34'], 'metadata'],
    [['::ffff:10.0.0.5'], 'private'],
    [[], 'invalid'],
    [['not-an-address'], 'invalid'],
  ])('judges a name resolving to %j as %s', async (addresses, expected) => {
    const lookup = lookupOf(...addresses);
    await expect(resolveHostClass('site.test', lookup)).resolves.toBe(expected);
    expect(lookup).toHaveBeenCalledWith('site.test', { all: true });
  });

  it.each(['93.184.216.34', '[2606:4700:4700::1111]', '10.0.0.1', 'localhost'])(
    'does not look up %p',
    async (host) => {
      const lookup = lookupOf('93.184.216.34');
      await resolveHostClass(host, lookup);
      expect(lookup).not.toHaveBeenCalled();
    },
  );

  it('treats a name that does not exist as public and other failures as invalid', async () => {
    await expect(
      resolveHostClass('site.test', failingLookup('ENOTFOUND')),
    ).resolves.toBe('public');
    await expect(
      resolveHostClass('site.test', failingLookup('EAI_AGAIN')),
    ).resolves.toBe('invalid');
  });

  it('gives up on a lookup that never answers', async () => {
    jest.useFakeTimers();
    try {
      const result = resolveHostClass(
        'site.test',
        () => new Promise(() => undefined),
      );
      await jest.advanceTimersByTimeAsync(5_000);
      await expect(result).resolves.toBe('invalid');
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('hostBlockedReason', () => {
  it('names the setting for loopback and private hosts, and honours it', async () => {
    for (const host of ['localhost', '192.168.1.10', '[::1]']) {
      await expect(hostBlockedReason(host, false)).resolves.toContain(
        'ptah.browser.allowLocalhost',
      );
      await expect(hostBlockedReason(host, true)).resolves.toBeUndefined();
    }
  });

  it('blocks metadata whatever the setting is, also behind a DNS name', async () => {
    for (const host of [
      '169.254.169.254',
      '169.254.170.2',
      '100.100.100.200',
      'metadata.google.internal',
    ]) {
      for (const allowLocalhost of [false, true]) {
        const reason = await hostBlockedReason(host, allowLocalhost);
        expect(reason).toMatch(/metadata/);
        expect(reason).not.toContain('allowLocalhost');
      }
    }
    await expect(
      hostBlockedReason('site.test', true, lookupOf('169.254.169.254')),
    ).resolves.toMatch(/metadata/);
  });

  it('blocks a host whose address could not be checked', async () => {
    await expect(
      hostBlockedReason('site.test', true, failingLookup('EAI_AGAIN')),
    ).resolves.toMatch(/could not be checked/);
  });
});

describe('blockProfileDebugPort', () => {
  it('closes the port on every host, also with allowLocalhost, until it is released', async () => {
    const urls = [
      'http://127.0.0.1:45871/json/version',
      'http://[::1]:45871/',
      'http://localhost:45871/',
      'http://rebind.test:45871/json/new',
    ].map((url) => new URL(url));
    const lookup = lookupOf('93.184.216.34');
    const release = blockProfileDebugPort(45871);
    for (const url of urls) {
      await expect(urlBlockedReason(url, true, lookup)).resolves.toMatch(
        /controls a real browser profile/,
      );
    }
    await expect(
      urlBlockedReason(new URL('http://localhost:3000/'), true),
    ).resolves.toBeUndefined();
    release();
    await expect(urlBlockedReason(urls[0], true)).resolves.toBeUndefined();
  });
});

describe('createCachedLookup', () => {
  const ALL = { all: true } as const;
  let time: number;
  const now = (): number => time;

  beforeEach(() => {
    time = 1_000;
  });

  it('shares a lookup in progress and keeps the answer until it expires', async () => {
    const lookup = lookupOf('10.0.0.7');
    const cached = createCachedLookup({ lookup, now, ttlMs: 30_000 });
    const answers = await Promise.all(
      Array.from({ length: 50 }, () => cached('cdn.example', ALL)),
    );
    expect(answers.every((a) => a[0].address === '10.0.0.7')).toBe(true);
    expect(lookup).toHaveBeenCalledTimes(1);
    time += 29_999;
    await cached('cdn.example', ALL);
    expect(lookup).toHaveBeenCalledTimes(1);
    time += 1;
    await cached('cdn.example', ALL);
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it('keeps a failure only for a short time', async () => {
    const lookup = jest
      .fn<ReturnType<HostLookup>, Parameters<HostLookup>>()
      .mockRejectedValueOnce(
        Object.assign(new Error('x'), { code: 'EAI_AGAIN' }),
      )
      .mockResolvedValue([{ address: '93.184.216.34' }]);
    const cached = createCachedLookup({ lookup, now, failureTtlMs: 2_000 });
    await expect(cached('flaky.example', ALL)).rejects.toThrow('x');
    await expect(cached('flaky.example', ALL)).rejects.toThrow('x');
    expect(lookup).toHaveBeenCalledTimes(1);
    time += 2_000;
    await expect(cached('flaky.example', ALL)).resolves.toEqual([
      { address: '93.184.216.34' },
    ]);
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it('starts a new lookup when a pending one runs past the lookup timeout', async () => {
    const lookup = jest
      .fn<ReturnType<HostLookup>, Parameters<HostLookup>>()
      .mockReturnValueOnce(new Promise(() => undefined))
      .mockResolvedValue([{ address: '93.184.216.34' }]);
    const cached = createCachedLookup({ lookup, now });
    cached('slow.example', ALL).catch(() => undefined);
    await Promise.resolve();
    time += 5_000;
    await expect(cached('slow.example', ALL)).resolves.toHaveLength(1);
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it('keeps at most maxEntries names and drops the oldest first', async () => {
    const lookup = lookupOf('93.184.216.34');
    const cached = createCachedLookup({ lookup, now, maxEntries: 2 });
    await cached('a.example', ALL);
    await cached('b.example', ALL);
    await cached('c.example', ALL);
    expect(lookup).toHaveBeenCalledTimes(3);
    await cached('c.example', ALL);
    await cached('b.example', ALL);
    expect(lookup).toHaveBeenCalledTimes(3);
    await cached('a.example', ALL);
    expect(lookup).toHaveBeenCalledTimes(4);
  });

  it.each([2, 4])(
    'resolves 60 healthy names while %i names hang',
    async (hanging) => {
      jest.useFakeTimers();
      try {
        const lookup = jest.fn<ReturnType<HostLookup>, Parameters<HostLookup>>(
          (host) =>
            host.startsWith('dead')
              ? new Promise(() => undefined)
              : new Promise((resolve) =>
                  setTimeout(() => resolve([{ address: '93.184.216.34' }]), 75),
                ),
        );
        const cached = createCachedLookup({ lookup });
        for (let index = 0; index < hanging; index++) {
          cached(`dead${index}.example`, ALL).catch(() => undefined);
        }
        const healthy = Array.from({ length: 60 }, (_, index) =>
          cached(`h${index}.example`, ALL),
        );
        const settled = Promise.allSettled(healthy);
        await jest.advanceTimersByTimeAsync(1_000);
        const results = await settled;
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(
          60,
        );
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it('resolves 100 names requested at the same time', async () => {
    jest.useFakeTimers();
    try {
      const lookup = jest.fn<ReturnType<HostLookup>, Parameters<HostLookup>>(
        () =>
          new Promise((resolve) =>
            setTimeout(() => resolve([{ address: '93.184.216.34' }]), 75),
          ),
      );
      const cached = createCachedLookup({ lookup });
      const settled = Promise.allSettled(
        Array.from({ length: 100 }, (_, index) =>
          cached(`n${index}.example`, ALL),
        ),
      );
      await jest.advanceTimersByTimeAsync(1_000);
      const results = await settled;
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(100);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keys answers by the normalized name', async () => {
    const lookup = lookupOf('93.184.216.34');
    const cached = createCachedLookup({ lookup, now });
    await cached('Example.COM.', ALL);
    await cached('example.com', ALL);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledWith('example.com', ALL);
  });

  it('keeps an empty answer only for the failure lifetime', async () => {
    const lookup = lookupOf();
    const cached = createCachedLookup({
      lookup,
      now,
      ttlMs: 30_000,
      failureTtlMs: 1_000,
    });
    await cached('empty.example', ALL);
    time += 1_000;
    await cached('empty.example', ALL);
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it('fails a caller that joined late at the deadline of the first lookup', async () => {
    jest.useFakeTimers();
    try {
      const lookup = jest.fn<ReturnType<HostLookup>, Parameters<HostLookup>>(
        () => new Promise(() => undefined),
      );
      const cached = createCachedLookup({ lookup });
      const first = cached('hang.example', ALL);
      const firstDone = expect(first).rejects.toThrow(/timed out/);
      await jest.advanceTimersByTimeAsync(4_900);
      const late = cached('hang.example', ALL);
      const lateDone = expect(late).rejects.toThrow(/timed out/);
      await jest.advanceTimersByTimeAsync(100);
      await firstDone;
      await lateDone;
      expect(lookup).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('applies a changed allowLocalhost value at once, with the cached answer', async () => {
    const lookup = lookupOf('127.0.0.1');
    const cached = createCachedLookup({ lookup, now });
    const url = new URL('https://dev.example/app.js');
    await expect(urlBlockedReason(url, false, cached)).resolves.toMatch(
      /local or private network address/,
    );
    await expect(urlBlockedReason(url, true, cached)).resolves.toBeUndefined();
    await expect(urlBlockedReason(url, false, cached)).resolves.toMatch(
      /local or private network address/,
    );
    expect(lookup).toHaveBeenCalledTimes(1);
  });
});

describe('classifyHost: more metadata and local-use addresses', () => {
  it.each<[string, HostClass]>([
    ['metadata.goog', 'metadata'],
    ['168.63.129.16', 'metadata'],
    ['[::169.254.169.254]', 'metadata'],
    ['[::a9fe:a9fe]', 'metadata'],
    ['[::10.0.0.1]', 'private'],
    ['[64:ff9b:1::a00:1]', 'private'],
    ['[64:ff9b:1::a9fe:a9fe]', 'metadata'],
    ['[64:ff9b::808:808]', 'public'],
  ])('%s is %s', (host, expected) => {
    expect(classifyHost(host)).toBe(expected);
  });

  it('refuses the new metadata entries also with allowLocalhost', async () => {
    for (const host of ['metadata.goog', '168.63.129.16']) {
      await expect(hostBlockedReason(host, true)).resolves.toMatch(
        /cloud metadata address/,
      );
    }
  });
});
