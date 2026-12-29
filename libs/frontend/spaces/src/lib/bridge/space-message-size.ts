/**
 * Spaces (issue 2016): size of a frame message
 * (`implementation-plan.md` 3.4, rule 3).
 *
 * The walk stops at the limit, also for a value that repeats one object many
 * times. It is iterative, so deep nesting does not use the call stack.
 */

const NULL_BYTES = 4;

function characterBytes(code: number): number {
  if (code === 0x22 || code === 0x5c) return 2;
  if (code < 0x20) {
    const short =
      code === 0x08 ||
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0c ||
      code === 0x0d;
    return short ? 2 : 6;
  }
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  if (code >= 0xd800 && code <= 0xdfff) return 6;
  return code < 0x10000 ? 3 : 4;
}

/** Bytes of the quoted JSON string, or more than `room` when it does not fit. */
function stringBytes(text: string, room: number): number {
  let bytes = 2 + text.length;
  if (bytes > room) return bytes;
  bytes = 2;
  for (let i = 0; i < text.length && bytes <= room; i++) {
    const code = text.codePointAt(i) as number;
    if (code > 0xffff) i++;
    bytes += characterBytes(code);
  }
  return bytes;
}

/** Every index is present and there is no other field. */
function isPlainArray(value: readonly unknown[]): boolean {
  for (let i = 0; i < value.length; i++) if (!(i in value)) return false;
  return Object.keys(value).length === value.length;
}

/**
 * True when `value` is JSON data of at most `maxBytes` bytes of UTF-8 JSON.
 * `value` comes from a structured clone. A type that JSON does not have (a
 * buffer, a Map, a bigint) gives false. A field with the value `undefined`
 * counts like `null`.
 */
export function fitsJsonBytes(value: unknown, maxBytes: number): boolean {
  const stack: unknown[] = [value];
  let room = maxBytes;

  while (stack.length > 0) {
    const item = stack.pop();
    if (item === null || item === undefined) {
      room -= NULL_BYTES;
    } else if (typeof item === 'string') {
      room -= stringBytes(item, room);
    } else if (typeof item === 'number' || typeof item === 'boolean') {
      room -= JSON.stringify(item).length;
    } else if (Array.isArray(item)) {
      room -= 2 + Math.max(0, item.length - 1);
      if (room < 0 || !isPlainArray(item)) return false;
      for (const child of item) stack.push(child);
    } else if (Object.prototype.toString.call(item) === '[object Object]') {
      room -= 2;
      let separator = 0;
      const record = item as Record<string, unknown>;
      for (const key of Object.keys(record)) {
        room -= separator + stringBytes(key, room) + 1;
        if (room < 0) return false;
        separator = 1;
        stack.push(record[key]);
      }
    } else {
      return false;
    }
    if (room < 0) return false;
  }
  return true;
}
