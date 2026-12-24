/**
 * Wire format between the host and the execution process of `execute_code`.
 *
 * The code of one `execute_code` run executes in its own short-lived process.
 * The two sides exchange newline-delimited text frames over the process
 * pipes. Every frame starts with a one-letter type and tab-separated fields,
 * so the host can check a frame before it parses any JSON in it:
 *
 *   host -> process
 *     `X\t<json>`              start request: `{ src, shape, timeoutMs }`
 *     `R\t<id>\t<envelope>`    answer of call `id` (envelope: JSON text)
 *   process -> host
 *     `C\t<id>\t<path>\t<args>`  call of ptah method `path` (args: JSON text)
 *     `L\t<level>\t<json text>`  one console line
 *     `D\t<json>`                final outcome (see {@link SandboxOutcome})
 *
 * The host treats everything it reads as untrusted input: it checks the
 * type, the sizes and the call scope of each frame, and ends the run when a
 * frame breaks a rule.
 */

/** Frame types, process to host. */
export const FRAME_CALL = 'C';
export const FRAME_LOG = 'L';
export const FRAME_DONE = 'D';
/** Frame types, host to process. */
export const FRAME_START = 'X';
export const FRAME_REPLY = 'R';

/** Bytes of one `C` frame (the call arguments) the host accepts. */
export const MAX_CALL_FRAME_BYTES = 8 * 1024 * 1024;
/** Bytes of the final `D` frame (the result) the host accepts. */
export const MAX_DONE_FRAME_BYTES = 64 * 1024 * 1024;
/**
 * Longest single line the host buffers before it ends the run, counted in
 * UTF-8 bytes. The extra 1024 bytes leave room for the `D` prefix of a frame
 * whose payload is at most `MAX_DONE_FRAME_BYTES`.
 */
export const MAX_LINE_BYTES = MAX_DONE_FRAME_BYTES + 1024;
/** Bytes of all process output the host accepts in one run. */
export const MAX_TOTAL_OUTPUT_BYTES = 256 * 1024 * 1024;
/** Bytes of one answer frame the host sends. */
export const MAX_REPLY_BYTES = 64 * 1024 * 1024;
/** Console lines the host keeps per run; later lines are dropped. */
export const MAX_LOG_LINES = 2000;
/** Characters of one console line the host keeps. */
export const MAX_LOG_CHARS = 8 * 1024;
/** Characters of the code the host sends. */
export const MAX_SOURCE_CHARS = 4 * 1024 * 1024;
/** Characters of the API description the host sends. */
export const MAX_SHAPE_CHARS = 1024 * 1024;
/** Calls of ptah methods the host runs at the same time for one run. */
export const MAX_ACTIVE_CALLS = 16;
/** Calls waiting for a free host slot, per run. */
export const MAX_QUEUED_CALLS = 10_000;
/** Bytes of call arguments waiting for a free host slot, per run. */
export const MAX_QUEUED_BYTES = 64 * 1024 * 1024;
/** Characters of a message or a code in the error outcome. */
export const MAX_ERROR_CHARS = 64 * 1024;
/** Longest dotted ptah path the host accepts. */
export const MAX_PATH_CHARS = 200;

const LOG_LEVELS: ReadonlySet<string> = new Set([
  'log',
  'info',
  'warn',
  'error',
  'debug',
]);

/** The only key shape of the ptah description: a plain identifier. */
const API_KEY = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

export function isApiKey(key: string): boolean {
  return API_KEY.test(key) && key !== '__proto__';
}

/**
 * Outcome of one run, as the process reports it. `u` undefined, `s` string,
 * `j` JSON text of a value, `t` plain text of a value that has no JSON form
 * (a function, a symbol, a BigInt), `e` the code threw.
 */
export type SandboxOutcome =
  | { readonly k: 'u' }
  | { readonly k: 's'; readonly v: string }
  | { readonly k: 'j'; readonly v: string }
  | { readonly k: 't'; readonly v: string }
  | {
      readonly k: 'e';
      readonly m: string;
      readonly c?: string;
      readonly n?: string;
    };

export type SandboxLogLevel = 'log' | 'info' | 'warn' | 'error' | 'debug';

/** A frame the host accepted from the process. */
export type ProcessFrame =
  | {
      readonly type: 'call';
      readonly id: number;
      readonly path: string;
      readonly argsJson: string;
    }
  | {
      readonly type: 'log';
      readonly level: SandboxLogLevel;
      readonly message: string;
    }
  | { readonly type: 'done'; readonly outcome: SandboxOutcome };

/** Raised for a frame that breaks the protocol. Ends the run. */
export class SandboxProtocolError extends Error {
  constructor(reason: string) {
    super(`Execution ended: ${reason}`);
    this.name = 'SandboxProtocolError';
  }
}

