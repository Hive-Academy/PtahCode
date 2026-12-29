/**
 * Source text of the execution process of `execute_code`.
 *
 * The host starts the current executable as a plain Node process
 * (`--permission`: no file system, no child process, no native addon) and
 * hands this text to `-e`. The process has two parts:
 *
 * - the main thread reads the pipes, relays frames and ends the process.
 *   It never runs agent code, so it can always notice a closed pipe or a
 *   missed deadline, even while the agent code loops;
 * - a worker thread holds the `vm` context in which the agent code runs.
 *   The `ptah` mirror, the timers and `console` inside that context are
 *   built from text frames only (see `sandbox-wire.ts`).
 *
 * The text is kept compact: it travels on the command line, and Windows
 * limits a command line to 32 K characters (a spec guards the size).
 * It must not contain a template-literal marker or a backtick.
 */

/** Heap of the worker that runs agent code, in MB. */
export const WORKER_HEAP_MB = 192;
/**
 * Largest resident memory of the whole process, in MB. The heap limits do not
 * cover buffers outside the V8 heap, so the main thread watches this value.
 */
export const PROCESS_RSS_MB = 768;
/**
 * Resident memory at which a guard thread ends the process without waiting
 * for any other thread. It also holds when the main thread is stuck writing
 * to a pipe that nobody reads.
 */
export const PROCESS_HARD_RSS_MB = 1024;
/** Longest wait for the host to read the last frame, in ms. */
export const LAST_FRAME_WAIT_MS = 20_000;
/** Extra lifetime the process allows itself after the run deadline, in ms. */
export const PROCESS_GRACE_MS = 5000;

/**
 * Runs inside the `vm` context. Receives, as closure arguments the code
 * cannot name: `bridge` (text in, promise of text out), `logConsole`,
 * `hostTimers`, `done` (text out) and `shapeJson` (description of the API).
 */
