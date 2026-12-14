import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexSessionsRootFor } from './codex-sessions-root';

describe('codexSessionsRootFor', () => {
  let fixture: string;
  let home: string;
  let sessions: string;

  beforeEach(() => {
    fixture = realpathSync.native(mkdtempSync(join(tmpdir(), 'codex-sessions-')));
    home = join(fixture, 'home');
    sessions = join(home, 'sessions');
    mkdirSync(home);
  });

  afterEach(() => rmSync(fixture, { recursive: true, force: true }));

  it('returns undefined before the first rollout creates sessions', () => {
    expect(codexSessionsRootFor(home)).toBeUndefined();
  });

  it('throws when the home itself has disappeared', () => {
    rmSync(home, { recursive: true });
    expect(() => codexSessionsRootFor(home)).toThrow();
  });

  it('throws for a dangling sessions link', () => {
    symlinkSync(join(home, 'missing'), sessions, 'junction');
    expect(() => codexSessionsRootFor(home)).toThrow();
  });

  it('throws when sessions is a regular file', () => {
    writeFileSync(sessions, '');
    expect(() => codexSessionsRootFor(home)).toThrow(/must be a directory/);
  });

  it('returns the canonical sessions directory', () => {
    mkdirSync(sessions);
    expect(codexSessionsRootFor(home)).toBe(sessions);
  });

  it.each(['other', 'home', 'home-sibling'])('rejects a link to %s', target => {
    const path = join(fixture, target);
    mkdirSync(path, { recursive: true });
    symlinkSync(path, sessions, 'junction');
    expect(() => codexSessionsRootFor(home)).toThrow(/strictly inside/);
  });

  it('allows a link within the home and rejects an escape on the next use', () => {
    const inside = join(home, 'history');
    mkdirSync(inside);
    symlinkSync(inside, sessions, 'junction');
    expect(codexSessionsRootFor(home)).toBe(inside);
    unlinkSync(sessions);
    symlinkSync(fixture, sessions, 'junction');
    expect(() => codexSessionsRootFor(home)).toThrow(/strictly inside/);
  });
});
