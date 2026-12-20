// Does batch 8 change vectors more than a different neighbor order at batch 32 does?
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { env, pipeline } from '@huggingface/transformers';
const cache = homedir() + '/.ptah/models';
env.allowRemoteModels = false; env.cacheDir = cache; env.localModelPath = cache + '/';
const db = new DatabaseSync(process.argv[2], { readOnly: true });
const texts = db.prepare('SELECT text FROM code_symbols GROUP BY text_hash ORDER BY text_hash LIMIT 512').all().map((r) => r.text);
const pipe = await pipeline('feature-extraction', 'Alibaba-NLP/gte-modernbert-base', { dtype: 'q8', local_files_only: true, session_options: { intraOpNumThreads: 4, interOpNumThreads: 1, extra: { session: { intra_op: { allow_spinning: '0' } } } } });
const ids = texts.map((_, i) => i);
let seed = 7; const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const shuffle = () => ids.map((i) => [rnd(), i]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
const run = async (order, b) => { const out = []; const t = performance.now(); for (let i = 0; i < order.length; i += b) { const c = order.slice(i, i + b); const v = (await pipe(c.map((j) => texts[j]), { pooling: 'cls', normalize: true })).tolist(); c.forEach((j, k) => (out[j] = v[k])); } return { out, ms: performance.now() - t }; };
const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
const A = await run(ids, 32), B = await run(shuffle(), 32), C = await run(ids, 8), E = await run(shuffle(), 8), ONE = await run(ids, 1);
const cmp = (x, y) => { const c = ids.map((i) => dot(x.out[i], y.out[i])).sort((a, b) => a - b); return { min: +c[0].toFixed(4), p5: +c[25].toFixed(4), median: +c[256].toFixed(4) }; };
// Search uses batch-1 query vectors: overlap of the top 10 with an all-batch-1 index.
const top = (q, X) => ids.filter((i) => i !== q).map((i) => [dot(ONE.out[q], X.out[i]), i]).sort((a, b) => b[0] - a[0]).slice(0, 10).map((x) => x[1]);
const overlap = (X) => +(ids.reduce((s, q) => { const t = new Set(top(q, ONE)); return s + top(q, X).filter((i) => t.has(i)).length; }, 0) / 5120).toFixed(3);
const mix = { out: ids.map((i) => (i % 2 ? A : C).out[i]) };
console.log(JSON.stringify({ texts: texts.length, 'b32 vs b32 shuffled': cmp(A, B), 'b32 vs b8': cmp(A, C), 'b8 vs b8 shuffled': cmp(C, E), 'b32 vs b1': cmp(A, ONE), 'b8 vs b1': cmp(C, ONE), top10: { b32: overlap(A), b32shuffled: overlap(B), b8: overlap(C), halfB8halfB32: overlap(mix) }, textsPerSec: { b32: Math.round(512e3 / A.ms), b8: Math.round(512e3 / C.ms), b1: Math.round(512e3 / ONE.ms) } }, null, 1));
