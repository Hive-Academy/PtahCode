import { CAPABILITY_SEED_ASSET } from './seed/capability-seed.asset';
import { formatUnmatchedSeedCatalog, impliedSuffixEffort, matchSeedToCatalog } from './seed-catalog-match';
import { parseSeedDocument } from './seed-document';

const now = Date.UTC(2026, 10, 29);
const parsed = parseSeedDocument(CAPABILITY_SEED_ASSET, 'packaged', now);
const profile = { ...parsed.matrix.profiles[0], effort: 'max' as const };
const matrix = { ...parsed.matrix, profiles: [profile] };
const lane = {
  family: profile.family,
  modelIds: [profile.model],
  effortsByModel: new Map([[profile.model, ['max']]]),
};

describe('matchSeedToCatalog', () => {
  it('matches a model-wide Codex seed even when max is unavailable', () => {
    const lowOnly = { ...lane, effortsByModel: new Map([[profile.model, ['low']]]) };
    expect(matchSeedToCatalog(parsed.matrix, [lowOnly], now).matched)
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
    const hydrogen = parsed.matrix.profiles.find(profile => profile.model === 'gemini-4-hydrogen-high');
    if (hydrogen === undefined) throw new Error('Missing packaged Hydrogen seed');
    const seed = { ...parsed.matrix, profiles: [{ ...hydrogen, family, model }] };
    const lanes = [{ family, modelIds: [model], effortsByModel: new Map(efforts ? [[model, efforts]] : []) }];
    expect(matchSeedToCatalog(seed, lanes, now).matched).toEqual(matches
      ? [{ family, model, taskKind: 'implement', stale: false }] : []);
    expect(formatUnmatchedSeedCatalog(seed, lanes, now)?.identifiers).toEqual(matches
      ? undefined : [`${family}/${model}/high`]);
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
    const aged = parseSeedDocument(CAPABILITY_SEED_ASSET, 'packaged', Date.UTC(2028, 0, 1)).matrix;
    const result = matchSeedToCatalog(aged, [lane], now);
    expect(result.matched.length).toBeGreaterThan(0);
    expect(result.matched.every(cell => cell.stale)).toBe(true);
    expect(result.freshMatchedFamilies).toBe(0);
  });
});
