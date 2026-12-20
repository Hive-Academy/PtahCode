// Does batch 8 change vectors more than a different neighbor order at batch 32 does?
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { env, pipeline } from '@huggingface/transformers';
const cache = homedir() + '/.ptah/models';
env.allowRemoteModels = false; env.cacheDir = cache; env.localModelPath = cache + '/';
const db = new DatabaseSync(process.argv[2], { readOnly: true });
const table = process.argv[3] ?? 'code_symbols';
const texts = db.prepare(table === 'memory_chunks'
  ? 'SELECT DISTINCT text FROM memory_chunks ORDER BY id LIMIT 512'
  : 'SELECT text FROM code_symbols GROUP BY text_hash ORDER BY text_hash LIMIT 512').all().map((r) => r.text);
const pipe = await pipeline('feature-extraction', 'Alibaba-NLP/gte-modernbert-base', { dtype: 'q8', local_files_only: true, session_options: { intraOpNumThreads: 4, interOpNumThreads: 1, extra: { session: { intra_op: { allow_spinning: '0' } } } } });
const ids = texts.map((_, i) => i);
let seed = 7; const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const shuffle = () => ids.map((i) => [rnd(), i]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
const run = async (order, b) => { const out = []; let max = 0; const t = performance.now(); for (let i = 0; i < order.length; i += b) { const c = order.slice(i, i + b); const t1 = performance.now(); const v = (await pipe(c.map((j) => texts[j]), { pooling: 'cls', normalize: true })).tolist(); max = Math.max(max, performance.now() - t1); c.forEach((j, k) => (out[j] = v[k])); } return { out, max, ms: performance.now() - t }; };
const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
await pipe(texts.slice(0, 32), { pooling: 'cls', normalize: true });
const A = await run(ids, 32), B = await run(shuffle(), 32), C = await run(ids, 8), E = await run(shuffle(), 8), ONE = await run(ids, 1);
const cmp = (x, y) => { const c = ids.map((i) => dot(x.out[i], y.out[i])).sort((a, b) => a - b); return { min: +c[0].toFixed(4), median: +c[c.length >> 1].toFixed(4) }; };
// Search uses batch-1 query vectors: overlap of the top 10 with an all-batch-1 index.
const top = (q, X) => ids.filter((i) => i !== q).map((i) => [dot(ONE.out[q], X.out[i]), i]).sort((a, b) => b[0] - a[0]).slice(0, 10).map((x) => x[1]);
const overlap = (X) => +(ids.reduce((s, q) => { const t = new Set(top(q, ONE)); return s + top(q, X).filter((i) => t.has(i)).length; }, 0) / (texts.length * 10)).toFixed(3);
const n = texts.length;
// Mixed index: share of top-10 places that go to rows of the NEW layout. Each row
// takes both roles (two complementary halves), so 0.5 means no ranking bias.
const mixed = (N) => {
  let share = 0, hit = 0;
  for (const parity of [0, 1]) {
    const isNew = (i) => i % 2 === parity;
    const X = { out: ids.map((i) => (isNew(i) ? N : A).out[i]) };
    for (const q of ids) {
      const places = top(q, X), truth = new Set(top(q, ONE));
      share += places.filter(isNew).length;
      hit += places.filter((i) => truth.has(i)).length;
    }
  }
  return { newLayoutShare: +(share / (2 * n * 10)).toFixed(3), overlap: +(hit / (2 * n * 10)).toFixed(3) };
};
console.log(JSON.stringify({ table, texts: n, meanChars: Math.round(texts.reduce((s, t) => s + t.length, 0) / n), cosine: { 'b32 vs b32 shuffled': cmp(A, B), 'b32 vs b8': cmp(A, C), 'b8 vs b8 shuffled': cmp(C, E), 'b32 vs b1': cmp(A, ONE), 'b8 vs b1': cmp(C, ONE) }, top10Overlap: { b32: overlap(A), b32shuffled: overlap(B), b8: overlap(C) }, mixedWithOldB32: { b1: mixed(ONE), b8: mixed(C), b32shuffled: mixed(B) }, msPerText: { b32: +(A.ms / n).toFixed(1), b8: +(C.ms / n).toFixed(1), b1: +(ONE.ms / n).toFixed(1) }, longestCallMs: { b32: Math.round(A.max), b8: Math.round(C.max), b1: Math.round(ONE.max) } }));
