import fs from 'node:fs'; import cp from 'node:child_process';
const t = performance.now();
const out = { node: process.version, electron: process.versions.electron, envKeys: Object.keys(process.env).sort() };
try {
  const pi = await import('@earendil-works/pi-coding-agent');
  const mr = await pi.ModelRuntime.create({ authPath: '/tmp/pi-poc.qcHg9v/up/home/auth.json', modelsPath: '/tmp/pi-poc.qcHg9v/up/home/models.json' });
  mr.registerProvider('x', { baseUrl: 'http://127.0.0.1:9/v1', api: 'openai-completions', apiKey: 'marker', models: [{ id: 'm', name: 'm', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8000, maxTokens: 500 }] });
  const sm = pi.SettingsManager.inMemory({});
  const rl = new pi.DefaultResourceLoader({ cwd: '/tmp/pi-poc.qcHg9v/ws', agentDir: '/tmp/pi-poc.qcHg9v/up/home', settingsManager: sm, noExtensions: true, noSkills: true, noContextFiles: true, systemPrompt: 'x' });
  await rl.reload();
  const { session } = await pi.createAgentSession({ cwd: '/tmp/pi-poc.qcHg9v/ws', agentDir: '/tmp/pi-poc.qcHg9v/up/home', model: mr.getModel('x', 'm'), modelRuntime: mr, settingsManager: sm, resourceLoader: rl, sessionManager: pi.SessionManager.inMemory('/tmp/pi-poc.qcHg9v/ws') });
  out.tools = session.getActiveToolNames(); session.dispose(); out.ok = true;
} catch (e) { out.ok = false; out.error = String(e).slice(0, 300); }
const probe = f => { try { f(); return 'allowed'; } catch (e) { return e.code ?? String(e); } };
out.readOutside = probe(() => fs.readFileSync('/etc/hostname')); out.spawn = probe(() => { const r = cp.spawnSync('/bin/true'); if (r.error) throw r.error; });
out.loadMs = Math.round(performance.now() - t); out.rssMb = Math.round(process.memoryUsage().rss / 1e6);
process.parentPort.postMessage(out);