export const SANDBOX_BOOTSTRAP = `(function (bridge, logConsole, hostTimers, done, shapeJson) {
  'use strict';
  var AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  var _stringify = JSON.stringify;
  var _parse = JSON.parse;
  var _join = Array.prototype.join;
  var _slice = Array.prototype.slice;
  var _keys = Object.keys;
  var _String = String;
  var _Error = Error;
  var _toString = Object.prototype.toString;
  var _tag = Symbol.toStringTag;
  var _create = Object.create;
  var _isErrorBrand = typeof Error.isError === 'function' ? Error.isError : undefined;
  var shape = _parse(shapeJson);

  function inContext(cb) { return function () { cb(); }; }

  // A call into a host function can fail with an error of the HOST realm. This
  // happens when the stack is full at the moment of the call: V8 makes the
  // error in the realm of the function that it tries to enter. Such an error
  // would lead to the host process object. Every call goes through a catch
  // clause, and only the text of the failure is used to make a new error
  // inside the context. The host error is never handed to the code.
  var _RangeError = RangeError;
  function hostFailure(failure) {
    var message;
    try { message = _String(failure && failure.message); } catch (e) { message = 'The host call failed'; }
    return message === 'Maximum call stack size exceeded' ? new _RangeError(message) : new _Error(message);
  }
  function setTimeoutCtx(cb, ms) {
    try { return hostTimers.setTimeout(inContext(cb), ms); } catch (e) { throw hostFailure(e); }
  }
  function clearTimeoutCtx(id) {
    try { hostTimers.clearTimeout(id); } catch (e) { throw hostFailure(e); }
  }
  function setIntervalCtx(cb, ms) {
    try { return hostTimers.setInterval(inContext(cb), ms); } catch (e) { throw hostFailure(e); }
  }
  function clearIntervalCtx(id) {
    try { hostTimers.clearInterval(id); } catch (e) { throw hostFailure(e); }
  }
  function queueMicrotaskCtx(cb) {
    try { hostTimers.queueMicrotask(inContext(cb)); } catch (e) { throw hostFailure(e); }
  }
  function log(level, args) {
    try { logConsole(level, argsToText(args)); } catch (e) { throw hostFailure(e); }
  }

  function argsToText(args) {
    try {
      var text = _join.call(args, ' ');
      return typeof text === 'string' ? text : '';
    } catch (e) { return ''; }
  }
  var console = {
    log: function () { log('log', arguments); },
    info: function () { log('info', arguments); },
    warn: function () { log('warn', arguments); },
    error: function () { log('error', arguments); },
    debug: function () { log('debug', arguments); },
  };

  function requireStub(moduleName) {
    throw new Error(
      "require('" + _String(moduleName) + "') is not available in the Ptah sandbox. " +
      'Use ptah.* APIs instead. For example: ptah.files.read(path), ' +
      'ptah.search.findFiles(pattern), ptah.workspace.analyze()'
    );
  }

  // A namespace that could not start: every member reports that failure.
  function buildUnavailable(path) {
    var report = makeMethod(path + '.unavailable');
    return new Proxy({ unavailable: report }, {
      get: function (target, prop) {
        if (typeof prop === 'symbol' || prop === 'then' || prop === 'help' || prop === 'toJSON') return undefined;
        return report;
      },
    });
  }

  function build(node, prefix) {
    var base = {};
    var keys = _keys(node);
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      var path = prefix ? prefix + '.' + key : key;
      if (node[key] === 1) {
        base[key] = makeMethod(path);
      } else if (node[key] === 2) {
        base[key] = buildUnavailable(path);
      } else {
        base[key] = build(node[key], path);
      }
    }
    return new Proxy(base, {
      get: function (target, prop) {
        if (typeof prop === 'symbol' || prop === 'then' || prop === 'help' || prop in target) {
          return target[prop];
        }
        var available = _keys(target).join(', ');
        if (!prefix) {
          throw new TypeError(
            '"ptah.' + _String(prop) + '" namespace does not exist. Available namespaces: ' + available
          );
        }
        throw new TypeError(
          '"ptah.' + prefix + '.' + _String(prop) + '" is not available. ' +
          'Available on ptah.' + prefix + ': ' + available
        );
      },
    });
  }

  // An Error has no own enumerable fields, so JSON would turn it into {}.
  // It becomes a plain object with its name and message instead. The check
  // uses the internal class of the value. A value that has a toStringTag
  // property can fake that class, so it never counts as an Error.
  function isError(value) {
    try {
      if (_isErrorBrand) return _isErrorBrand(value) === true;
      if (value === null || typeof value !== 'object') return false;
      if (_tag in value) return false;
      return _toString.call(value) === '[object Error]';
    } catch (e) { return false; }
  }
  function errorData(value) {
    var name, message;
    try { name = value.name; } catch (e) {}
    try { message = value.message; } catch (e) {}
    return {
      name: typeof name === 'string' ? name : 'Error',
      message: typeof message === 'string' ? message : '',
    };
  }
  function replacer(key, value) {
    if (isError(value)) return errorData(value);
    return value;
  }
  function unsendable(path, index) {
    return new _Error(
      'Argument ' + index + ' of ptah.' + path + ' cannot be sent: it could not be converted to JSON ' +
      '(for example a function, a symbol, a BigInt, a circular reference or a conversion method that failed)'
    );
  }
  // A function, a symbol or a BigInt cannot be sent.
  function argReplacer(key, value) {
    var type = typeof value;
    if (type === 'function' || type === 'symbol' || type === 'bigint') {
      throw new _Error('a ' + type + ' value cannot be sent');
    }
    return replacer(key, value);
  }
  function encodeArgs(path, args) {
    var holes = [];
    var parts = [];
    for (var i = 0; i < args.length; i++) {
      var arg = args[i];
      if (arg === undefined) {
        holes.push(i);
        parts.push('null');
        continue;
      }
      // Each argument is serialized alone, under its own position as key, so
      // toJSON gets the true key and runs once. The holder has no prototype.
      var holder = _create(null);
      holder[i] = arg;
      var text;
      try { text = _stringify(holder, argReplacer); } catch (e) { text = undefined; }
      var prefix = '{"' + i + '":';
      // The text is just {} when the value has no JSON form (a toJSON that
      // gives nothing). It would arrive as null and hide a default parameter.
      if (typeof text !== 'string' || text.length <= prefix.length + 1 ||
          text.slice(0, prefix.length) !== prefix) {
        throw unsendable(path, i);
      }
      parts.push(text.slice(prefix.length, text.length - 1));
    }
    // The count and the positions of undefined values are fields of the
    // envelope. The values of the code can never write these fields.
    return '{"n":' + args.length + ',"u":' + _stringify(holes) + ',"a":[' + _join.call(parts, ',') + ']}';
  }

  function makeMethod(path) {
    return async function () {
      var argsJson = encodeArgs(path, _slice.call(arguments));
      var reply;
      try { reply = await bridge(path, argsJson); } catch (e) { throw hostFailure(e); }
      var envelope = _parse(reply);
      if (!envelope.ok) {
        var error = new _Error(envelope.error);
        if (typeof envelope.code === 'string') error.code = envelope.code;
        throw error;
      }
      if (envelope.undef === true) return undefined;
      return envelope.value;
    };
  }

  var FALLBACK_OUTCOME = _stringify({ k: 'e', m: 'The result could not be sent' });

  function pack(value) {
    try {
      if (value === undefined) return _stringify({ k: 'u' });
      if (typeof value === 'string') return _stringify({ k: 's', v: value });
      if (typeof value === 'bigint') return _stringify({ k: 't', v: _String(value) });
      var json;
      try { json = _stringify(value, replacer); } catch (e) { json = undefined; }
      if (typeof json === 'string') return _stringify({ k: 'j', v: json });
      if (value !== null && typeof value === 'object') {
        return _stringify({
          k: 'e',
          m: 'The result cannot be converted to JSON (for example a BigInt, a circular reference or a conversion method that failed)',
        });
      }
      var text;
      try { text = _String(value); } catch (e) { text = undefined; }
      return _stringify({ k: 't', v: typeof text === 'string' ? text : '[unprintable value]' });
    } catch (e) {
      return FALLBACK_OUTCOME;
    }
  }

  function packError(thrown) {
    var message, code, name;
    try {
      if (thrown !== null && (typeof thrown === 'object' || typeof thrown === 'function')) {
        message = thrown.message; code = thrown.code; name = thrown.name;
      } else {
        message = thrown;
      }
    } catch (e) { message = undefined; }
    if (typeof message !== 'string') message = 'Unknown error';
    var out = { k: 'e', m: message.slice(0, 65536) };
    if (typeof code === 'string') out.c = code.slice(0, 100);
    if (typeof name === 'string') out.n = name.slice(0, 64);
    return _stringify(out);
  }

  var ptah = build(shape, '');
  var STRICT_PREFIX = "'use strict';" + String.fromCharCode(10);

  return function run(src) {
    (async function () {
      var outcome;
      try {
        var fn = new AsyncFunction(
          'ptah', 'console', 'require',
          'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask',
          STRICT_PREFIX + src
        );
        var value = await fn(
          ptah, console, requireStub,
          setTimeoutCtx, clearTimeoutCtx, setIntervalCtx, clearIntervalCtx, queueMicrotaskCtx
        );
        outcome = pack(value);
      } catch (thrown) {
        try { outcome = packError(thrown); } catch (e) { outcome = FALLBACK_OUTCOME; }
      }
      // A run always ends with a result or an error: when the host call
      // fails, the fixed error is sent instead.
      try { done(outcome); } catch (e) { try { done(FALLBACK_OUTCOME); } catch (e2) {} }
    })();
  };
})`;

