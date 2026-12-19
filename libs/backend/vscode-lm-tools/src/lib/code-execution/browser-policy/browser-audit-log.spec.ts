import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  BrowserAuditLog,
  auditUrl,
  type BrowserAuditEvent,
} from './browser-audit-log';

const NOW = new Date('2026-12-19T10:00:00.000Z');
const FILE = 'browser-audit-2026-12-19.jsonl';
const posixIt = process.platform === 'win32' ? it.skip : it;

const EVENT: BrowserAuditEvent = {
  sessionKind: 'main',
  tool: 'type',
  decision: 'approved',
  rule: 'act-origin-listed',
  url: 'https://user:pw@act.com/form?token=SECRET#frag',
  profileId: 'work',
  sessionId: 's1',
  credentialKind: 'session',
};

describe('BrowserAuditLog', () => {
  let root: string;
  let logsDir: string;
  let log: BrowserAuditLog;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-audit-'));
    logsDir = path.join(root, 'logs');
    log = new BrowserAuditLog({ logsDir, now: () => NOW });
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  const content = () => fs.readFileSync(path.join(logsDir, FILE), 'utf8');

  it('writes one line per event without query, fragment or credentials', () => {
    log.append(EVENT);
    log.append({ ...EVENT, selector: 'a\nb' });
    const raw = content();
    expect(raw.endsWith('\n')).toBe(true);
    expect(raw.trimEnd().split('\n')).toHaveLength(2);
    expect(raw).not.toMatch(/SECRET|frag|pw/);
    expect(JSON.parse(raw.split('\n')[0])).toEqual({
      time: NOW.toISOString(),
      sessionId: 's1',
      credentialKind: 'session',
      sessionKind: 'main',
      profileId: 'work',
      tool: 'type',
      origin: 'https://act.com',
      url: 'https://act.com/form',
      decision: 'approved',
      rule: 'act-origin-listed',
    });
  });

  it('shortens typed text and adds its hash', () => {
    const text = 'x'.repeat(200) + 'TAIL';
    log.append({ ...EVENT, text });
    expect(content()).not.toContain('TAIL');
    expect(JSON.parse(content())).toMatchObject({
      text: 'x'.repeat(200),
      textLength: 204,
      textSha256: createHash('sha256').update(text).digest('hex'),
    });
  });

  it('writes the full expression and drops fields it does not know', () => {
    const expression = `document.title;${'y'.repeat(5000)}`;
    const withExtras = {
      ...EVENT,
      tool: 'evaluate' as const,
      expression,
      cookies: 'SID=1',
      headers: { authorization: 'Bearer 1' },
      body: '<html>',
    };
    log.append(withExtras);
    const record = JSON.parse(content());
    expect(record.expression).toBe(expression);
    expect(record).not.toHaveProperty('cookies');
    expect(record).not.toHaveProperty('headers');
    expect(record).not.toHaveProperty('body');
  });

  posixIt('creates a private directory and a private file', () => {
    log.append(EVENT);
    const file = path.join(logsDir, FILE);
    expect(fs.statSync(logsDir).mode & 0o777).toBe(0o700);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    fs.chmodSync(file, 0o644);
    log.append(EVENT);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  posixIt('throws when the log file is a symlink', () => {
    fs.mkdirSync(logsDir);
    fs.symlinkSync('/dev/null', path.join(logsDir, FILE));
    expect(() => log.append(EVENT)).toThrow();
  });

  it('throws when the directory cannot be made or the write is short', () => {
    fs.writeFileSync(logsDir, 'a file');
    expect(() => log.append(EVENT)).toThrow();

    const short = new BrowserAuditLog({
      logsDir: path.join(root, 'other'),
      now: () => NOW,
      fs: { ...fs, writeSync: (() => 1) as typeof fs.writeSync },
    });
    expect(() => short.append(EVENT)).toThrow(/completely/);
  });

  it('prunes only old files with the exact name', () => {
    fs.mkdirSync(logsDir);
    const keep = [
      'browser-audit-2026-12-19.jsonl',
      'browser-audit-2026-12-09.jsonl',
      'browser-audit-2020-01-01.jsonl.bak',
      'x-browser-audit-2020-01-01.jsonl',
      'browser-audit-2020-1-1.jsonl',
      'main.log',
    ];
    const old = [
      'browser-audit-2026-12-08.jsonl',
      'browser-audit-2020-01-01.jsonl',
    ];
    for (const name of [...keep, ...old]) {
      fs.writeFileSync(path.join(logsDir, name), '');
    }
    for (const days of [0, -1, 1.5, NaN]) expect(log.prune(days)).toBe(0);
    expect(log.prune(10)).toBe(2);
    expect(fs.readdirSync(logsDir).sort()).toEqual([...keep].sort());
  });

  it('prunes nothing when there is no directory', () => {
    expect(log.prune(1)).toBe(0);
  });
});

describe('auditUrl', () => {
  it.each([
    ['https://a.com/p?q#f', 'https://a.com/p'],
    ['about:blank', 'about:blank'],
    ['data:text/html,secret', 'data:'],
    ['junk', '(invalid url)'],
  ])('%s -> %s', (url, expected) => {
    expect(auditUrl(url)).toBe(expected);
  });
});