/**
 * JSON.parse without the `__proto__` key: no object gets a changed prototype.
 * A key can only be spelled with escapes through a `\u` escape, so text with
 * neither `__proto__` nor `\u` takes the plain (fast) path.
 */
export function parseJsonText(text: string): unknown {
  if (!text.includes('__proto__') && !text.includes('\\u')) {
    return JSON.parse(text);
  }
  return JSON.parse(text, (key, value: unknown) =>
    key === '__proto__' ? undefined : value,
  );
}

function parseId(text: string): number {
  if (!/^[1-9][0-9]{0,9}$/.test(text)) {
    throw new SandboxProtocolError('invalid call id');
  }
  return Number(text);
}

function parseOutcome(text: string): SandboxOutcome {
  let raw: unknown;
  try {
    raw = parseJsonText(text);
  } catch {
    throw new SandboxProtocolError('invalid result frame');
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SandboxProtocolError('invalid result frame');
  }
  const record = raw as Record<string, unknown>;
  const own = (key: string): unknown =>
    Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
  const kind = own('k');
  const value = own('v');
  if (kind === 'u') return { k: 'u' };
  if (kind === 's' || kind === 'j' || kind === 't') {
    if (typeof value !== 'string') {
      throw new SandboxProtocolError('invalid result frame');
    }
    return { k: kind, v: value };
  }
  if (kind === 'e') {
    const message = own('m');
    const code = own('c');
    const name = own('n');
    if (typeof message !== 'string' || message.length > MAX_ERROR_CHARS) {
      throw new SandboxProtocolError('invalid error frame');
    }
    return {
      k: 'e',
      m: message,
      ...(typeof code === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(code)
        ? { c: code }
        : {}),
      ...(typeof name === 'string' && /^[A-Za-z]{1,64}$/.test(name)
        ? { n: name }
        : {}),
    };
  }
  throw new SandboxProtocolError('invalid result frame');
}

/**
 * Parse one line from the process. Throws {@link SandboxProtocolError} for
 * anything that is not a well-formed frame. Sizes are checked before any
 * JSON is parsed.
 */
export function parseProcessFrame(line: string): ProcessFrame {
  const type = line.charAt(0);
  if (line.charAt(1) !== '\t') {
    throw new SandboxProtocolError('unknown frame');
  }
  if (type === FRAME_CALL) {
    const second = line.indexOf('\t', 2);
    const third = second < 0 ? -1 : line.indexOf('\t', second + 1);
    if (second < 0 || third < 0) {
      throw new SandboxProtocolError('malformed call frame');
    }
    const path = line.slice(second + 1, third);
    if (path.length === 0 || path.length > MAX_PATH_CHARS) {
      throw new SandboxProtocolError('invalid call path');
    }
    const argsJson = line.slice(third + 1);
    if (Buffer.byteLength(argsJson, 'utf8') > MAX_CALL_FRAME_BYTES) {
      throw new SandboxProtocolError('call arguments too large');
    }
    return {
      type: 'call',
      id: parseId(line.slice(2, second)),
      path,
      argsJson,
    };
  }
  if (type === FRAME_LOG) {
    const second = line.indexOf('\t', 2);
    if (second < 0) throw new SandboxProtocolError('malformed log frame');
    const level = line.slice(2, second);
    if (!LOG_LEVELS.has(level)) {
      throw new SandboxProtocolError('invalid log level');
    }
    let message: unknown;
    try {
      message = JSON.parse(line.slice(second + 1));
    } catch {
      throw new SandboxProtocolError('invalid log frame');
    }
    if (typeof message !== 'string') {
      throw new SandboxProtocolError('invalid log frame');
    }
    return {
      type: 'log',
      level: level as SandboxLogLevel,
      message: message.slice(0, MAX_LOG_CHARS),
    };
  }
  if (type === FRAME_DONE) {
    // The payload is checked in UTF-8 bytes before it is parsed.
    if (Buffer.byteLength(line, 'utf8') - 2 > MAX_DONE_FRAME_BYTES) {
      throw new SandboxProtocolError('result too large');
    }
    return { type: 'done', outcome: parseOutcome(line.slice(2)) };
  }
  throw new SandboxProtocolError('unknown frame');
}

/** Frame that starts a run. The text has no raw line break. */
export function encodeStartFrame(request: {
  src: string;
  shape: string;
  timeoutMs: number;
}): string {
  return `${FRAME_START}\t${JSON.stringify(request)}\n`;
}

/** Frame that answers call `id`. `envelope` is JSON text without raw line breaks. */
export function encodeReplyFrame(id: number, envelope: string): string {
  return `${FRAME_REPLY}\t${id}\t${envelope}\n`;
}
