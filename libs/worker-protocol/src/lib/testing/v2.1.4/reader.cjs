const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { files } = require('./sources.json');
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file);
  if (!Object.hasOwn(files, file))
    throw new Error('Missing release source: ' + file);
  const exports = {};
  cache.set(file, exports);
  const code = ts.transpileModule(files[file], {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const run = vm.compileFunction(code, ['require', 'exports'], {
    filename: file,
  });
  run((name) => {
    if (name === 'zod') return require('zod');
    return load(path.posix.join(path.posix.dirname(file), name + '.ts'));
  }, exports);
  return exports;
}
const root = 'libs/worker-protocol/src/lib/';
load(root + 'client/worker-client.ts');
const frames = load(root + 'frames.ts');
const methods = load(root + 'methods.ts');
const version = load(root + 'version.ts');
const reducer = load(root + 'client/session-event-reducer.ts');
function replay(log) {
  const [header, ...rows] = log;
  let step = reducer.reduceSessionEvent(
    reducer.initialSessionEventState(header.sessionId),
    { kind: 'connected' },
  );
  step = reducer.reduceSessionEvent(step.state, {
    kind: 'attach-succeeded',
    token: step.attach.token,
    result: {
      mode: 'log',
      epoch: header.epoch,
      fromSeq: 0,
      headSeq: rows.length,
    },
  });
  for (const row of rows) {
    const parsed = frame({
      v: 1,
      kind: 'evt',
      sessionId: header.sessionId,
      epoch: header.epoch,
      seq: row.s,
      ts: row.ts,
      type: row.t,
      payload: row.p,
    });
    if (!parsed.ok) return parsed;
    step = reducer.reduceSessionEvent(step.state, {
      kind: 'event',
      frame: parsed.frame,
    });
  }
  return {
    ok: step.state.last === rows.length,
    cursor: { epoch: step.state.epoch, afterSeq: step.state.last },
    view: reducer.sessionView(step.state),
  };
}
function frame(value) {
  return frames.parseWorkerFrame(JSON.stringify(value));
}
function read(input) {
  if (Array.isArray(input)) return replay(input);
  if (input.method === 'hello') {
    const req = frames.parseClientFrame(
      JSON.stringify(input),
      frames.WORKER_LIMITS.maxPayloadPreAuthBytes,
    );
    if (!req.ok) return req;
    const parsed = methods.WORKER_METHOD_SCHEMAS.hello.params.safeParse(
      req.frame.params,
    );
    return parsed.success
      ? version.negotiateProtocol(
          version.SUPPORTED_PROTOCOL_RANGE,
          parsed.data.protocol,
        )
      : { ok: false, code: 'INVALID_PARAMS' };
  }
  return frame(input);
}
if (require.main === module) {
  const input = JSON.parse(fs.readFileSync(process.argv[2] ?? 0, 'utf8'));
  process.stdout.write(JSON.stringify(read(input)) + '\n');
}
module.exports = { read };
