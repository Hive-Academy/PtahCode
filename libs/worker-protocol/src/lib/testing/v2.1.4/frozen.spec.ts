import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
const contents = (name: string) => readFileSync(join(__dirname, name));
function json(name: string): unknown {
  return JSON.parse(contents(name).toString('utf8'));
}
function sha(bytes: Buffer | string) {
  return createHash('sha256').update(bytes).digest('hex');
}
function read(input: unknown): unknown {
  return JSON.parse(
    execFileSync(process.execPath, [join(__dirname, 'reader.cjs')], {
      input: JSON.stringify(input),
      encoding: 'utf8',
    }),
  );
}
describe('released 2.1.4 reader', () => {
  it('pins release bytes, harness, log and cursor independently', () => {
    const hashes = z
      .record(z.string(), z.string())
      .parse(json('checksums.json'));
    const bundle = z
      .strictObject({
        tag: z.literal('electron-v2.1.4'),
        commit: z.literal('d9fb6240df1cd0cf02e35ab156c617b2e806cbbe'),
        files: z.record(z.string(), z.string()),
      })
      .parse(json('sources.json'));
    expect(Object.keys(bundle.files)).toHaveLength(7);
    expect(Object.keys(hashes)).toHaveLength(11);
    for (const [path, source] of Object.entries(bundle.files))
      expect(sha(source)).toBe(hashes[path]);
    for (const file of [
      'sources.json',
      'cursor.json',
      'log.json',
      'reader.cjs',
    ])
      expect(sha(contents(file))).toBe(hashes[file]);
  });
  it('reduces the measured log to its released cursor', () => {
    expect(read(json('log.json'))).toMatchObject({
      ok: true,
      cursor: json('cursor.json'),
      view: { baselineSeq: 1, source: 'log' },
    });
  });
  it('negotiates the intersection and rejects an extended hello', () => {
    const params = {
      protocol: { min: 1, max: 2 },
      client: { name: 'fixture', version: '2.1.4' },
    };
    const req = { v: 1, kind: 'req', id: 'h', method: 'hello', params };
    expect(read(req)).toEqual({ ok: true, version: 1 });
    expect(read({ ...req, params: { ...params, feature: true } })).toEqual({
      ok: false,
      code: 'INVALID_PARAMS',
    });
    expect(
      read({ ...req, params: { ...params, protocol: { min: 2, max: 2 } } }),
    ).toMatchObject({ ok: false });
  });
  it('refuses a profile 2 record in the released event envelope', () => {
    expect(
      read({
        v: 1,
        kind: 'evt',
        sessionId: 's',
        epoch: 'e',
        seq: 1,
        ts: 1,
        type: 'worker:planning.changed',
        payload: {},
      }),
    ).toMatchObject({ ok: false });
  });
});
