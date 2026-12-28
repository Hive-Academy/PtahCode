import { isSafeExternalUrl } from './safe-external-url';

describe('isSafeExternalUrl', () => {
  it.each(['https://example.com', 'http://example.com/path?q=1'])(
    'allows %s',
    (url) => {
      expect(isSafeExternalUrl(url)).toBe(true);
    },
  );

  it.each([
    ['javascript:', 'javascript:alert(1)'],
    ['data:', 'data:text/html,<script>alert(1)</script>'],
    ['file:', 'file:///etc/passwd'],
    ['relative', '/local/path'],
    ['protocol-relative', '//example.com/path'],
    ['empty', ''],
  ])('rejects %s URLs', (_, url) => {
    expect(isSafeExternalUrl(url)).toBe(false);
  });
});
