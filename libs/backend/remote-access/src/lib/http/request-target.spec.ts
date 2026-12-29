import { parseRequestTarget } from './request-target';
it.each([
  'http://host/pair',
  'host:80',
  '*',
  '//',
  '/a//b',
  '/a/',
  '/\\',
  '/\0',
  '/%00',
  '/%1F',
  '/%7f',
  '/%2e%2e',
  '/%2F',
  '/%5C',
  '/%41',
  '/%70air',
  '/%7e',
  '/./pair',
  '/a/../ws',
  '/%',
  '/%FF',
  '/' + 'x'.repeat(2048),
])('refuses unsafe targets %s', (raw) =>
  expect(parseRequestTarget(raw)).toBeNull(),
);
it('decodes once and ignores query values', () => {
  expect(parseRequestTarget('/a%20b/%252f?x=../')).toEqual({
    rawPath: '/a%20b/%252f',
    segments: ['a b', '%2f'],
  });
  expect(parseRequestTarget('/pair?reason=expired')?.rawPath).toBe('/pair');
});
