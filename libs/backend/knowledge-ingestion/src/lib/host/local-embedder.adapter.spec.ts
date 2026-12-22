import 'reflect-metadata';
import type { Space } from '@ptah-extension/persistence-sqlite';
import {
  KnowledgeEmbedderUnavailableError,
  LocalKnowledgeEmbedderAdapter,
  localRerankerLookup,
  logitOf,
  type LocalEmbeddingSource,
} from './local-embedder.adapter';

const space: Space = {
  providerId: 'local',
  endpointId: 'local',
  modelId: 'fake',
  dim: 32,
  formatRevision: 'v1',
};

function unit(axis = 0): Float32Array {
  const vector = new Float32Array(space.dim);
  vector[axis] = 1;
  return vector;
}

function source(overrides: Partial<LocalEmbeddingSource> = {}) {
  return {
    space,
    available: true,
    embed: jest.fn(async (texts: readonly string[]) => texts.map(() => unit())),
    ...overrides,
  };
}

/** Resolves to the rejection, and fails when the promise resolves instead. */
async function rejection(work: Promise<unknown>): Promise<Error> {
  try {
    await work;
  } catch (error: unknown) {
    if (error instanceof Error) return error;
  }
  throw new Error('Expected a rejection');
}

describe('LocalKnowledgeEmbedderAdapter', () => {
  it('embeds chunks as documents and a query as a query', async () => {
    const local = source();
    const adapter = new LocalKnowledgeEmbedderAdapter(() => local);
    expect(await adapter.embed(['a', 'b'])).toHaveLength(2);
    expect(local.embed).toHaveBeenLastCalledWith(['a', 'b'], {
      inputType: 'document',
    });
    await adapter.embedQuery('q', 42);
    expect(local.embed).toHaveBeenLastCalledWith(['q'], {
      inputType: 'query',
      deadlineMs: 42,
    });
  });

  it('does not resolve the model until it is used', () => {
    const resolve = jest.fn(() => source());
    new LocalKnowledgeEmbedderAdapter(resolve);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('refuses without asking the model when the host cannot run it', async () => {
    const local = source({ available: false });
    const error = await rejection(
      new LocalKnowledgeEmbedderAdapter(() => local).embed(['private text']),
    );
    expect(error).toBeInstanceOf(KnowledgeEmbedderUnavailableError);
    expect(error.name).toBe('KnowledgeEmbedderUnavailableError');
    expect(local.embed).not.toHaveBeenCalled();
  });

  it('keeps the worker error as the cause and the text out of the message', async () => {
    const cause = new Error('worker stopped on private text');
    const local = source({ embed: jest.fn().mockRejectedValue(cause) });
    const error = await rejection(
      new LocalKnowledgeEmbedderAdapter(() => local).embed(['private text']),
    );
    expect(error).toBeInstanceOf(KnowledgeEmbedderUnavailableError);
    expect(error.cause).toBe(cause);
    expect(error.message).not.toContain('private text');
  });

  it('refuses a source whose space is not local (U8)', async () => {
    const hosted = source({
      space: { ...space, providerId: 'voyage', endpointId: 'a'.repeat(64) },
    });
    await expect(
      new LocalKnowledgeEmbedderAdapter(() => hosted).embed(['a']),
    ).rejects.toThrow(KnowledgeEmbedderUnavailableError);
    expect(hosted.embed).not.toHaveBeenCalled();
  });

  it.each([
    ['too few vectors', []],
    ['a wrong dimension', [Float32Array.from([1])]],
    ['a vector that is not normalized', [unit().map((value) => value * 2)]],
    ['a non-finite vector', [new Float32Array(space.dim).fill(NaN)]],
  ])('rejects %s', async (_label, vectors) => {
    const local = source({ embed: jest.fn().mockResolvedValue(vectors) });
    await expect(
      new LocalKnowledgeEmbedderAdapter(() => local).embed(['a']),
    ).rejects.toThrow(KnowledgeEmbedderUnavailableError);
  });
});

describe('localRerankerLookup', () => {
  const rerank = jest.fn();

  it('returns a reranker over the local client when it can rerank', async () => {
    const client = { ...source(), rerank };
    rerank.mockResolvedValue([
      { id: 'a', score: 1 / (1 + Math.exp(-1.95)) },
      { id: 'b', score: 0.5 },
    ]);
    const reranker = localRerankerLookup(() => client)(false);
    expect(reranker).not.toBeNull();
    // The worker answers sigmoid(logit); the refusal threshold is a logit.
    const scored = await reranker?.rerank('q', [], 2, 100);
    expect(rerank).toHaveBeenCalledWith('q', [], 2, 100);
    expect(scored?.[0].score).toBeCloseTo(1.95, 6);
    expect(scored?.[1].score).toBeCloseTo(0, 6);
  });

  it('forwards the degraded flag of the local client', () => {
    const client = { ...source(), rerank, degraded: true };
    const reranker = localRerankerLookup(() => client)(false);
    expect((reranker as { degraded?: unknown }).degraded).toBe(true);
  });

  it('keeps a saturated score finite', () => {
    expect(Number.isFinite(logitOf(1))).toBe(true);
    expect(Number.isFinite(logitOf(0))).toBe(true);
    expect(logitOf(1)).toBeGreaterThan(logitOf(0.999999));
  });

  it.each([
    ['it has no rerank method', () => source()],
    ['reranking is off', () => ({ ...source(), rerank, canRerank: false })],
    [
      'its worker is absent',
      () => ({ ...source({ available: false }), rerank }),
    ],
    [
      'it cannot be resolved',
      () => {
        throw new Error('unbound');
      },
    ],
  ])('returns null when %s', (_label, resolve) => {
    expect(localRerankerLookup(resolve)(true)).toBeNull();
  });
});
