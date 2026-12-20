// Runs one bundled embedder worker in an Electron utility process and measures it.
// electron --user-data-dir=<tmp> worker-in-electron.cjs <worker.mjs> <modelCache> <textRoot>
const { app, utilityProcess } = require('electron');
const { readFileSync, readdirSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const [worker, cache, root] = process.argv.slice(-3);
app.disableHardwareAcceleration();
app.on('window-all-closed', () => undefined);
app.whenReady().then(async () => {
  const texts = [];
  for (const f of readdirSync(root).filter((n) => n.endsWith('.ts')).sort()) {
    const s = readFileSync(path.join(root, f), 'utf8');
    for (let i = 0; i + 800 < s.length && texts.length < 320; i += 800) texts.push(s.slice(i, i + 800));
  }
  const child = utilityProcess.fork(worker, [], { stdio: 'inherit' });
  const pending = new Map();
  let id = 0;
  child.on('message', (m) => { if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
  const call = (msg) => new Promise((res, rej) => {
    const n = ++id;
    pending.set(n, (m) => (m.ok ? res(m) : rej(new Error(m.error))));
    child.postMessage({ id: n, ...msg });
  });
  await new Promise((r) => child.once('spawn', r));
  const cpus = os.availableParallelism();
  child.postMessage({ type: 'init', modelCacheDir: cache, intraOpThreads: Math.max(1, Math.min(4, Math.floor(cpus / 4))), lowerProcessPriority: true });
  const search = async () => { const t = performance.now(); await call({ type: 'embed', interactive: true, texts: ['where is the re-embed lease released'] }); return performance.now() - t; };
  await search();
  const stat = (p) => { const s = readFileSync(p, 'utf8'); return s.slice(s.lastIndexOf(')') + 2).split(' '); };
  const cpu = () => { const f = stat(`/proc/${child.pid}/stat`); return (Number(f[11]) + Number(f[12])) / 100; };
  const nices = {};
  for (const t of readdirSync(`/proc/${child.pid}/task`)) { const n = stat(`/proc/${child.pid}/task/${t}/stat`)[16]; nices[n] = (nices[n] || 0) + 1; }
  const idle = []; for (let i = 0; i < 10; i++) idle.push(await search());
  const c0 = cpu(), t0 = performance.now();
  let busy = true; const lat = [];
  const searches = (async () => { while (busy) { await new Promise((r) => setTimeout(r, 1000)); if (busy) lat.push(await search()); } })();
  for (let i = 0; i < texts.length; i += 32) await call({ type: 'embed', interactive: false, texts: texts.slice(i, i + 32) });
  busy = false; const sec = (performance.now() - t0) / 1000, used = cpu() - c0; await searches;
  const med = (a) => Math.round([...a].sort((x, y) => x - y)[a.length >> 1] ?? 0);
  const rss = /VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${child.pid}/status`, 'utf8'))[1] / 1024;
  console.log(JSON.stringify({ worker: path.basename(worker), cpus, texts: texts.length, threadsByNice: nices, seconds: +sec.toFixed(1), textsPerSec: +(texts.length / sec).toFixed(1), cpuSeconds: +used.toFixed(1), avgCores: +(used / sec).toFixed(1), searchIdleMs: med(idle), searchBusyMs: med(lat), searchBusyMaxMs: Math.round(Math.max(0, ...lat)), searches: lat.length, peakRssMiB: Math.round(rss) }));
  child.kill(); app.exit(0);
}).catch((e) => { console.error(e); app.exit(1); });
