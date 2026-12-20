import {
  BROWSER_PROFILE_ID_PATTERN,
  TOOL_CAPABILITY,
  profilePolicyOf,
} from './browser-policy.types';
import { DEFAULT_BROWSER_POLICY } from './browser-policy-settings';

describe('browser policy types', () => {
  it('maps each tool to its capability', () => {
    expect(TOOL_CAPABILITY).toEqual({
      navigate: 'read',
      screenshot: 'read',
      content: 'read',
      network: 'read',
      status: 'read',
      record_start: 'read',
      record_stop: 'read',
      click: 'act',
      type: 'act',
      evaluate: 'evaluate',
      close: 'none',
    });
  });

  it.each([
    ['work', true],
    ['a', true],
    ['a'.repeat(32), true],
    ['a'.repeat(33), false],
    ['-work', false],
    ['Work', false],
    ['', false],
    ['../x', false],
    ['__proto__', false],
    ['work\n', false],
  ])('profile id %j valid: %s', (id, valid) => {
    expect(BROWSER_PROFILE_ID_PATTERN.test(id)).toBe(valid);
  });

  it('gives an empty policy for unknown ids and prototype members', () => {
    for (const id of ['missing', 'constructor', '__proto__', 'toString']) {
      expect(profilePolicyOf(DEFAULT_BROWSER_POLICY, id)).toEqual({
        readOrigins: [],
        actOrigins: [],
        evaluateOrigins: [],
        allowDownloads: false,
      });
    }
  });
});