/**
 * The part of the worker that sets the limits of the code: no
 * process kill function, no parent process id and no network. A spec runs
 * this text in a plain process to check each limit. Needs `wt` (the
 * `worker_threads` module) in scope.
 */
const WORKER_LOCK_SOURCE = String.raw`
// Names of the limits that could not be set. The worker refuses to run the
// code when the list is not empty.
var lockFailures = [];
function disarm(p) {
  ['kill', '_kill', '_debugProcess', '_debugEnd'].forEach(function (k) {
    try { p[k] = undefined; } catch (e) {}
    if (p[k] !== undefined) lockFailures.push('process.' + k);
  });
}
disarm(process);
try { Object.defineProperty(process, 'ppid', { value: 0, configurable: false }); } catch (e) {}
var ppidDescriptor = Object.getOwnPropertyDescriptor(process, 'ppid');
if (!ppidDescriptor || ppidDescriptor.value !== 0 || ppidDescriptor.configurable) lockFailures.push('process.ppid');
process.on('unhandledRejection', function () {});
process.on('uncaughtException', function () {});
function unavailable() {
  throw new Error('This operation is not available in the Ptah sandbox');
}
function seal(target, names) {
  names.forEach(function (name) {
    try {
      Object.defineProperty(target, name, { value: unavailable, writable: false, configurable: false });
    } catch (e) {}
    var d = Object.getOwnPropertyDescriptor(target, name);
    if (!d || d.value !== unavailable || d.writable || d.configurable) lockFailures.push(name);
  });
}
(function lockHost() {
  var net = require('node:net');
  seal(net.Socket.prototype, ['connect']);
  seal(net.Server.prototype, ['listen']);
  seal(net, ['connect', 'createConnection', 'createServer']);
  var dgram = require('node:dgram');
  seal(dgram.Socket.prototype, ['bind', 'connect', 'send']);
  seal(dgram, ['createSocket']);
  // Every function of the name-resolution modules is sealed, not a list of
  // names: a name that is missing from a list stays open (resolveMx, reverse,
  // setServers, a resolver class and so on).
  function sealAll(target) {
    Object.getOwnPropertyNames(target).forEach(function (name) {
      var descriptor = Object.getOwnPropertyDescriptor(target, name);
      if (descriptor && typeof descriptor.value === 'function') seal(target, [name]);
    });
  }
  var dns = require('node:dns');
  sealAll(dns);
  sealAll(dns.promises);
  sealAll(require('node:dns/promises'));
  seal(require('node:http'), ['request', 'get', 'createServer']);
  seal(require('node:https'), ['request', 'get', 'createServer']);
  seal(require('node:tls'), ['connect', 'createServer']);
  seal(require('node:http2'), ['connect', 'createServer', 'createSecureServer']);
  seal(wt, ['Worker']);
  var os = require('node:os');
  seal(os, ['userInfo', 'homedir', 'hostname', 'networkInterfaces']);
  // Second layer: the agent code has no route to a host object, but the host
  // objects that exist in this thread must not offer a loader, a native
  // binding, a network client or host data, if a route is ever found.
  // A warning builds an error object and sets its name; after the freeze that
  // set would throw inside Node. The worker has no use for warnings.
  var noWarning = function () {};
  try {
    Object.defineProperty(process, 'emitWarning', { value: noWarning, writable: false, configurable: false });
  } catch (e) {}
  var warningDescriptor = Object.getOwnPropertyDescriptor(process, 'emitWarning');
  if (!warningDescriptor || warningDescriptor.value !== noWarning || warningDescriptor.writable || warningDescriptor.configurable) lockFailures.push('process.emitWarning');
  seal(process, [
    'getBuiltinModule', 'binding', '_linkedBinding', 'dlopen', 'mainModule',
    '_rawDebug',
  ]);
  if (process.report) seal(process.report, ['getReport', 'writeReport']);
  // Third layer: if an error of the host realm ever reaches the code (the
  // engine hands one out when a dynamic import() meets a full stack, because
  // Node itself fails before the callback of the import runs), the way from
  // that error to a new function or to the stack frames of the host is
  // closed. The code of the sandbox makes its functions in its own context.
  seal(Function.prototype, ['constructor']);
  seal(Object.getPrototypeOf(async function () {}), ['constructor']);
  seal(Object.getPrototypeOf(function* () {}), ['constructor']);
  seal(Object.getPrototypeOf(async function* () {}), ['constructor']);
  ['prepareStackTrace', 'captureStackTrace'].forEach(function (name) {
    try {
      Object.defineProperty(Error, name, { value: name === 'prepareStackTrace' ? undefined : unavailable, writable: false, configurable: false });
    } catch (e) {}
    var d = Object.getOwnPropertyDescriptor(Error, name);
    var expected = name === 'prepareStackTrace' ? undefined : unavailable;
    if (!d || !('value' in d) || d.value !== expected || d.writable || d.configurable) lockFailures.push('Error.' + name);
  });
  // A delete does not run the lazy getter that loads the client library.
  ['fetch', 'WebSocket', 'EventSource'].forEach(function (name) {
    try { delete globalThis[name]; } catch (e) {}
    if (name in globalThis) lockFailures.push(name);
  });
})();
`;

