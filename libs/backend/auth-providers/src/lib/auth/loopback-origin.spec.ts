import { loopbackOrigin } from './loopback-origin';

describe('loopbackOrigin', () => {
  it.each([
    ['http://127.0.0.1:8888', 'http://127.0.0.1:8888'],
    ['https://[::1]', 'https://[::1]'],
    ['http://127.0.0.1:80', 'http://127.0.0.1'],
  ])('accepts %s', (base, origin) => {
    expect(loopbackOrigin(base)).toBe(origin);
  });

  it.each([
    'http://localhost:8888',
    'http://127.0.0.1:8888/v1',
    'http://user@127.0.0.1:8888',
    'http://127.0.0.1:65536',
    'http://127.0.0.1:0',
    'http://127.0.0.2:8888',
  ])('refuses %s', (base) => {
    expect(loopbackOrigin(base)).toBeUndefined();
  });

  it('maps localhost to 127.0.0.1 only when asked', () => {
    expect(
      loopbackOrigin('http://localhost:8888', { mapLocalhost: true }),
    ).toBe('http://127.0.0.1:8888');
    expect(
      loopbackOrigin('http://localhost.test:8888', { mapLocalhost: true }),
    ).toBeUndefined();
  });
});
