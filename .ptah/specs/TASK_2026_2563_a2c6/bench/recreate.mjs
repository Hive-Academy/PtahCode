import { homedir, loadavg } from 'node:os';
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { env, pipeline } from '@huggingface/transformers';
import { setTimeout as sleep } from 'node:timers/promises';
import { appendFileSync } from 'node:fs';

env.allowRemoteModels = false;
env.cacheDir = homedir() + '/.ptah/models';
env.localModelPath = env.cacheDir + '/';
env.useFSCache = false;
const { InferenceSession } = createRequire(import.meta.url)('onnxruntime-node');
const original = InferenceSession.create;
let observed;
InferenceSession.create = function (input, options) {
  observed = structuredClone(options);
  return original.call(this, input, options);
};
const threads = () => readdirSync('/proc/self/task').length;
let pipe;
for (const t of [4, 2, 4, 2, 4, 2, 4]) {
  const date = new Date().toISOString(),
    avg = loadavg();
  const tick = performance.now();
  if (pipe) await pipe.dispose();
  const start = performance.now(),
    before = threads();
  observed = null;
  pipe = await pipeline(
    'feature-extraction',
    'Alibaba-NLP/gte-modernbert-base',
    {
      dtype: 'q8',
      local_files_only: true,
      session_options: {
        intraOpNumThreads: t,
        interOpNumThreads: 1,
        enableCpuMemArena: true,
        enableMemPattern: true,
        extra: { session: { intra_op: { allow_spinning: '0' } } },
      },
    },
  );
  const load = performance.now() - start;
  const row = {
    date,
    avg,
    t,
    before,
    after: threads(),
    dispose: start - tick,
    load,
    observed,
  };
  console.log(t, load.toFixed(1), row.after, !!observed);
  appendFileSync(
    new URL('recreate.jsonl', import.meta.url),
    JSON.stringify(row) + '\n',
  );
  await pipe(['probe'], { pooling: 'cls', normalize: true });
  await sleep(200);
}
await pipe.dispose();