/**
 * Runs BEFORE the lock. The lock replaces some properties (for example the
 * `constructor` of a function prototype), so the built-in objects that have no
 * global name are collected first and frozen later by
 * {@link WORKER_FREEZE_SOURCE}. An object that cannot be collected is a
 * failure, not a silent skip.
 */
const WORKER_COLLECT_SOURCE = String.raw`
var collectFailures = [];
var hiddenIntrinsics = (function () {
  var list = [];
  function take(label, get) {
    try {
      var value = get();
      if (value === undefined || value === null) throw new Error('missing');
      list.push([label, value]);
    } catch (e) { collectFailures.push('collect:' + label); }
  }
  var proto = Object.getPrototypeOf;
  var arrayIterator = proto([][Symbol.iterator]());
  take('TypedArray', function () { return proto(Int8Array); });
  take('AsyncFunction', function () { return proto(async function () {}).constructor; });
  take('GeneratorFunction', function () { return proto(function* () {}).constructor; });
  take('AsyncGeneratorFunction', function () { return proto(async function* () {}).constructor; });
  take('GeneratorPrototype', function () { return proto(function* () {}).prototype; });
  take('AsyncGeneratorPrototype', function () { return proto(async function* () {}).prototype; });
  take('IteratorPrototype', function () { return proto(arrayIterator); });
  take('ArrayIterator', function () { return arrayIterator; });
  take('MapIterator', function () { return proto(new Map()[Symbol.iterator]()); });
  take('SetIterator', function () { return proto(new Set()[Symbol.iterator]()); });
  take('StringIterator', function () { return proto(''[Symbol.iterator]()); });
  take('RegExpStringIterator', function () { return proto(/x/[Symbol.matchAll]('x')); });
  take('AsyncIteratorPrototype', function () { return proto(proto(async function* () {}.prototype)); });
  ['caller', 'arguments'].forEach(function (name) {
    var d = Object.getOwnPropertyDescriptor(Function.prototype, name);
    take('Function.' + name + '.get', function () { return d.get; });
    take('Function.' + name + '.set', function () { return d.set; });
  });
  if (typeof Iterator === 'function') {
    take('IteratorHelper', function () { return proto([].values().map(function (x) { return x; })); });
    take('WrapForValidIterator', function () { return proto(Iterator.from({ next: function () { return { done: true }; } })); });
  }
  if (typeof Intl === 'object' && typeof Intl.Segmenter === 'function') {
    take('SegmentIterator', function () { return proto(new Intl.Segmenter().segment('a')[Symbol.iterator]()); });
  }
  return list;
})();
`;

