import type { IReranker } from '@ptah-extension/persistence-sqlite';

function invalid(): never {
  throw new Error('Invalid embedding provider response');
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

function rows(value: unknown, count: number): unknown[] {
  if (!Array.isArray(value) || value.length !== count) invalid();
  return value;
}

function position(index: unknown, size: number, seen: Set<number>): number {
  if (
    typeof index !== 'number' ||
    !Number.isInteger(index) ||
    index < 0 ||
    index >= size ||
    seen.has(index)
  )
    invalid();
  seen.add(index);
  return index;
}

function normalized(value: unknown, dim: number): Float32Array {
  const vector = rows(value, dim);
  let sum = 0;
  for (const v of vector) {
    if (typeof v !== 'number' || !Number.isFinite(v)) invalid();
    sum += v * v;
  }
  if (!Number.isFinite(sum) || sum === 0) invalid();
  const length = Math.sqrt(sum);
  return Float32Array.from(vector, (v) => Number(v) / length);
}

export function decodeEmbeddings(
  body: unknown,
  count: number,
  dim: number,
  format: 'indexed' | 'cohere',
): Float32Array[] {
  const result = record(body);
  if (format === 'cohere')
    return rows(record(result['embeddings'])['float'], count).map((v) =>
      normalized(v, dim),
    );
  const seen = new Set<number>();
  const vectors: Float32Array[] = [];
  for (const row of rows(result['data'], count)) {
    const { index, embedding } = record(row);
    vectors[position(index, count, seen)] = normalized(embedding, dim);
  }
  return vectors;
}

export function decodeRanking(
  body: unknown,
  field: 'data' | 'results',
  candidates: Parameters<IReranker['rerank']>[1],
  topK: number,
): { id: string; score: number }[] {
  const seen = new Set<number>();
  return rows(record(body)[field], topK)
    .map((row) => {
      const { index, relevance_score: score } = record(row);
      if (typeof score !== 'number' || !Number.isFinite(score)) invalid();
      const { id } = candidates[position(index, candidates.length, seen)];
      return { id, score };
    })
    .sort((a, b) => b.score - a.score);
}
