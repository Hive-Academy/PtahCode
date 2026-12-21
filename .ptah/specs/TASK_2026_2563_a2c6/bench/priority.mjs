// Does a lower priority set by the worker itself, before the session loads, reach the ORT pool threads (Linux)?
import { homedir, setPriority, constants } from 'node:os';
import { readdirSync, readFileSync } from 'node:fs';
import { env, pipeline } from '@huggingface/transformers';
env.allowRemoteModels = false; env.cacheDir = homedir() + '/.ptah/models'; env.localModelPath = env.cacheDir + '/';
const nice = () => Object.entries(readdirSync('/proc/self/task').reduce((a, t) => { const n = readFileSync(`/proc/self/task/${t}/stat`, 'utf8').split(') ')[1].split(' ')[16]; a[n] = (a[n] ?? 0) + 1; return a; }, {}));
const load = () => pipeline('feature-extraction', 'Alibaba-NLP/gte-modernbert-base', { dtype: 'q8', local_files_only: true, session_options: { intraOpNumThreads: 4, interOpNumThreads: 1, extra: { session: { intra_op: { allow_spinning: '0' } } } } });
const mode = process.argv[2];
if (mode === 'before') setPriority(constants.priority.PRIORITY_BELOW_NORMAL);
const p = await load(); await p(['const a = 1;'], { pooling: 'cls', normalize: true });
if (mode === 'after') setPriority(constants.priority.PRIORITY_BELOW_NORMAL);
console.log(mode, 'nice -> thread count', JSON.stringify(nice()));
await p.dispose();
