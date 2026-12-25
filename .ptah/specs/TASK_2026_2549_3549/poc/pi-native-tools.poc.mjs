import http from 'node:http';
import fs from 'node:fs';
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
const t0 = performance.now();
const cwd = process.cwd() + '/ws', agentDir = process.cwd() + '/agent';
// --- scripted OpenAI-compatible server
const call = (id, name, args) => ({ id, name, args });
const script = [
  [call('c1', 'ptah_grep', { pattern: 'answer' })],
  [call('c2', 'ptah_grep', { nope: 1 })],                                        // schema violation
  [call('c3', 'edit', { path: 'a.ts', edits: [{ oldText: '41', newText: '42' }] })], // allowed
  [call('c4', 'write', { path: 'denied.ts', content: 'x' })],                     // denied
  [call('c5', 'bash', { command: 'echo KEY=[$FAKE_KEY] TOKEN=[$PTAH_TOKEN]' })],
  [call('c6', 'ptah_agent_spawn', { task: 'review a.ts', cli: 'codex' })],
  'all done', 
  [call('c7', 'ptah_slow', {})],
];
const seen = [];
const srv = http.createServer((req, res) => {
  let b = ''; req.on('data', d => b += d).on('end', () => {
    const body = JSON.parse(b); seen.push({ auth: req.headers.authorization, body });
    const step = script[seen.length - 1] ?? 'fallback';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (delta, fin = null, usage) => res.write('data: ' + JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'fake', choices: [{ index: 0, delta, finish_reason: fin }], ...(usage && { usage }) }) + '\n\n');
    if (typeof step === 'string') { send({ role: 'assistant', content: step }); send({}, 'stop', { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 }); }
    else { send({ role: 'assistant', tool_calls: step.map((c, i) => ({ index: i, id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })) }); send({}, 'tool_calls', { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 }); }
    res.end('data: [DONE]\n\n');
  });
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
// --- host side: stands in for handleMCPRequest tools/call
const dispatched = [];
const dispatch = async (name, args, signal) => {
  dispatched.push(name);
  if (name === 'ptah_slow') return new Promise((_, rej) => signal.addEventListener('abort', () => rej(new Error('aborted by host'))));
  return { content: [{ type: 'text', text: `host ran ${name} ${JSON.stringify(args)}` }] };
};
const mcpDefs = [
  { name: 'ptah_grep', description: 'Search', inputSchema: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string' } }, required: ['pattern'], additionalProperties: false } },
  { name: 'ptah_agent_spawn', description: 'Spawn a CLI lane', inputSchema: { type: 'object', properties: { task: { type: 'string' }, cli: { type: 'string', enum: ['codex', 'grok'] } }, required: ['task'] } },
  { name: 'ptah_slow', description: 'slow', inputSchema: { type: 'object', properties: {} } },
];
const customTools = mcpDefs.map(d => ({ name: d.name, label: d.name, description: d.description, parameters: d.inputSchema,
  execute: async (_id, p, signal) => { const r = await dispatch(d.name, p, signal); return { content: r.content, details: {} }; } }));
const asked = [];
const gate = pi => pi.on('tool_call', async e => {
  asked.push(e.toolName); await new Promise(r => setTimeout(r, 5));
  if (e.toolName === 'write') return { block: true, reason: 'User denied' };
});
const modelRuntime = await ModelRuntime.create({ authPath: agentDir + '/auth.json', modelsPath: agentDir + '/models.json' });
modelRuntime.registerProvider('unsloth-local', { baseUrl: `http://127.0.0.1:${srv.address().port}/v1`, api: 'openai-completions', apiKey: 'sentinel-key',
  models: [{ id: 'fake', name: 'fake', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32000, maxTokens: 2048 }] });
const settingsManager = SettingsManager.inMemory({});
const resourceLoader = new DefaultResourceLoader({ cwd, agentDir, settingsManager, noExtensions: true, noSkills: true, noContextFiles: true, systemPrompt: 'You are Ptah.', extensionFactories: [gate] });
await resourceLoader.reload();
const { session } = await createAgentSession({ cwd, agentDir, model: modelRuntime.getModel('unsloth-local', 'fake'), thinkingLevel: 'off', modelRuntime, settingsManager, resourceLoader, customTools, sessionManager: SessionManager.inMemory(cwd) });
await session.bindExtensions?.({});
const ev = {}; const results = [];
session.subscribe(e => { ev[e.type] = (ev[e.type] ?? 0) + 1; if (e.type === 'tool_execution_end') results.push([e.toolName, e.isError, JSON.stringify(e.result?.content)?.slice(0, 160)]); });
const ready = performance.now() - t0;
await session.prompt('go');
const p = session.prompt('slow'); setTimeout(() => session.abort(), 300); const ta = performance.now(); await p.catch(e => console.log('abort rejected', e.message));
console.log(JSON.stringify({ node: process.version, electron: process.versions.electron, readyMs: Math.round(ready), abortMs: Math.round(performance.now() - ta), tools: seen[0].body.tools.map(t => t.function.name), system: seen[0].body.messages[0].content.slice(0, 200), auth: seen[0].auth, dispatched, asked, ev, results, file: fs.readFileSync(cwd + '/a.ts', 'utf8'), deniedExists: fs.existsSync(cwd + '/denied.ts'), last: session.getLastAssistantText?.(), rssMb: Math.round(process.memoryUsage().rss / 1e6), agentFiles: fs.readdirSync(agentDir) }, null, 1));
session.dispose(); srv.close();
