import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { MAX_JSONL_LINE_BYTES, readJsonlChunk } from './jsonl-chunk-reader';

describe('readJsonlChunk', () => {
  let dir: string;
  let file: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-jsonl-'));
    file = path.join(dir, 'updates.jsonl');
  });
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  it('yields complete lines with absolute start offsets and continues from the cursor', async () => {
    await fs.writeFile(file, '{"a":1}\n\n{"b":22}\r\n{"c":3');
    const first = await readJsonlChunk(file, null, 1024);
    expect(first.lines).toEqual([{ line: '{"a":1}', offset: 0 }, { line: '{"b":22}', offset: 9 }]);
    expect(first).toMatchObject({ startOffset: 0, nextOffset: 19, more: true, oversized: 0 });

    await fs.appendFile(file, '33}\n{"d":4}\n');
    const second = await readJsonlChunk(file, { sourcePath: file, fingerprint: first.fingerprint, byteOffset: first.nextOffset }, 1024);
    expect(second.lines).toEqual([{ line: '{"c":333}', offset: 19 }, { line: '{"d":4}', offset: 29 }]);
    expect(second).toMatchObject({ startOffset: 19, nextOffset: 37, more: false, readBytes: 18 });
    expect(second.startFingerprint).toBe(first.fingerprint);
  });

  it('restarts at 0 when bytes before the cursor are rewritten in place, even if the first line is kept', async () => {
    const original = ['{"head":1}', '{"turn":"aaaa"}', '{"turn":"bbbb"}'];
    await fs.writeFile(file, original.map((line) => `${line}\n`).join(''));
    const first = await readJsonlChunk(file, null, 1024);

    // Same first line and same size, so only the window before the cursor shows the compaction.
    const compacted = ['{"head":1}', '{"turn":"cccc"}', '{"turn":"dddd"}'];
    await fs.writeFile(file, compacted.map((line) => `${line}\n`).join(''));
    const reread = await readJsonlChunk(file, { sourcePath: file, fingerprint: first.fingerprint, byteOffset: first.nextOffset }, 1024);
    expect(reread.startOffset).toBe(0);
    expect(reread.lines.map((entry) => entry.line)).toEqual(compacted);

    // An append after an untouched prefix still resumes from the cursor.
    await fs.appendFile(file, '{"turn":"eeee"}\n');
    const appended = await readJsonlChunk(file, { sourcePath: file, fingerprint: reread.fingerprint, byteOffset: reread.nextOffset }, 1024);
    expect(appended.startOffset).toBe(reread.nextOffset);
    expect(appended.lines.map((entry) => entry.line)).toEqual(['{"turn":"eeee"}']);
  });

  it('charges a reset re-read its whole span in readBytes', async () => {
    await fs.writeFile(file, '{"a":1}\n{"b":2}\n');
    const first = await readJsonlChunk(file, null, 1024);
    await fs.writeFile(file, '{"z":9}\n{"b":2}\n{"c":3}\n');
    const reset = await readJsonlChunk(file, { sourcePath: file, fingerprint: first.fingerprint, byteOffset: first.nextOffset }, 1024);
    expect(reset).toMatchObject({ startOffset: 0, nextOffset: 24, readBytes: 24 });
  });

  it('stops the cursor at the first line left unconsumed and fingerprints that offset', async () => {
    await fs.writeFile(file, '{"a":1}\n{"b":2}\n{"c":3}\n');
    const seen: { more: boolean; count: number }[] = [];
    const cut = await readJsonlChunk(file, null, 1024, (lines, { more }) => {
      seen.push({ more, count: lines.length });
      return 1;
    });
    expect(seen).toEqual([{ more: false, count: 3 }]);
    expect(cut).toMatchObject({ lines: [{ line: '{"a":1}', offset: 0 }], nextOffset: 8, readBytes: 24, more: false });

    const resumed = await readJsonlChunk(file, { sourcePath: file, fingerprint: cut.fingerprint, byteOffset: cut.nextOffset }, 1024);
    expect(resumed.startOffset).toBe(8);
    expect(resumed.lines.map((entry) => entry.line)).toEqual(['{"b":2}', '{"c":3}']);

    const held = await readJsonlChunk(file, { sourcePath: file, fingerprint: resumed.startFingerprint, byteOffset: resumed.startOffset }, 1024);
    expect(held.startOffset).toBe(8);
  });

  it('stops near the byte budget but always finishes the line that crosses it', async () => {
    const lines = Array.from({ length: 10 }, (_, index) => JSON.stringify({ index, pad: 'x'.repeat(40) }));
    await fs.writeFile(file, lines.map((line) => `${line}\n`).join(''));
    const lineBytes = Buffer.byteLength(lines[0]) + 1;

    const chunk = await readJsonlChunk(file, null, lineBytes * 2 + 5);
    expect(chunk.lines.map((entry) => entry.offset)).toEqual([0, lineBytes, lineBytes * 2]);
    expect(chunk.more).toBe(true);

    const tiny = await readJsonlChunk(file, { sourcePath: file, fingerprint: chunk.fingerprint, byteOffset: chunk.nextOffset }, 1);
    expect(tiny.lines).toEqual([{ line: lines[3], offset: lineBytes * 3 }]);
    expect(tiny.nextOffset).toBe(lineBytes * 4);
  });

  it('discards an oversized line, counts it, and reads the next one', async () => {
    const huge = `{"x":"${'y'.repeat(MAX_JSONL_LINE_BYTES + 10)}"}`;
    await fs.writeFile(file, `{"first":1}\n${huge}\n{"after":2}\n`);
    let cursor = null as { sourcePath: string; fingerprint: string; byteOffset: number } | null;
    const seen: { line: string; offset: number }[] = [];
    let oversized = 0;
    for (let reads = 0; reads < 10; reads++) {
      const chunk = await readJsonlChunk(file, cursor, 64 * 1024);
      seen.push(...chunk.lines);
      oversized += chunk.oversized;
      cursor = { sourcePath: file, fingerprint: chunk.fingerprint, byteOffset: chunk.nextOffset };
      if (!chunk.more) break;
    }
    expect(seen).toEqual([{ line: '{"first":1}', offset: 0 }, { line: '{"after":2}', offset: 12 + Buffer.byteLength(huge) + 1 }]);
    expect(oversized).toBe(1);
  });

  it('restarts at 0 when the first line changes or the cursor is past the end', async () => {
    await fs.writeFile(file, '{"a":1}\n{"b":2}\n');
    const first = await readJsonlChunk(file, null, 1024);

    await fs.writeFile(file, '{"z":9}\n{"b":2}\n');
    const rewritten = await readJsonlChunk(file, { sourcePath: file, fingerprint: first.fingerprint, byteOffset: first.nextOffset }, 1024);
    expect(rewritten.fingerprint).not.toBe(first.fingerprint);
    expect(rewritten.startOffset).toBe(0);
    expect(rewritten.lines.map((entry) => entry.offset)).toEqual([0, 8]);

    await fs.writeFile(file, '{"a":1}\n');
    const truncated = await readJsonlChunk(file, { sourcePath: file, fingerprint: first.fingerprint, byteOffset: first.nextOffset }, 1024);
    expect(truncated.startOffset).toBe(0);
    expect(truncated.lines).toEqual([{ line: '{"a":1}', offset: 0 }]);

    const otherPath = await readJsonlChunk(file, { sourcePath: `${file}.old`, fingerprint: truncated.fingerprint, byteOffset: 8 }, 1024);
    expect(otherPath.startOffset).toBe(0);
  });

  it('reads an empty file as finished', async () => {
    await fs.writeFile(file, '');
    expect(await readJsonlChunk(file, null, 1024)).toMatchObject({ lines: [], nextOffset: 0, more: false, size: 0 });
  });
});