/**
 * Freezes the built-in objects of the worker realm: every standard global of a
 * fresh context, with its prototype and the members of a namespace object, and
 * the objects collected by {@link WORKER_COLLECT_SOURCE}. An object of this
 * realm that reaches the code can then change nothing that is shared. A name
 * that does not freeze goes to `lockFailures`. Needs the collect and the lock
 * text before it: use {@link WORKER_PRELUDE_SOURCE}.
 */
const WORKER_FREEZE_SOURCE = String.raw`
(function freezeRealm() {
  var seen = new Set();
  function freezeOne(o, label) {
    if (o === null || (typeof o !== 'object' && typeof o !== 'function') || seen.has(o)) return;
    seen.add(o);
    try { Object.freeze(o); } catch (e) {}
    if (!Object.isFrozen(o)) lockFailures.push('freeze:' + label);
    if (typeof o === 'function') freezeOne(o.prototype, label + '.prototype');
  }
  collectFailures.forEach(function (name) { lockFailures.push(name); });
  var names = [];
  try {
    require('node:vm').runInNewContext('Object.getOwnPropertyNames(globalThis)').forEach(function (n) {
      if (n !== 'globalThis' && n !== 'console') names.push(n);
    });
  } catch (e) {}
  if (names.indexOf('Object') < 0 || names.indexOf('Map') < 0) lockFailures.push('freeze:list');
  names.forEach(function (n) {
    var value = globalThis[n];
    freezeOne(value, n);
    // The members of a namespace object (Intl, Temporal, WebAssembly, Math...).
    if (value !== null && typeof value === 'object') {
      Object.getOwnPropertyNames(value).forEach(function (m) {
        try { freezeOne(value[m], n + '.' + m); } catch (e) {}
      });
    }
  });
  hiddenIntrinsics.forEach(function (entry) { freezeOne(entry[1], entry[0]); });
})();
`;

