import { decodeEmbeddings, decodeRanking } from './provider-response';
describe('provider response checks', () => {
  it('restores order and normalizes', () => {
    expect(
      decodeEmbeddings(
        {
          data: [
            { index: 1, embedding: [0, 2] },
            { index: 0, embedding: [-3, 0] },
          ],
        },
        2,
        2,
        'indexed',
      ),
    ).toEqual([new Float32Array([-1, 0]), new Float32Array([0, 1])]);
  });
  it.each([[0, 0], [2], [1, Infinity], [NaN, 1], ['1', 0], [{}, 0]])(
    'rejects bad vector %#',
    (...embedding) => {
      expect(() =>
        decodeEmbeddings(
          { embeddings: { float: [embedding] } },
          1,
          2,
          'cohere',
        ),
      ).toThrow();
    },
  );
  it.each([[0, 0], [1, 2], [1, -1], [1, 0.5], [1, '0'], [1]])(
    'rejects invalid embedding and ranking positions %#',
    (...indices) => {
      const data = indices.map((index) => ({
        index,
        embedding: [1],
        relevance_score: 0.5,
      }));
      expect(() => decodeEmbeddings({ data }, 2, 1, 'indexed')).toThrow();
      expect(() =>
        decodeRanking(
          { data },
          'data',
          [
            { id: 'a', text: '' },
            { id: 'b', text: '' },
          ],
          2,
        ),
      ).toThrow();
    },
  );
  it.each([NaN, Infinity, null, '0.1'])('rejects invalid score %s', (score) => {
    expect(() =>
      decodeRanking(
        { results: [{ index: 0, relevance_score: score }] },
        'results',
        [{ id: 'a', text: '' }],
        1,
      ),
    ).toThrow();
  });
});
