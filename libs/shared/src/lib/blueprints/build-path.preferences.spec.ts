import {
  buildPlatformPreferences,
  classifyPlatformField,
} from './build-path.preferences';
import { suggestBuildPath } from './build-path.suggestion';
import type { ProjectFact } from '../types/project-state.types';
import { buildBlueprintSeedState } from './blueprint.seed';
import { PAID_COMMUNITY_BLUEPRINT } from './data/paid-community.blueprint';

function decision(facts: ProjectFact[]) {
  const result = buildBlueprintSeedState(
    PAID_COMMUNITY_BLUEPRINT,
    { name: 'Club', facts },
    '2026-06-01T00:00:00Z',
    () => '00000000-0000-4000-8000-000000000001',
  );
  if (result.kind !== 'ok') throw new Error(JSON.stringify(result.issues));
  return result.state.decisions.find((item) => item.kind === 'build-path');
}

describe('whole platform fields', () => {
  it.each([
    ['  CoNvEx  ', 'convex'],
    [' SuPaBaSe ', 'supabase'],
    ['\tCONVEX.DEV\n', 'convex'],
    ['SUPABASE.COM', 'supabase'],
  ])('confirms %j', (field, expected) => {
    expect(classifyPlatformField(field)).toBe(expected);
  });

  it('keeps free text out of every signal and preserves a seeded lead', () => {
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
      'sql',
      'report',
      ' ',
    ];
    const names = new Set(['convex', 'supabase', 'convex.dev', 'supabase.com']);
    const lead: ProjectFact[] = [
      { id: 'reporting', label: 'Relational', value: 'yes', source: 'user' },
      { id: 'expected-scale', label: 'Scale', value: '300', source: 'user' },
      { id: 'integrations', label: 'Existing', value: 'no', source: 'user' },
    ];
    const baseline = suggestBuildPath({ facts: [], needs: {} });
    const expected = decision(lead);
    expect(expected?.options.find((option) => option.recommended)?.id).toBe(
      'supabase',
    );
    const generalIds = ['platform', 'preferences', 'what', 'earning'];
    const ids = [
      'relational',
      'live',
      'team',
      'location',
      'rules',
      'existing',
      'scale',
      'budget',
    ];
    const checked = new Set<string>();
    while (checked.size < 2500) {
      let field = '';
      const length = 2 + random(18);
      for (let i = 0; i < length; i++) {
        field +=
          random(3) === 0
            ? String.fromCodePoint(random(0x110000))
            : tokens[random(tokens.length)];
      }
      if (
        checked.has(field) ||
        names.has(field.trim().toLowerCase()) ||
        /^[0-9 ,.?!]+$/.test(field.trim())
      )
        continue;
      const fact = {
        id: ids[checked.size % ids.length],
        label: 'Signal',
        value: field,
        quote: field,
        source: 'user' as const,
      };
      const general = {
        ...fact,
        id: generalIds[checked.size % generalIds.length],
      };
      checked.add(field);
      expect(buildPlatformPreferences([general])).toEqual({
        named: [],
        ask: false,
      });
      for (const id of ids) {
        expect(
          suggestBuildPath({ facts: [{ ...fact, id }], needs: {} }),
        ).toEqual(baseline);
      }
      expect(decision([fact, ...lead])).toEqual(expected);
    }
  });
});
