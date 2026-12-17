import {
  isLoopbackEndpoint,
  normalizeEmbeddingEndpoint,
  pinEmbeddingEndpoint,
} from './embedding-endpoint';

describe('embedding endpoints', () => {
  it('limits the full normalized URL including the embedding suffix', () => {
    const base = 'https://example.org/'.padEnd(2034, 'a');
    expect(normalizeEmbeddingEndpoint('openai-compat', base)).toHaveLength(
      2048,
    );
    expect(() =>
      normalizeEmbeddingEndpoint('openai-compat', base + 'a'),
    ).toThrow();
  });
  it.each([
    'http://localhost:8080',
    'http://127.12.34.56',
    'http://[::1]:11434',
  ])('allows exact loopback %s', (url) => {
    expect(normalizeEmbeddingEndpoint('openai-compat', url)).toBe(
      url + '/v1/embeddings',
    );
    expect(isLoopbackEndpoint(new URL(url))).toBe(true);
  });
  it.each(['', '/', '/v1', '/v1/', '/v1/embeddings', '/v1/v1/embeddings/'])(
    'normalizes suffix %s',
    (suffix) => {
      expect(
        normalizeEmbeddingEndpoint(
          'openai-compat',
          'https://API.Example:443/proxy' + suffix,
        ),
      ).toBe('https://api.example/proxy/v1/embeddings');
    },
  );
  it.each([
    'http://localhost.example',
    'http://localhost.',
    'http://127.1',
    'http://localhost:0',
    'http://2130706433',
    'http://[::ffff:127.0.0.1]',
    'http://example.com',
    'file:///tmp',
    'https://a:b@example.com',
    'https://example.com?',
    'https://example.com/#',
    'https://10.0.0.1',
    'https://192.168.1.2',
    'https://172.31.1.1',
    'https://100.100.100.200',
    'https://169.254.169.254',
    'https://168.63.129.16',
    'https://0.0.0.0',
    'https://[fe80::1]',
    'https://[fd00:ec2::254]',
    'https://[::ffff:10.0.0.1]',
    'https://[64:ff9b::a00:1]',
    'https://[2002:0a00:0001::]',
  ])('denies %s', (url) => {
    expect(() => normalizeEmbeddingEndpoint('openai-compat', url)).toThrow(
      'Invalid embedding endpoint',
    );
  });
  it('locks native origins', () => {
    expect(normalizeEmbeddingEndpoint('voyage')).toBe(
      'https://api.voyageai.com',
    );
    expect(() =>
      normalizeEmbeddingEndpoint('voyage', 'https://api.voyageai.com.other'),
    ).toThrow();
  });
  it('checks all localhost answers', async () => {
    const url = 'http://localhost:99';
    await expect(
      pinEmbeddingEndpoint(url, async () => [
        { address: '::1' },
        { address: '127.0.0.1' },
      ]),
    ).resolves.toEqual(['::1', '127.0.0.1']);
    await expect(
      pinEmbeddingEndpoint(url, async () => [
        { address: '127.0.0.1' },
        { address: '8.8.8.8' },
      ]),
    ).rejects.toThrow();
  });
  it('pins a single answer, rejecting rebinding and mixed private results at next dispatch', async () => {
    const dns = jest
      .fn()
      .mockResolvedValueOnce([{ address: '2606:4700:4700::1111' }])
      .mockResolvedValueOnce([
        { address: '8.8.8.8' },
        { address: '192.168.1.1' },
      ]);
    const url = 'https://public.example';
    await expect(pinEmbeddingEndpoint(url, dns)).resolves.toEqual([
      '2606:4700:4700::1111',
    ]);
    expect(dns).toHaveBeenCalledTimes(1);
    await expect(pinEmbeddingEndpoint(url, dns)).rejects.toThrow();
  });
  it.each([
    '127.0.0.1',
    '::1',
    '10.1.1.1',
    '169.254.169.254',
    'fd12::1',
    'fe80::1',
    '::ffff:7f00:1',
  ])('denies DNS to %s', async (address) => {
    await expect(
      pinEmbeddingEndpoint('https://localhost.example', async () => [
        { address },
      ]),
    ).rejects.toThrow();
  });
});
