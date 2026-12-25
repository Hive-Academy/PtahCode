import { textHash } from './code-vector-keys';

it('uses unsalted SHA-256 on the exact UTF-8 document', () => {
  expect(textHash('abc')).toBe(
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
  expect(textHash('é')).not.toBe(textHash('e\u0301'));
  expect(textHash('abc ')).not.toBe(textHash('abc'));
});
