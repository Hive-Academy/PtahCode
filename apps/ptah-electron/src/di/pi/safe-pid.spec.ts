import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  assertSignalablePid,
  isSignalablePid,
  parsePidText,
  signalPid,
  signalProcessGroup,
} from '../safe-pid';

const UNSAFE: unknown[] = [
  0,
  -0,
  1,
  -1,
  -2,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.MAX_SAFE_INTEGER + 2,
  1.5,
  '4242' as unknown,
  undefined,
  null,
  process.pid,
];

describe('isSignalablePid', () => {
  it('accepts an integer above 1 that is not our own pid', () => {
    expect(isSignalablePid(2)).toBe(true);
    expect(isSignalablePid(4242)).toBe(true);
  });

  it.each(UNSAFE)('refuses %p', (value) => {
    expect(isSignalablePid(value)).toBe(false);
  });
});

describe('parsePidText', () => {
  it.each([
    ['4242', 4242],
    ['  4242\n', 4242],
    ['2', 2],
    [String(process.pid), process.pid],
  ])('parses %j as %p', (text, expected) => {
    expect(parsePidText(text)).toBe(expected);
  });

  it.each([
    '',
    ' ',
    '\n',
    '0',
    '00',
    '1',
    'abc',
    '12abc',
    '-5',
    '1.5',
    '12 34',
    '9'.repeat(20),
  ])('returns undefined for %j', (text) => {
    expect(parsePidText(text)).toBeUndefined();
  });
});

describe('guarded signalling', () => {
  let kill: jest.SpyInstance;
  beforeEach(() => {
    kill = jest.spyOn(process, 'kill').mockImplementation(() => true);
  });
  afterEach(() => {
    kill.mockRestore();
  });

  it.each(UNSAFE)('refuses %p without calling process.kill', (value) => {
    const pid = value as number;
    const refusal = 'Refusing to signal pid ' + String(value);
    expect(() => assertSignalablePid(pid)).toThrow(refusal);
    expect(() => signalPid(pid, 'SIGKILL')).toThrow(refusal);
    expect(() => signalPid(pid, 0)).toThrow(refusal);
    expect(() => signalProcessGroup(pid, 'SIGKILL')).toThrow(refusal);
    expect(() => signalProcessGroup(pid, 0)).toThrow(refusal);
    expect(kill).not.toHaveBeenCalled();
  });

  it('signals one process', () => {
    signalPid(4242, 'SIGTERM');
    expect(kill).toHaveBeenCalledTimes(1);
    expect(kill).toHaveBeenCalledWith(4242, 'SIGTERM');
  });

  it('signals a process group with a negative target', () => {
    signalProcessGroup(4242, 'SIGKILL');
    expect(kill).toHaveBeenCalledTimes(1);
    expect(kill).toHaveBeenCalledWith(-4242, 'SIGKILL');
  });
});

it('has no imports, so the Pi worker bundle can include it', () => {
  const source = readFileSync(join(__dirname, '../safe-pid.ts'), 'utf8');
  expect(source).not.toMatch(/^\s*(import|export .* from)\b/m);
});
