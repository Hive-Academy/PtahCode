import { makeNode } from './grouping.fixtures';
import { nameTopics, shortGroupLabel, tokenize } from './topic-names';

describe('topic names', () => {
  it('tokenizes into lowercase words without stop words, short words or numbers', () => {
    expect(tokenize('The Billing-API uses 2026 invoices, and a DB.')).toEqual([
      'billing-api',
      'invoices',
    ]);
  });

  it('cuts a long label with an ellipsis and keeps a short one', () => {
    expect(shortGroupLabel('short')).toBe('short');
    const cut = shortGroupLabel('a very long topic name that does not fit', 24);
    expect([...cut].length).toBeLessThanOrEqual(24);
    expect(cut).toBe('a very long topic name…');
    expect(cut.endsWith('…')).toBe(true);
  });

  it('names each group by the terms that set it apart from the others', () => {
    const members = new Map([
      [
        'g1',
        [
          makeNode('a', {
            subject: 'Invoices',
            preview: 'invoice export for the billing team',
          }),
          makeNode('b', {
            subject: 'Invoices',
            preview: 'billing invoice totals',
          }),
        ],
      ],
      [
        'g2',
        [
          makeNode('c', {
            subject: 'Deploy',
            preview: 'deploy pipeline for the billing service',
          }),
          makeNode('d', {
            subject: 'Deploy',
            preview: 'pipeline rollback steps',
          }),
        ],
      ],
    ]);
    const names = nameTopics(members);
    expect(names.get('g1')?.split(' · ')).toContain('invoices');
    expect(names.get('g2')?.split(' · ')).toContain('deploy');
    // "billing" is in both groups, so it ranks below the words of one group.
    expect(names.get('g1')?.split(' · ')[0]).not.toBe('billing');
  });

  it('gives a numbered name to a group without usable words and keeps names distinct', () => {
    const empty = new Map([
      ['g1', [makeNode('a', { preview: '' })]],
      ['g2', [makeNode('b', { preview: '12 34' })]],
    ]);
    expect([...nameTopics(empty).values()]).toEqual(['Topic 1', 'Topic 2']);
    const same = new Map([
      ['g1', [makeNode('a', { subject: 'Alpha' })]],
      ['g2', [makeNode('b', { subject: 'Alpha' })]],
    ]);
    const names = [...nameTopics(same).values()];
    expect(new Set(names).size).toBe(2);
  });
});
