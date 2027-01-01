import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { DesktopAuditEntry } from '@ptah-extension/desktop-control-contracts';
import {
  DEFAULT_DESKTOP_AUDIT_RETENTION_DAYS,
  DesktopAuditLog,
} from './desktop-audit-log';

const NOW = new Date('2026-12-29T10:00:00.000Z');
const FILE = 'desktop-audit-2026-12-29.jsonl';
const posixIt = process.platform === 'win32' ? it.skip : it;

describe('DesktopAuditLog', () => {
  let root: string;
  let logsDir: string;
  let workspaceDir: string;
  let log: DesktopAuditLog;

  beforeEach(() => {
    root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-audit-')),
    );
    logsDir = path.join(root, 'logs');
    workspaceDir = path.join(root, 'ws');
    log = new DesktopAuditLog({
      logsDir,
      forbiddenRoots: [workspaceDir],
      now: () => NOW,
    });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const content = (): string =>
    fs.readFileSync(path.join(logsDir, FILE), 'utf8');

  it('reads live forbidden roots again for append and explicit prune', async () => {
    const roots = [workspaceDir];
    const liveLog = new DesktopAuditLog({
      logsDir,
      forbiddenRoots: () => roots,
      now: () => NOW,
    });
    const entry = {
      sessionLabel: 'sess-a1b2c3d4',
      agentId: 'agent-a1b2c3d4',
      operation: 'click',
      outcome: 'allowed',
    } as const;
    await liveLog.append(entry);
    const before = content();
    const expiredFile = path.join(logsDir, 'desktop-audit-2025-01-01.jsonl');
    fs.writeFileSync(expiredFile, before, { mode: 0o600 });
    roots.push(root);
    await expect(liveLog.append(entry)).rejects.toThrow(/outside workspaces/);
    expect(content()).toBe(before);
    expect(() => liveLog.prune()).toThrow(/outside workspaces/);
    expect(fs.readFileSync(expiredFile, 'utf8')).toBe(before);
    roots.pop();
    expect(liveLog.prune()).toBe(1);
    expect(fs.existsSync(expiredFile)).toBe(false);
    expect(content()).toBe(before);
  });

  it('writes one fsynced JSONL entry per operation (including directory sync on create) with only fixed fields', async () => {
    let syncCount = 0;
    const syncedFds: number[] = [];
    const syncedFs = {
      ...fs,
      fsyncSync: ((fd: number) => {
        syncCount += 1;
        syncedFds.push(fd);
        return fs.fsyncSync(fd);
      }) as typeof fs.fsyncSync,
    };
    const syncedLog = new DesktopAuditLog({
      logsDir,
      forbiddenRoots: [workspaceDir],
      now: () => NOW,
      fs: syncedFs,
    });

    await syncedLog.append({
      sessionLabel: 'sess-a1b2c3d4',
      agentId: 'agent-a1b2c3d4',
      operation: 'captureScreen',
      outcome: 'allowed',
    });
    await syncedLog.append({
      sessionLabel: 'sess-e5f6a7b8',
      agentId: 'agent-e5f6a7b8',
      operation: 'typeText',
      outcome: 'refused',
    });

    // 2 file fsyncs + directory fsyncs on creation on POSIX.
    expect(syncCount).toBeGreaterThanOrEqual(
      process.platform === 'win32' ? 2 : 4,
    );
    const raw = content();
    expect(raw.endsWith('\n')).toBe(true);
    const lines = raw.trimEnd().split('\n');
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0])).toEqual({
      time: NOW.toISOString(),
      sessionLabel: 'sess-a1b2c3d4',
      agentId: 'agent-a1b2c3d4',
      operation: 'captureScreen',
      outcome: 'allowed',
    });
    expect(JSON.parse(lines[1])).toEqual({
      time: NOW.toISOString(),
      sessionLabel: 'sess-e5f6a7b8',
      agentId: 'agent-e5f6a7b8',
      operation: 'typeText',
      outcome: 'refused',
    });
  });

  it('drops any unexpected extra fields so arguments, text, capture data, counts, or indices never reach disk', async () => {
    const withExtras = {
      sessionLabel: 'sess-a1b2c3d4',
      agentId: 'agent-a1b2c3d4',
      operation: 'typeText' as const,
      outcome: 'allowed' as const,
      text: 'SECRET-TYPED-TEXT',
      args: { keys: ['a', 'b'] },
      data: 'base64-capture',
      count: 42,
      index: 7,
      rawSessionId: 'raw-secret-id',
    } as unknown as DesktopAuditEntry;

    await log.append(withExtras);
    const raw = content();
    expect(raw).not.toContain('SECRET-TYPED-TEXT');
    expect(raw).not.toContain('base64-capture');
    expect(raw).not.toContain('raw-secret-id');
    expect(raw).not.toContain('42');
    const parsed = JSON.parse(raw.trimEnd()) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual([
      'agentId',
      'operation',
      'outcome',
      'sessionLabel',
      'time',
    ]);
  });

  posixIt('refuses a log folder that a link places inside a workspace', () => {
    fs.mkdirSync(workspaceDir);
    const link = path.join(root, 'link-to-ws');
    fs.symlinkSync(workspaceDir, link, 'dir');
    // The written path is outside, the resolved one is inside.
    expect(
      () =>
        new DesktopAuditLog({
          logsDir: path.join(link, 'logs'),
          forbiddenRoots: [workspaceDir],
        }),
    ).toThrow(/outside workspaces/);
    // The workspace root is written as a link, the log folder as its target.
    expect(
      () =>
        new DesktopAuditLog({
          logsDir: path.join(workspaceDir, 'logs'),
          forbiddenRoots: [link],
        }),
    ).toThrow(/outside workspaces/);
    // A folder beside the workspace is still accepted.
    expect(
      () => new DesktopAuditLog({ logsDir, forbiddenRoots: [link] }),
    ).not.toThrow();
  });

  it('requires forbiddenRoots, blocks ..logs prefix escapes, rejects invalid entries/paths/retention/clocks', async () => {
    expect(
      () =>
        new (
          DesktopAuditLog as unknown as new (
            d: Record<string, unknown>,
          ) => DesktopAuditLog
        )({ logsDir }),
    ).toThrow(/forbiddenRoots/);
    expect(() => new DesktopAuditLog({ logsDir, forbiddenRoots: [] })).toThrow(
      /forbiddenRoots/,
    );
    expect(
      () =>
        new DesktopAuditLog({
          logsDir: 'relative/audit',
          forbiddenRoots: [workspaceDir],
        }),
    ).toThrow(/absolute/);
    expect(
      () =>
        new DesktopAuditLog({
          logsDir: path.join(workspaceDir, 'audit'),
          forbiddenRoots: [workspaceDir],
        }),
    ).toThrow(/workspace/);
    // A child named ..logs inside workspaceDir MUST NOT escape the prefix check.
    expect(
      () =>
        new DesktopAuditLog({
          logsDir: path.join(workspaceDir, '..logs'),
          forbiddenRoots: [workspaceDir],
        }),
    ).toThrow(/workspace/);
    for (const badRetention of [0, -1, 1.5, Number.NaN, 10_000]) {
      expect(
        () =>
          new DesktopAuditLog({
            logsDir,
            forbiddenRoots: [workspaceDir],
            retentionDays: badRetention,
          }),
      ).toThrow(/retentionDays/);
    }

    const badClockLog = new DesktopAuditLog({
      logsDir,
      forbiddenRoots: [workspaceDir],
      now: () => new Date(Number.NaN),
    });
    await expect(
      badClockLog.append({
        sessionLabel: 'sess-a1b2c3d4',
        agentId: 'agent-a1b2c3d4',
        operation: 'click',
        outcome: 'allowed',
      }),
    ).rejects.toThrow(/clock/);

    await expect(
      log.append({
        sessionLabel: 'has spaces',
        agentId: 'agent-a1b2c3d4',
        operation: 'click',
        outcome: 'allowed',
      }),
    ).rejects.toThrow();
    await expect(
      log.append({
        sessionLabel: 'sess-a1b2c3d4',
        agentId: 'bad agent',
        operation: 'click',
        outcome: 'allowed',
      }),
    ).rejects.toThrow();
    await expect(
      log.append({
        sessionLabel: 'sess-a1b2c3d4',
        agentId: 'agent-a1b2c3d4',
        operation: 'unknownOp' as unknown as DesktopAuditEntry['operation'],
        outcome: 'allowed',
      }),
    ).rejects.toThrow();
    await expect(
      log.append({
        sessionLabel: 'sess-a1b2c3d4',
        agentId: 'agent-a1b2c3d4',
        operation: 'click',
        outcome: 'unknownOutcome' as unknown as DesktopAuditEntry['outcome'],
      }),
    ).rejects.toThrow();
    expect(fs.existsSync(path.join(logsDir, FILE))).toBe(false);
  });

  posixIt(
    'enforces exact mode 0700 and 0600 comparing full 07777 mask (strips setuid/setgid/sticky/exec)',
    async () => {
      fs.mkdirSync(logsDir, { mode: 0o755 });
      fs.chmodSync(logsDir, 0o1755);
      const file = path.join(logsDir, FILE);
      fs.writeFileSync(file, '', { mode: 0o700 });
      fs.chmodSync(file, 0o1700);

      await log.append({
        sessionLabel: 'sess-a1b2c3d4',
        agentId: 'agent-a1b2c3d4',
        operation: 'listMonitors',
        outcome: 'allowed',
      });

      expect(fs.statSync(logsDir).mode & 0o7777).toBe(0o700);
      expect(fs.statSync(file).mode & 0o7777).toBe(0o600);
    },
  );

  posixIt(
    'rejects symlinked leaf/parent directories, hard-linked audit files, FIFOs, and real directory swap mid-operation',
    async () => {
      const realParent = path.join(root, 'real-parent');
      fs.mkdirSync(realParent, { mode: 0o700 });
      const symlinkParent = path.join(root, 'link-parent');
      fs.symlinkSync(realParent, symlinkParent);
      const parentLinkLog = new DesktopAuditLog({
        logsDir: path.join(symlinkParent, 'logs'),
        forbiddenRoots: [workspaceDir],
        now: () => NOW,
      });
      await expect(
        parentLinkLog.append({
          sessionLabel: 'sess-a1b2c3d4',
          agentId: 'agent-a1b2c3d4',
          operation: 'click',
          outcome: 'allowed',
        }),
      ).rejects.toThrow(/symlink/);

      // Hard link rejection (nlink > 1)
      fs.mkdirSync(logsDir, { mode: 0o700 });
      const targetFile = path.join(logsDir, FILE);
      const decoyFile = path.join(root, 'hardlink-decoy.jsonl');
      fs.writeFileSync(decoyFile, '');
      fs.linkSync(decoyFile, targetFile);
      await expect(
        log.append({
          sessionLabel: 'sess-a1b2c3d4',
          agentId: 'agent-a1b2c3d4',
          operation: 'click',
          outcome: 'allowed',
        }),
      ).rejects.toThrow(/hard-linked/);
      fs.unlinkSync(targetFile);

      // Symlink leaf file rejection
      fs.symlinkSync('/dev/null', targetFile);
      await expect(
        log.append({
          sessionLabel: 'sess-a1b2c3d4',
          agentId: 'agent-a1b2c3d4',
          operation: 'click',
          outcome: 'allowed',
        }),
      ).rejects.toThrow();
      fs.unlinkSync(targetFile);

      // FIFO rejection without blocking
      execFileSync('mkfifo', [targetFile]);
      await expect(
        log.append({
          sessionLabel: 'sess-a1b2c3d4',
          agentId: 'agent-a1b2c3d4',
          operation: 'click',
          outcome: 'allowed',
        }),
      ).rejects.toThrow(/regular file/);
      fs.unlinkSync(targetFile);

      // Real filesystem swap: replace logsDir with a newly created directory mid-operation.
      const movedDir = path.join(root, 'moved-logs');
      let swapped = false;
      const swapFs = {
        ...fs,
        openSync: ((p: fs.PathLike, flags: fs.OpenMode, mode?: fs.Mode) => {
          if (!swapped && String(p) === targetFile) {
            swapped = true;
            fs.renameSync(logsDir, movedDir);
            fs.mkdirSync(logsDir, { mode: 0o700 });
          }
          return fs.openSync(p, flags, mode);
        }) as typeof fs.openSync,
      };
      const swapLog = new DesktopAuditLog({
        logsDir,
        forbiddenRoots: [workspaceDir],
        now: () => NOW,
        fs: swapFs,
      });
      await expect(
        swapLog.append({
          sessionLabel: 'sess-a1b2c3d4',
          agentId: 'agent-a1b2c3d4',
          operation: 'click',
          outcome: 'allowed',
        }),
      ).rejects.toThrow(/changed unexpectedly/);
    },
  );

  it('repairs incomplete tails, serializes concurrent writers, and prevents short writes from corrupting the next line', async () => {
    let failShort = true;
    const flakyFs = {
      ...fs,
      writeSync: ((
        fd: number,
        buf: NodeJS.ArrayBufferView,
        offset?: number,
        length?: number,
        position?: number | null,
      ) => {
        if (failShort) {
          return fs.writeSync(fd, buf, offset ?? 0, 5, position ?? null);
        }
        return fs.writeSync(
          fd,
          buf,
          offset ?? 0,
          length ?? buf.byteLength,
          position ?? null,
        );
      }) as typeof fs.writeSync,
    };

    const flakyLog = new DesktopAuditLog({
      logsDir,
      forbiddenRoots: [workspaceDir],
      now: () => NOW,
      fs: flakyFs,
    });

    failShort = false;
    await flakyLog.append({
      sessionLabel: 'sess-a1b2c3d4',
      agentId: 'agent-a1b2c3d4',
      operation: 'listMonitors',
      outcome: 'allowed',
    });

    failShort = true;
    await expect(
      flakyLog.append({
        sessionLabel: 'sess-a1b2c3d4',
        agentId: 'agent-a1b2c3d4',
        operation: 'click',
        outcome: 'allowed',
      }),
    ).rejects.toThrow(/completely/);

    // Simulate a dangling crash fragment, then fire concurrent appends across two instances.
    fs.appendFileSync(path.join(logsDir, FILE), '{"broken":');
    failShort = false;
    const secondWriter = new DesktopAuditLog({
      logsDir,
      forbiddenRoots: [workspaceDir],
      now: () => NOW,
    });
    await Promise.all([
      flakyLog.append({
        sessionLabel: 'sess-a1b2c3d4',
        agentId: 'agent-a1b2c3d4',
        operation: 'typeText',
        outcome: 'allowed',
      }),
      secondWriter.append({
        sessionLabel: 'sess-e5f6a7b8',
        agentId: 'agent-e5f6a7b8',
        operation: 'pressKeys',
        outcome: 'refused',
      }),
      flakyLog.append({
        sessionLabel: 'sess-c9d0e1f2',
        agentId: 'agent-c9d0e1f2',
        operation: 'scroll',
        outcome: 'allowed',
      }),
    ]);

    const lines = content().trimEnd().split('\n');
    expect(lines).toHaveLength(4);
    expect(lines.map((l) => JSON.parse(l).operation)).toEqual([
      'listMonitors',
      'typeText',
      'pressKeys',
      'scroll',
    ]);
  });

  it('sweeps only valid expired UTC dates and retries on later append when prune fails', async () => {
    expect(DEFAULT_DESKTOP_AUDIT_RETENTION_DAYS).toBe(30);
    fs.mkdirSync(logsDir, { mode: 0o700 });

    const keep = [
      'desktop-audit-2026-12-29.jsonl',
      'desktop-audit-2026-11-29.jsonl',
      'desktop-audit-2026-02-30.jsonl',
      'desktop-audit-2026-13-01.jsonl',
      'desktop-audit-2020-01-01.jsonl.bak',
      'x-desktop-audit-2020-01-01.jsonl',
      'other.log',
    ];
    const expired = [
      'desktop-audit-2026-11-28.jsonl',
      'desktop-audit-2025-01-01.jsonl',
    ];
    for (const name of [...keep, ...expired]) {
      fs.writeFileSync(path.join(logsDir, name), '');
    }

    let failUnlink = true;
    const retryFs = {
      ...fs,
      unlinkSync: ((p: fs.PathLike) => {
        if (failUnlink) {
          throw new Error('unlink-busy');
        }
        return fs.unlinkSync(p);
      }) as typeof fs.unlinkSync,
    };
    const retryLog = new DesktopAuditLog({
      logsDir,
      forbiddenRoots: [workspaceDir],
      now: () => NOW,
      fs: retryFs,
    });

    await expect(
      retryLog.append({
        sessionLabel: 'sess-a1b2c3d4',
        agentId: 'agent-a1b2c3d4',
        operation: 'listMonitors',
        outcome: 'allowed',
      }),
    ).rejects.toThrow(/unlink-busy/);

    failUnlink = false;
    await retryLog.append({
      sessionLabel: 'sess-a1b2c3d4',
      agentId: 'agent-a1b2c3d4',
      operation: 'listMonitors',
      outcome: 'allowed',
    });

    expect(fs.readdirSync(logsDir).sort()).toEqual([...keep].sort());
    for (const invalidDays of [0, -1, 1.5, Number.NaN]) {
      expect(log.prune(invalidDays)).toBe(0);
    }
  });

  posixIt(
    'r3-6: retries an outstanding failed directory sync before admitting any later write',
    async () => {
      let failFirstFileDirSync = true;
      let totalDirFsyncs = 0;
      const syncRetryFs = {
        ...fs,
        fsyncSync: ((fd: number) => {
          const st = fs.fstatSync(fd);
          if (st.isDirectory()) {
            totalDirFsyncs += 1;
            // Let logsDir creation sync succeed; fail the first daily file creation dir sync.
            if (failFirstFileDirSync && totalDirFsyncs === 2) {
              failFirstFileDirSync = false;
              throw new Error('one-shot dir fsync failure');
            }
          }
          return fs.fsyncSync(fd);
        }) as typeof fs.fsyncSync,
      };

      const syncLog = new DesktopAuditLog({
        logsDir,
        forbiddenRoots: [workspaceDir],
        now: () => NOW,
        fs: syncRetryFs,
      });

      await expect(
        syncLog.append({
          sessionLabel: 'sess-a1b2c3d4',
          agentId: 'agent-a1b2c3d4',
          operation: 'click',
          outcome: 'allowed',
        }),
      ).rejects.toThrow(/one-shot dir fsync failure/);
      // File was created on disk even though directory sync failed.
      expect(fs.existsSync(path.join(logsDir, FILE))).toBe(true);
      expect(totalDirFsyncs).toBe(2);

      // Next append MUST retry the outstanding directory sync before admitting the write.
      await syncLog.append({
        sessionLabel: 'sess-a1b2c3d4',
        agentId: 'agent-a1b2c3d4',
        operation: 'click',
        outcome: 'allowed',
      });
      expect(totalDirFsyncs).toBe(3);
      const lines = content().trimEnd().split('\n');
      expect(lines).toHaveLength(1);
    },
  );

  it('r3-11: validates and writes audit entry fields from a one-time plain copy so second getter reads cannot inject text', async () => {
    let labelReads = 0;
    let agentReads = 0;
    const getterEntry = {} as DesktopAuditEntry;
    Object.defineProperty(getterEntry, 'sessionLabel', {
      enumerable: true,
      get() {
        labelReads += 1;
        return labelReads === 1
          ? 'sess-a1b2c3d4'
          : 'ECHO-SECRET-123\n{"bad":1}';
      },
    });
    Object.defineProperty(getterEntry, 'agentId', {
      enumerable: true,
      get() {
        agentReads += 1;
        return agentReads === 1 ? 'agent-a1b2c3d4' : 'ECHO-AGENT-INJECT';
      },
    });
    Object.defineProperty(getterEntry, 'operation', {
      enumerable: true,
      value: 'click',
    });
    Object.defineProperty(getterEntry, 'outcome', {
      enumerable: true,
      value: 'allowed',
    });

    await log.append(getterEntry);
    expect(labelReads).toBe(1);
    expect(agentReads).toBe(1);
    const raw = content();
    expect(raw).not.toContain('ECHO-SECRET-123');
    expect(raw).not.toContain('ECHO-AGENT-INJECT');
    expect(JSON.parse(raw.trimEnd())).toEqual({
      time: NOW.toISOString(),
      sessionLabel: 'sess-a1b2c3d4',
      agentId: 'agent-a1b2c3d4',
      operation: 'click',
      outcome: 'allowed',
    });
  });
});
