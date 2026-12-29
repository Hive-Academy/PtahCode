import {
  getBlueprint,
  listBlueprints,
  matchBlueprints,
} from './blueprint.registry';

describe('blueprint registry', () => {
  it('lists summary rows without blueprint content', () => {
    const rows = listBlueprints();
    expect(rows.map((row) => row.id)).toEqual([
      'paid-community',
      'b2b-saas-workspace',
      'online-store',
    ]);
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual([
        'forWhom',
        'id',
        'notFor',
        'shortName',
        'status',
        'summary',
        'title',
        'version',
      ]);
      expect(row.status).toBe('draft');
      expect(row.forWhom.length).toBeGreaterThan(0);
      expect(row.notFor.length).toBeGreaterThan(0);
    }
  });

  it('gets a blueprint by id and returns undefined for an unknown id', () => {
    expect(getBlueprint('online-store')?.id).toBe('online-store');
    expect(getBlueprint('nope')).toBeUndefined();
  });

  it('offers the blueprints whose hints appear, most hints first', () => {
    const matches = matchBlueprints(
      'A paid membership community where creators sell a subscription',
    );
    expect(matches[0].id).toBe('paid-community');
    expect(matches[0].hints).toEqual(
      expect.arrayContaining(['community', 'membership', 'creators']),
    );
  });

  it('matches whole words in any case, not parts of a word', () => {
    expect(
      matchBlueprints('An ONLINE STORE for shoes').map((m) => m.id),
    ).toEqual(['online-store']);
    expect(matchBlueprints('Our storefront and restore tools')).toEqual([]);
  });

  it('does not match a two-sided marketplace text', () => {
    expect(
      matchBlueprints('A marketplace that connects freelancers and clients'),
    ).toEqual([]);
  });

  it('returns nothing for an empty text', () => {
    expect(matchBlueprints('')).toEqual([]);
  });
});
