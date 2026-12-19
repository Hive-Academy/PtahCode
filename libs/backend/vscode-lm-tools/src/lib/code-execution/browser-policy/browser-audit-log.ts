/**
 * Audit log of browser actions on a real profile: one JSON line per event in
 * `browser-audit-YYYY-MM-DD.jsonl` (UTC date).
 *
 * The record is built field by field, so cookies, headers and page bodies can
 * never reach the file. Writing is synchronous: the line is on disk before the
 * action starts.
 */

import { createHash } from 'node:crypto';
import * as nodeFs from 'node:fs';
import * as path from 'node:path';
import type { BrowserSessionKind, BrowserTool } from './browser-policy.types';
import { parseHttpUrl } from './origin-pattern';

export type BrowserAuditDecision =
  | 'allowed'
  | 'denied'
  | 'approved'
  | 'rejected'
  /** A navigation that already happened, reported by the browser. */
  | 'observed';

export interface BrowserAuditEvent {
  readonly sessionKind: BrowserSessionKind;
  readonly tool: BrowserTool | 'navigation';
  readonly decision: BrowserAuditDecision;
  readonly rule: string;
  readonly url?: string;
  readonly profileId?: string;
  readonly credentialKind?: string;
  readonly sessionId?: string;
  readonly agentId?: string;
  readonly phaseKind?: string;
  readonly popup?: boolean;
  readonly selector?: string;
  /** Text of `type`. Only the start and a hash are written. */
  readonly text?: string;
  /** Source of `evaluate`. Written in full. */
  readonly expression?: string;
}

export type BrowserAuditFs = Pick<
  typeof nodeFs,
  | 'mkdirSync'
  | 'openSync'
  | 'fstatSync'
  | 'fchmodSync'
  | 'writeSync'
  | 'closeSync'
  | 'readdirSync'
  | 'unlinkSync'
>;

export interface BrowserAuditLogDeps {
  /** Must be outside every workspace. */
  readonly logsDir: string;
  readonly now?: () => Date;
  readonly fs?: BrowserAuditFs;
}

const FILE_NAME = /^browser-audit-(\d{4}-\d{2}-\d{2})\.jsonl$/;
const TEXT_PREVIEW_LENGTH = 200;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Removes query, fragment and credentials. `data:` bodies are dropped too. */
export function auditUrl(url: string): string {
  if (url === 'about:blank') return url;
  const parsed = parseHttpUrl(url);
  if (parsed) return `${parsed.origin}${parsed.pathname}`;
  return URL.canParse(url) ? new URL(url).protocol : '(invalid url)';
}

function dayOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export class BrowserAuditLog {
  private readonly logsDir: string;
  private readonly now: () => Date;
  private readonly fs: BrowserAuditFs;

  constructor(deps: BrowserAuditLogDeps) {
    this.logsDir = deps.logsDir;
    this.now = deps.now ?? ((): Date => new Date());
    this.fs = deps.fs ?? nodeFs;
  }

  /** THROWS when the line was not written. The caller must then deny the action. */
  append(event: BrowserAuditEvent): void {
    const time = this.now();
    const line = Buffer.from(
      `${JSON.stringify(this.toRecord(event, time))}\n`,
      'utf8',
    );
    this.fs.mkdirSync(this.logsDir, { recursive: true, mode: 0o700 });
    const { O_APPEND, O_CREAT, O_WRONLY, O_NOFOLLOW } = nodeFs.constants;
    const fd = this.fs.openSync(
      path.join(this.logsDir, `browser-audit-${dayOf(time)}.jsonl`),
      // A symlink (for example to /dev/null) must not swallow the log. Windows
      // has no O_NOFOLLOW.
      O_APPEND | O_CREAT | O_WRONLY | (O_NOFOLLOW ?? 0),
      0o600,
    );
    try {
      const stat = this.fs.fstatSync(fd);
      if (!stat.isFile()) throw new Error('The audit log is not a file.');
      if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) {
        this.fs.fchmodSync(fd, 0o600);
      }
      if (this.fs.writeSync(fd, line) !== line.length) {
        throw new Error('The audit log line was not written completely.');
      }
    } finally {
      this.fs.closeSync(fd);
    }
  }

  /**
   * Deletes audit files that are more than `days` days old and returns their
   * number. An invalid `days` deletes nothing.
   */
  prune(days: number): number {
    if (!Number.isInteger(days) || days < 1) return 0;
    const oldestKept = dayOf(new Date(this.now().getTime() - days * DAY_MS));
    let removed = 0;
    for (const name of this.fileNames()) {
      const day = FILE_NAME.exec(name)?.[1];
      if (day === undefined || day >= oldestKept) continue;
      this.fs.unlinkSync(path.join(this.logsDir, name));
      removed++;
    }
    return removed;
  }

  private fileNames(): string[] {
    try {
      return this.fs.readdirSync(this.logsDir);
    } catch (error: unknown) {
      // No directory means no log was written yet.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }

  private toRecord(
    event: BrowserAuditEvent,
    time: Date,
  ): Record<string, unknown> {
    return {
      time: time.toISOString(),
      sessionId: event.sessionId,
      agentId: event.agentId,
      credentialKind: event.credentialKind,
      sessionKind: event.sessionKind,
      phaseKind: event.phaseKind,
      profileId: event.profileId,
      tool: event.tool,
      origin:
        event.url === undefined ? undefined : parseHttpUrl(event.url)?.origin,
      url: event.url === undefined ? undefined : auditUrl(event.url),
      popup: event.popup,
      selector: event.selector,
      ...(event.text === undefined
        ? {}
        : {
            text: event.text.slice(0, TEXT_PREVIEW_LENGTH),
            textLength: event.text.length,
            textSha256: createHash('sha256').update(event.text).digest('hex'),
          }),
      expression: event.expression,
      decision: event.decision,
      rule: event.rule,
    };
  }
}