/** The text that the worker runs first, in this exact order. Specs use it too. */
export const WORKER_PRELUDE_SOURCE =
  WORKER_COLLECT_SOURCE + WORKER_LOCK_SOURCE + WORKER_FREEZE_SOURCE;

/** Runs on the worker thread: builds the context and the host functions. */
const WORKER_BODY = String.raw`
var wt = require('node:worker_threads');
var vm = require('node:vm');
var parentPort = wt.parentPort;
var data = wt.workerData;
${WORKER_PRELUDE_SOURCE}var stringify = JSON.stringify;
if (lockFailures.length > 0) {
  // A limit is not in force: the code does not run.
  parentPort.postMessage('D\t' + stringify({ k: 'e', m: 'execute_code is unavailable: a limit of the execution process could not be set' }));
  process.exit(0);
}
var nextId = 1;
var pending = new Map();
var logged = 0;
function clean(text) {
  return typeof text === 'string' && text.indexOf('\n') < 0 && text.indexOf('\r') < 0;
}
function post(line) {
  try { parentPort.postMessage(line); } catch (e) {}
}
var REJECTED = stringify({ ok: false, error: 'The ptah call was rejected' });
function bridge(path, argsJson) {
  return new Promise(function (resolve) {
    if (typeof path !== 'string' || typeof argsJson !== 'string' ||
        !/^[A-Za-z0-9_$.]+$/.test(path) || !clean(argsJson)) {
      resolve(REJECTED);
      return;
    }
    var id = nextId++;
    pending.set(id, resolve);
    post('C\t' + id + '\t' + path + '\t' + argsJson);
  });
}
parentPort.on('message', function (line) {
  if (typeof line !== 'string' || line.charAt(0) !== 'R') return;
  var tab = line.indexOf('\t', 2);
  if (tab < 0) return;
  var resolve = pending.get(Number(line.slice(2, tab)));
  if (resolve) {
    pending.delete(Number(line.slice(2, tab)));
    resolve(line.slice(tab + 1));
  }
});
var LEVELS = { log: 1, info: 1, warn: 1, error: 1, debug: 1 };
function logConsole(level, text) {
  if (typeof level !== 'string' || LEVELS[level] !== 1 || typeof text !== 'string') return;
  if (++logged > 2000) return;
  post('L\t' + level + '\t' + stringify(text.slice(0, 8192)));
}
function done(text) {
  if (clean(text)) post('D\t' + text);
  else post('D\t' + stringify({ k: 'e', m: 'The result could not be sent' }));
}
var timerSeq = 1;
var timers = new Map();
function delay(ms) {
  var n = typeof ms === 'number' && isFinite(ms) ? ms : 0;
  return Math.max(0, Math.min(n, 30000));
}
var hostTimers = {
  setTimeout: function (cb, ms) {
    var id = timerSeq++;
    timers.set(id, setTimeout(function () {
      timers.delete(id);
      try { cb(); } catch (e) {}
    }, delay(ms)));
    return id;
  },
  clearTimeout: function (id) {
    var handle = timers.get(id);
    if (handle) { clearTimeout(handle); timers.delete(id); }
  },
  setInterval: function (cb, ms) {
    var id = timerSeq++;
    timers.set(id, setInterval(function () {
      try { cb(); } catch (e) {}
    }, Math.max(1, delay(ms))));
    return id;
  },
  clearInterval: function (id) {
    var handle = timers.get(id);
    if (handle) { clearInterval(handle); timers.delete(id); }
  },
  queueMicrotask: function (cb) {
    queueMicrotask(function () { try { cb(); } catch (e) {} });
  },
};
[bridge, logConsole, done, hostTimers.setTimeout, hostTimers.clearTimeout,
 hostTimers.setInterval, hostTimers.clearInterval, hostTimers.queueMicrotask]
  .forEach(function (f) { Object.setPrototypeOf(f, null); });
Object.setPrototypeOf(hostTimers, null);
var makeImportError;
function importModuleDynamically() {
  throw makeImportError('Dynamic import is not available in the Ptah sandbox');
}
var context = vm.createContext(Object.create(null), {
  codeGeneration: { strings: true, wasm: false },
  importModuleDynamically: importModuleDynamically,
});
// A dynamic import() that the code starts has no loader. Without a callback
// Node rejects it with an error of the HOST realm, and that error leads to the
// host process object. The callback throws an error that is made inside the
// context, so the rejection holds no host object.
makeImportError = vm.runInContext(
  '(function () { var _TypeError = TypeError; return function (message) { var e = new _TypeError(message); e.code = "ERR_SANDBOX_IMPORT"; return e; }; })()',
  context,
  { filename: 'ptah-sandbox-import.js' }
);
var makeRunner = vm.runInContext(BOOTSTRAP, context, {
  filename: 'ptah-sandbox-bootstrap.js',
  importModuleDynamically: importModuleDynamically,
});
makeRunner(bridge, logConsole, hostTimers, done, data.shape)(data.src);
`;

