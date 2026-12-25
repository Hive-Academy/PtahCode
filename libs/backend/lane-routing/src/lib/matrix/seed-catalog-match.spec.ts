import { formatUnmatchedSeedCatalog, impliedSuffixEffort, matchSeedToCatalog } from './seed-catalog-match';
import { defaultSeedProfiles, packagedMeasurements } from './seed-layer';

const now = Date.UTC(2026, 10, 29);
const measured = packagedMeasurements(now);
const profile = measured.profiles.find(({ family }) => family === 'codex');
if (!profile) throw new Error('Missing packaged Codex measurement');
const matrix = { ...measured, profiles: [profile] };
const lane = {
  family: profile.family,
  modelIds: [profile.model],
  effortsByModel: new Map([[profile.model, ['max']]]),
};

describe('matchSeedToCatalog', () => {
  it('matches a Codex summary even when max is unavailable', () => {
    const lowOnly = { ...lane, effortsByModel: new Map([[profile.model, ['low']]]) };
    const summaries = defaultSeedProfiles(now).filter(({ effort }) => effort === undefined);
    expect(matchSeedToCatalog({ ...matrix, profiles: summaries }, [lowOnly], now).matched)
      .toContainEqual(expect.objectContaining({ model: profile.model }));
  });

  it('matches exact family, model and effort', () => {
    const result = matchSeedToCatalog(matrix, [lane], now);
    expect(result.unmatchedProfiles).toEqual([]);
    expect(result.matched).toContainEqual(expect.objectContaining({ family: profile.family, model: profile.model, stale: false }));
    expect(result.freshMatchedFamilies).toBe(1);
  });

  it('matches an effort profile when the lane reports no effort list (unknown is not a mismatch)', () => {
    const { effortsByModel: _known, ...withoutEfforts } = lane;
    const result = matchSeedToCatalog(matrix, [withoutEfforts], now);
    expect(result.unmatchedProfiles).toEqual([]);
    expect(result.freshMatchedFamilies).toBe(1);
  });

  it.each([
    ['antigravity', 'gemini-4-hydrogen-high', [], true],
    ['antigravity', 'gemini-4-hydrogen-low', [], false],
    ['z-ai', 'gemini-4-hydrogen-high', [], false],
    ['antigravity', 'gemini-4-hydrogen-high', ['low'], false],
    ['antigravity', 'gemini-4-hydrogen-low', ['high'], true],
    ['antigravity', 'gemini-4-hydrogen-low', undefined, true],
  ] as const)('matches the high seed for %s/%s with efforts %j: %s', (family, model, efforts, matches) => {
    const hydrogen = measured.profiles.find(profile => profile.model === 'gemini-4-hydrogen-high');
    if (hydrogen === undefined) throw new Error('Missing packaged Hydrogen seed');
    const seed = { ...measured, profiles: [{ ...hydrogen, family, model }] };
    const lanes = [{ family, modelIds: [model], effortsByModel: new Map(efforts ? [[model, efforts]] : []) }];
    expect(matchSeedToCatalog(seed, lanes, now).matched).toEqual(matches
      ? [{ family, model, taskKind: 'implement', stale: false }] : []);
    expect(formatUnmatchedSeedCatalog(seed, lanes, now)?.identifiers).toEqual(matches
      ? undefined : [`${family}/${model}`]);
  });

  it('lists each unmatched native id once in first-seen seed order across efforts', () => {
    const profiles = [
      { ...profile, model: 'second', effort: 'high' as const },
      { ...profile, model: 'first', effort: 'max' as const },
      { ...profile, model: 'second', effort: 'max' as const },
    ];
    expect(formatUnmatchedSeedCatalog({ ...matrix, profiles }, [], now)).toEqual({
      identifiers: ['codex/second', 'codex/first'],
      reason: 'seed-catalog-unmatched: codex/second, codex/first',
    });
  });

  it('requires a model stem and recognizes max as an Antigravity effort', () => {
    expect(impliedSuffixEffort('antigravity', '-high')).toBeUndefined();
    expect(impliedSuffixEffort('antigravity', 'gemini-4-hydrogen-max')).toBe('max');
  });

  it.each([
    [{ ...lane, modelIds: ['different'] }],
    [{ ...lane, family: 'different' }],
    [{ ...lane, effortsByModel: new Map([[profile.model, ['low']]]) }],
    [],
  ])('reports profiles with no exact catalog entry %#', (...lanes) => {
    expect(matchSeedToCatalog(matrix, lanes, now)).toEqual({
      matched: [], unmatchedProfiles: [profile], freshMatchedFamilies: 0,
    });
  });

  it('retains stale flags even when evaluated at an earlier date', () => {
    const aged = packagedMeasurements(Date.UTC(2028, 0, 1));
    const result = matchSeedToCatalog(aged, [lane], now);
    expect(result.matched.length).toBeGreaterThan(0);
    expect(result.matched.every(cell => cell.stale)).toBe(true);
    expect(result.freshMatchedFamilies).toBe(0);
  });
});
