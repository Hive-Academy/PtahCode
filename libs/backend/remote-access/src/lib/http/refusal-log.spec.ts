import { RefusalLog, REFUSAL_WINDOW_MS } from './refusal-log';
function setup() {
  let now = 1_000;
  const log = { event: jest.fn() };
  const refusals = new RefusalLog({ now: () => now }, log);
  return {
    log,
    refusals,
    advance: (ms: number) => {
      now += ms;
    },
  };
}
it('emits the first refusal of a stage immediately and stays silent for a minute', () => {
  const { log, refusals, advance } = setup();
  refusals.record('unsupported-media-type');
  expect(log.event).toHaveBeenCalledTimes(1);
  // No `count` on an isolated refusal: the line stays exactly
  // `[remote-access] pair-refused reason=unsupported-media-type`.
  expect(log.event).toHaveBeenCalledWith('pair-refused', {
    reason: 'unsupported-media-type',
  });
  for (let i = 0; i < 500; i++) refusals.record('unsupported-media-type');
  advance(REFUSAL_WINDOW_MS - 1);
  refusals.record('unsupported-media-type');
  expect(log.event).toHaveBeenCalledTimes(1);
});
it('summarizes the suppressed repeats on the first emit after the window', () => {
  const { log, refusals, advance } = setup();
  refusals.record('too-large');
  for (let i = 0; i < 4; i++) refusals.record('too-large');
  advance(REFUSAL_WINDOW_MS);
  refusals.record('too-large');
  expect(log.event).toHaveBeenCalledTimes(2);
  // The four dropped records plus this one.
  expect(log.event).toHaveBeenNthCalledWith(2, 'pair-refused', {
    reason: 'too-large',
    count: 5,
  });
});
it('omits count when the next window carries no repeats', () => {
  const { log, refusals, advance } = setup();
  refusals.record('scope');
  advance(REFUSAL_WINDOW_MS);
  refusals.record('scope');
  advance(REFUSAL_WINDOW_MS);
  refusals.record('scope');
  expect(log.event).toHaveBeenCalledTimes(3);
  for (const call of log.event.mock.calls)
    expect(call).toEqual(['pair-refused', { reason: 'scope' }]);
});
it('gives every stage its own window, so a burst cannot suppress another stage', () => {
  const { log, refusals } = setup();
  // A flood on the cheapest unauthenticated path must not bury the rare
  // post-exchange evidence this diagnostic exists to capture.
  for (let i = 0; i < 200; i++) refusals.record('unsupported-media-type');
  refusals.record('epoch');
  refusals.record('admission-generation');
  refusals.record('epoch');
  expect(log.event.mock.calls).toEqual([
    ['pair-refused', { reason: 'unsupported-media-type' }],
    ['pair-refused', { reason: 'epoch' }],
    ['pair-refused', { reason: 'admission-generation' }],
  ]);
});
it('counts each stage separately across windows', () => {
  const { log, refusals, advance } = setup();
  refusals.record('code');
  refusals.record('paused');
  refusals.record('code');
  refusals.record('code');
  refusals.record('paused');
  advance(REFUSAL_WINDOW_MS);
  refusals.record('paused');
  refusals.record('code');
  expect(log.event.mock.calls.slice(2)).toEqual([
    ['pair-refused', { reason: 'paused', count: 2 }],
    ['pair-refused', { reason: 'code', count: 3 }],
  ]);
});