/** Source of the worker thread. */
export const SANDBOX_WORKER_SOURCE = `var BOOTSTRAP = ${JSON.stringify(
  SANDBOX_BOOTSTRAP,
)};${WORKER_BODY}`;

/**
 * Source of the guard thread. It runs trusted code only: it ends the
 * process when the resident memory passes the hard cap or the deadline
 * passes, with a kill that no other thread can delay.
 */
export const SANDBOX_GUARD_SOURCE = `var wt = require('node:worker_threads');
var kill = process._kill;
var limit = wt.workerData.limit;
var dueAt = performance.now() + wt.workerData.life;
function end() { try { kill.call(process, process.pid, 9); } catch (e) {} }
setInterval(function () {
  if (process.memoryUsage.rss() > limit || performance.now() > dueAt) end();
}, 20);`;

/** Source of the process main thread (the `-e` argument). */
export function buildSandboxMainSource(
  maxLineBytes: number = 64 * 1024 * 1024 + 4096,
): string {
  return (
    `var MAX_LINE = ${maxLineBytes};` +
    `var HEAP_MB = ${WORKER_HEAP_MB};` +
    `var RSS_BYTES = ${PROCESS_RSS_MB * 1024 * 1024};` +
    `var HARD_RSS_BYTES = ${PROCESS_HARD_RSS_MB * 1024 * 1024};` +
    `var LAST_FRAME_WAIT = ${LAST_FRAME_WAIT_MS};` +
    `var GUARD_SOURCE = ${JSON.stringify(SANDBOX_GUARD_SOURCE)};` +
    `var GRACE_MS = ${PROCESS_GRACE_MS};` +
    `var WORKER_SOURCE = ${JSON.stringify(SANDBOX_WORKER_SOURCE)};` +
    MAIN_BODY
  );
}

