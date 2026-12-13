import { REMOTE_ACCESS_SERVICE } from './remote-access.tokens';
it('uses a distinct service injection token', () => {
  expect(typeof REMOTE_ACCESS_SERVICE).toBe('symbol');
  expect(REMOTE_ACCESS_SERVICE).not.toBe(Symbol.for('REMOTE_ACCESS_SERVICE'));
});
