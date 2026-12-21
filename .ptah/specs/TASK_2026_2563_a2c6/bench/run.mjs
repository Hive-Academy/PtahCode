import { fork } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { homedir, loadavg } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(import.meta.url);
const cache = homedir() + '/.ptah/models';
const model = 'Alibaba-NLP/gte-modernbert-base';
const sorted = (a) => a.sort((x, y) => x - y);
const quant = (a, q) => a[Math.ceil(q * a.length) - 1];
function corpus() {
  const db = new DatabaseSync(
    'file:' + homedir() + '/.ptah/state/ptah.sqlite?mode=ro',
    { readOnly: true },
  );
  try {
    db.exec('PRAGMA temp_store=MEMORY');
    return db
      .prepare(
        `SELECT text FROM code_symbols WHERE length(text)>0 AND text_hash IS NOT NULL
 GROUP BY text_hash ORDER BY text_hash LIMIT 256`,
      )
      .all()
      .map((x) => x.text);
  } finally {
    db.close();
  }
}
function busy() {
  const times = readFileSync('/proc/stat', 'utf8')
    .split('\n')[0]
    .trim()
    .split(/\s+/)
    .slice(1)
    .map(Number);
  return [0, 1, 2, 5, 6, 7].reduce((sum, i) => sum + times[i], 0) / 100;
}
const threads = () => readdirSync('/proc/self/task').length;
const cpu = () => {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1e6;
};
async function trial({ texts, t, b, spin, arena, sort }) {
  const { env, pipeline } = await import('@huggingface/transformers');
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.cacheDir = cache;
  env.localModelPath = cache + '/';
  env.useFSCache = false;
  const opts = t
    ? {
        intraOpNumThreads: t,
        interOpNumThreads: 1,
        enableCpuMemArena: arena,
        enableMemPattern: true,
        extra: { session: { intra_op: { allow_spinning: String(spin) } } },
      }
    : {};
  const order = texts.map((_, i) => i);
  if (sort) order.sort((i, j) => texts[i].length - texts[j].length);
  const before = threads();
  const start = performance.now();
  const pipe = await pipeline('feature-extraction', model, {
    dtype: 'q8',
    local_files_only: true,
    session_options: opts,
  });
  const load = performance.now() - start;
  const extract = async (ids) =>
    (
      await pipe(
        ids.map((i) => texts[i]),
        { pooling: 'cls', normalize: true },
      )
    ).tolist();
  await extract(order.slice(0, b));
  await sleep(250);
  const after = threads();
  const vectors = [],
    lat = [];
  const host = busy(),
    base = cpu(),
    begin = performance.now();
  for (let i = 0; i < order.length; i += b) {
    const ids = order.slice(i, i + b);
    const tick = performance.now();
    const out = await extract(ids);
    lat.push(performance.now() - tick);
    ids.forEach((id, j) => (vectors[id] = out[j]));
  }
  const seconds = (performance.now() - begin) / 1000,
    used = cpu() - base;
  const other = (busy() - host - used) / seconds;
  const idle = cpu();
  await sleep(200);
  const tail = cpu() - idle;
  sorted(lat);
  const metrics = {
    before,
    after,
    load,
    rate: texts.length / seconds,
    cost: used / texts.length,
    p50: quant(lat, 0.5),
    p95: quant(lat, 0.95),
    rss: process.resourceUsage().maxRSS / 1024,
    other,
    tail,
  };
  await pipe.dispose();
  return { metrics, vectors };
}
function cosine(a, b) {
  let dot = 0,
    x = 0,
    y = 0;
  if (a.length !== 768 || b.length !== 768) throw Error('unexpected width');
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    x += a[i] ** 2;
    y += b[i] ** 2;
  }
  const c = dot / Math.sqrt(x * y);
  if (!Number.isFinite(c)) throw Error('invalid vector');
  return c;
}
async function main() {
  const texts = corpus();
  if (texts.length !== 256) throw Error('incomplete sample');
  const lengths = sorted(texts.map((x) => x.length));
  console.log(
    'lengths',
    lengths[0],
    quant(lengths, 0.5),
    quant(lengths, 0.95),
    lengths.at(-1),
  );
  const base = { t: 4, b: 32, spin: 1, arena: true, sort: false };
  const cases = [
    {},
    { t: 1 },
    { t: 2 },
    { t: 6 },
    { t: 8 },
    { t: 12 },
    { t: 0 },
    { b: 1 },
    { b: 8 },
    { spin: 0 },
    { arena: false },
    { sort: true },
  ];
  let ref;
  for (let round = 1; round <= 3; round++) {
    for (const index of round === 1
      ? [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
      : round === 2
        ? [11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0]
        : [3, 10, 2, 7, 5, 9, 0, 6, 11, 4, 8, 1]) {
      const config = { ...base, ...cases[index] };
      const avg = loadavg(),
        date = new Date().toISOString();
      const child = fork(here, [], { serialization: 'advanced' });
      const result = new Promise((resolve, reject) => {
        child.once('message', resolve);
        child.once('exit', (code) => reject(Error('worker exited ' + code)));
      });
      const exit = once(child, 'exit');
      child.send({ ...config, texts });
      const { metrics, vectors } = await result;
      if ((await exit)[0] !== 0) throw Error('failed shutdown');
      ref ??= vectors;
      const cos = sorted(texts.map((_, i) => cosine(vectors[i], ref[i])));
      const row = {
        round,
        index,
        date,
        avg,
        ...config,
        ...metrics,
        min: cos[0],
        median: quant(cos, 0.5),
        fail: cos.filter((x) => x <= 0.9999).length,
      };
      appendFileSync(
        new URL('./runs.jsonl', import.meta.url),
        JSON.stringify(row) + '\n',
      );
      console.log(
        round,
        index,
        metrics.rate.toFixed(1),
        metrics.after,
        metrics.other.toFixed(1),
        row.min.toFixed(5),
      );
    }
  }
}
if (process.send) {
  const [data] = await once(process, 'message');
  const output = await trial(data);
  await new Promise((resolve, reject) =>
    process.send(output, (error) => (error ? reject(error) : resolve())),
  );
  process.disconnect();
} else await main();