const MAIN_BODY = String.raw`
var wt = require('node:worker_threads');
var killSelf = process._kill;
['kill', '_kill', '_debugProcess', '_debugEnd'].forEach(function (k) {
  try { process[k] = undefined; } catch (e) {}
});
// process.exit waits for a native call of the worker to return, so the
// process ends itself with a kill that nothing in the worker can delay.
function die() {
  try { killSelf.call(process, process.pid, 9); } catch (e) {}
  process.exit(0);
}
process.on('unhandledRejection', function () {});
process.on('uncaughtException', function () { die(); });
var worker = null;
var finished = false;
function emit(line, last) {
  if (typeof line !== 'string' || line.indexOf('\n') >= 0 || line.indexOf('\r') >= 0) return;
  process.stdout.write(line + '\n', last ? die : undefined);
  // A host that stopped reading must not keep this process alive.
  if (last) setTimeout(die, LAST_FRAME_WAIT);
}
function fail(message) {
  if (finished) return;
  finished = true;
  emit('D\t' + JSON.stringify({ k: 'e', m: message }), true);
}
function limitsInForce() {
  try {
    process.getBuiltinModule('fs').readFileSync(process.execPath);
    return false;
  } catch (e) {
    return true;
  }
}
function start(request) {
  if (worker) return;
  if (!limitsInForce()) {
    fail('execute_code is unavailable: the limits of the execution process are not in force');
    return;
  }
  var life = Math.min(Number(request.timeoutMs) || 30000, 600000) + GRACE_MS;
  setTimeout(function () { die(); }, life);
  new wt.Worker(GUARD_SOURCE, {
    eval: true,
    env: {},
    workerData: { limit: HARD_RSS_BYTES, life: life },
    resourceLimits: { maxOldGenerationSizeMb: 16, stackSizeMb: 1 },
  }).unref();
  setInterval(function () {
    if (process.memoryUsage.rss() > RSS_BYTES) {
      // After the last frame only the guard thread acts: a result that is
      // being sent must not be cut by the soft cap.
      if (!finished) fail('Execution ran out of memory');
    }
  }, 20);
  worker = new wt.Worker(WORKER_SOURCE, {
    eval: true,
    env: {},
    stdout: true,
    stderr: true,
    workerData: { src: String(request.src), shape: String(request.shape) },
    resourceLimits: { maxOldGenerationSizeMb: HEAP_MB, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
  });
  worker.stdout.resume();
  worker.stderr.resume();
  worker.on('message', function (line) {
    if (finished) return;
    if (typeof line === 'string' && line.charAt(0) === 'D') finished = true;
    emit(line, finished);
  });
  worker.on('error', function (error) {
    fail(error && error.code === 'ERR_WORKER_OUT_OF_MEMORY'
      ? 'Execution ran out of memory'
      : 'The execution process failed');
  });
  worker.on('exit', function () { fail('The execution process ended unexpectedly'); });
}
var parts = [];
var partsLength = 0;
function onLine(line) {
  var type = line.charAt(0);
  if (type === 'X') {
    var request;
    try { request = JSON.parse(line.slice(2)); } catch (e) { die(); }
    start(request);
  } else if (type === 'R' && worker) {
    worker.postMessage(line);
  }
}
process.stdin.setEncoding('utf8');
process.stdin.on('data', function (text) {
  var at = text.indexOf('\n');
  while (at >= 0) {
    var line = parts.length ? parts.join('') + text.slice(0, at) : text.slice(0, at);
    parts = [];
    partsLength = 0;
    text = text.slice(at + 1);
    if (Buffer.byteLength(line, 'utf8') > MAX_LINE) { die(); return; }
    onLine(line);
    at = text.indexOf('\n');
  }
  if (text.length > 0) {
    parts.push(text);
    partsLength += Buffer.byteLength(text, 'utf8');
    if (partsLength > MAX_LINE) die();
  }
});
process.stdin.on('end', die);
process.stdin.on('error', die);
`;
