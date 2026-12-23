import {
  buildPlatformPreferences,
  classifyPlatformField,
} from './build-path.preferences';
import { suggestBuildPath } from './build-path.suggestion';

describe('whole platform fields', () => {
  it.each([
    ['  CoNvEx  ', 'convex'],
    [' SuPaBaSe ', 'supabase'],
    ['\tCONVEX.DEV\n', 'convex'],
    ['SUPABASE.COM', 'supabase'],
  ])('confirms %j', (field, expected) => {
    expect(classifyPlatformField(field)).toBe(expected);
  });

  it('ignores generated fields outside the allowlist', () => {
    let seed = 0x68d4f0ae;
    const random = (limit: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 0x100000000) * limit);
    };
    const tokens = [
      'Convex',
      'Supabase.com',
      'convex.dev',
      'Supabase',
      '<b>',
      '</b>',
      '&#118;',
      '&ZeroWidthSpace;',
      'only TypeScript',
      'live screens',
      'tight budget',
      ' ',
    ];
    const names = new Set(['convex', 'supabase', 'convex.dev', 'supabase.com']);
    const baseline = suggestBuildPath({ facts: [], needs: {} });
    const ids = ['platform', 'preferences', 'what', 'earning'];
    let checked = 0;
    while (checked < 2500) {
      let field = '';
      const length = 2 + random(18);
      for (let i = 0; i < length; i++) {
        field +=
          random(3) === 0
            ? String.fromCodePoint(random(0x110000))
            : tokens[random(tokens.length)];
      }
      if (names.has(field.trim().toLowerCase())) continue;
      const fact = {
        id: ids[checked % ids.length],
        label: 'Platform',
        value: field,
        quote: field,
        source: 'user' as const,
      };
      checked++;
      expect(buildPlatformPreferences([fact])).toEqual({
        named: [],
        ask: false,
      });
      expect(suggestBuildPath({ facts: [fact], needs: {} })).toEqual(baseline);
    }
  });
});
