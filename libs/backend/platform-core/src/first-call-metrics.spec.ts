import { FIRST_CALL_FIELDS, firstCallBindings, type FirstCallMetrics } from './first-call-metrics';

const sample = Object.fromEntries(FIRST_CALL_FIELDS.map((key, i) => [key, i])) as FirstCallMetrics;

it('binds only the exact numeric schema in stable order', () => {
  expect(firstCallBindings(sample)).toEqual(FIRST_CALL_FIELDS.map((_, i) => i));
  expect(firstCallBindings({ ...sample, input_tokens: null })).toContain(null);
  const extra = { ...sample, path: 'secret' };
  expect(firstCallBindings(extra)).toBeNull();
  expect(firstCallBindings({} as FirstCallMetrics)).toBeNull();
});

it.each([-1, NaN, Infinity, 1.1, Number.MAX_SAFE_INTEGER + 1, '4', undefined])(
  'rejects invalid measurements (%p)', (value) => {
    expect(firstCallBindings({ ...sample, input_tokens: value } as FirstCallMetrics)).toBeNull();
  },
);
