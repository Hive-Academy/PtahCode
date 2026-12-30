#!/usr/bin/env node
// One entry point for local verification. See CLAUDE.md "Verification".
//
//   npm run verify                         nx affected -t lint test typecheck --base=main
//   npm run verify -- -p shared,chat       nx run-many for those projects only
//   npm run verify -- -t test -p shared    selected targets only
//   npm run verify -- --base origin/main   another base for nx affected
//   npm run verify -- --related -p shared  inner loop: only the tests related
//                                          to the files changed since the base
//   npm run verify -- -p shared -- --skip-nx-cache   extra args go to nx
//   npm run verify -- --status             show the slot holders, the queue
//                                          and the free memory
//   node scripts/verify.mjs --exec --task <name> -- <command> [args...]
//                                          run any command under the lock
//   node scripts/verify.mjs --check-token  exit 0 when this process tree
//                                          already holds the lock
//
// Every run takes a slot of the machine-wide lock in scripts/verify-lock.mjs
// first. There are PTAH_VERIFY_SLOTS slots (default 2). A second concurrent
// run starts only while PTAH_VERIFY_MIN_FREE_GB of memory is free (default 5).
// A waiter whose lower slot limit lets later ones pass it for
// PTAH_VERIFY_MAX_WAIT_SEC (default 600) makes the lock drain until it starts.
// Lint/typecheck run with 2 Nx tasks by default (PTAH_VERIFY_LINT_PARALLEL);
// tests run with 1 Nx task and 2 Jest workers (jest.preset.js). Mixed runs
// finish lint/typecheck first, then tests, under the same lock slot.

import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parseArgs } from 'node:util';

import {
  TOKEN_ENV,
  acquire,
  describe,
  drainingTicket,
  formatGb,
  freeMemory,
  lockPaths,
  minFreeBytes,
  readHolders,
  readQueue,
  recordChild,
  slotCount,
} from './verify-lock.mjs';
import { diskStatus, lowDiskWarning } from './verify-disk.mjs';
import jestCache from './jest-cache.cjs';
import { planPhases } from './verify-args.mjs';
import { isLinkedWorktree, nxChildEnv } from './verify-nx-env.mjs';
import { observeExit, stopWithFallback } from './lib/kill-tree.mjs';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(import.meta.dirname, '..');
const log = (message) =>
  console.log(`[verify ${new Date().toISOString()}] ${message}`);

function parse(argv) {
  const separator = argv.indexOf('--');
  const own = separator === -1 ? argv : argv.slice(0, separator);
  const passthrough = separator === -1 ? [] : argv.slice(separator + 1);
  const { values } = parseArgs({
    args: own,
    options: {
      projects: { type: 'string', short: 'p', multiple: true },
      targets: { type: 'string', short: 't', multiple: true },
      base: { type: 'string', default: 'main' },
      head: { type: 'string' },
      related: { type: 'boolean', default: false },
      task: { type: 'string' },
      exec: { type: 'boolean', default: false },
      status: { type: 'boolean', default: false },
      'check-token': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  return { values, passthrough };
}

function nxCommands(values, passthrough) {
  const nxBin = path.resolve(
    path.dirname(require.resolve('nx/package.json')),
    require('nx/package.json').bin.nx,
  );
  const rawParallel = process.env.PTAH_VERIFY_LINT_PARALLEL;
  const lintParallel = rawParallel === undefined ? 2 : Number(rawParallel);
  if (!Number.isInteger(lintParallel) || lintParallel < 1)
    throw new Error('PTAH_VERIFY_LINT_PARALLEL must be a positive integer');
  return planPhases(values, passthrough, lintParallel).map((phase) => ({
    command: process.execPath,
    args: [nxBin, ...phase.args],
    task: `verify ${phase.targetList} (${phase.label})`,
  }));
}

// cmd.exe quoting for one argument. Windows needs a shell to start .cmd
// files such as npx.cmd, and Node refuses .cmd without one (CVE-2024-27980).
function quoteForCmd(arg) {
  if (/^[\w./:=,@+-]+$/.test(arg)) return arg;
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

// The PATH entry Windows would start for `command`, or null.
function resolveOnPath(command) {
  if (path.isAbsolute(command)) return existsSync(command) ? command : null;
  const extensions = path.extname(command)
    ? ['']
    : (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';');
  for (const dir of (process.env.PATH ?? '')
    .split(path.delimiter)
    .filter(Boolean)) {
    for (const ext of extensions) {
      const candidate = path.join(dir, command + ext);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

// Node puts each direct child in a kill-on-close job object on Windows, so a
// hard kill of this process also ends a node/exe child and, through the same
// mechanism, the Nx and Jest processes below it. cmd.exe breaks that chain:
// it dies, and its child survives. So cmd.exe is used only for .cmd/.bat.
function spawnCommand(command, args, env) {
  const resolved = process.platform === 'win32' ? resolveOnPath(command) : null;
  if (resolved && /\.(cmd|bat)$/i.test(resolved)) {
    const line = [command, ...args].map(quoteForCmd).join(' ');
    return spawn(line, { stdio: 'inherit', env, shell: true });
  }
  // On POSIX the child leads its own process group, so killTree() and the
  // cleanup after exit reach every descendant (e.g. of `sh -c`).
  return spawn(command, args, {
    stdio: 'inherit',
    env,
    detached: process.platform !== 'win32',
  });
}

function printStatus() {
  if (!process.env.CI)
    for (const line of diskStatus({ repoRoot })) console.log(line);
  console.log(`lock dir: ${lockPaths().dir}`);
  console.log(
    `slots: ${slotCount()}, free memory: ${formatGb(freeMemory())} (a second run needs ${formatGb(minFreeBytes())})`,
  );
  const holders = readHolders();
  if (!holders) console.log('holders: the lock directory cannot be read');
  else if (!holders.length) console.log('holders: none');
  for (const { slot, holder } of holders ?? [])
    console.log(`slot ${slot}: ${describe(holder)}`);
  const queue = readQueue();
  if (!queue.length) console.log('queue: empty');
  const now = Date.now();
  queue.forEach((ticket, i) => {
    const waited = ticket.unreadable
      ? ''
      : `, waiting ${Math.floor((now - ticket.startedAt) / 60_000)} min`;
    console.log(`queue ${i + 1}: ${describe(ticket)}${waited}`);
  });
  // Ask for each queued check with its own limit and max wait, not ours.
  const starved =
    holders &&
    queue
      .map(
        (ticket, i) =>
          typeof ticket.slots === 'number' &&
          drainingTicket({
            tickets: queue.slice(0, i),
            holders,
            slots: ticket.slots,
            maxWait: ticket.maxWait,
            now,
          }),
      )
      .find(Boolean);
  if (starved)
    console.log(
      `drain: queued checks with a higher slot limit behind ${describe(starved)} take no new slot until it starts`,
    );
}

async function main() {
  const { values, passthrough } = parse(process.argv.slice(2));
  if (values.help) {
    console.log(
      'usage: npm run verify -- [-p a,b] [-t lint,test,typecheck] [--base main] [--head ref] [-- nx args]\n' +
        '       npm run verify -- --related -p a,b [--base main] [-- jest args]\n' +
        '       node scripts/verify.mjs --status\n' +
        '       node scripts/verify.mjs --exec --task <name> -- <command> [args...]',
    );
    return 0;
  }
  if (values.status) {
    printStatus();
    return 0;
  }
  if (values['check-token']) {
    const token = process.env[TOKEN_ENV];
    return token && (readHolders() ?? []).some((h) => h.holder.token === token)
      ? 0
      : 1;
  }

  let run;
  if (values.exec) {
    if (!passthrough.length) throw new Error('--exec needs a command after --');
    run = {
      command: passthrough[0],
      args: passthrough.slice(1),
      task: passthrough.join(' '),
    };
  } else {
    run = nxCommands(values, passthrough);
  }
  const runs = Array.isArray(run) ? run : [run];
  const task = values.task ?? runs.map((phase) => phase.task).join(' then ');
  const worktree = process.cwd();
  const { env: runEnv, daemonDisabled } = values.exec
    ? { env: process.env, daemonDisabled: false }
    : nxChildEnv(
        process.env,
        // Anchor on this script's checkout, not on cwd, so a run from a
        // subdirectory still finds the root `.git` entry.
        isLinkedWorktree(
          path.resolve(import.meta.dirname, '..', '.git'),
          (entry) => statSync(entry, { throwIfNoEntry: false }),
        ),
      );

  let child = null;
  let interrupted = null;
  let settleInterruptedPhase = null;
  let interruptionTimer = null;
  const onSignal = (signal) => {
    interrupted = signal;
    if (child) {
      // The child usually got the same Ctrl-C from the console. Stop the
      // whole tree anyway for kill/SIGTERM, then release after it exits.
      const result = stopWithFallback(child, signal);
      if (!result.ok)
        log(
          `the tree stop failed for PID ${child.pid}. Descendants can still run after the lock release. Examine them with "node scripts/verify.mjs --status" and "npm run clean:stale-nx".`,
        );
      if (!result.ok && settleInterruptedPhase && !interruptionTimer) {
        interruptionTimer = setTimeout(
          () => settleInterruptedPhase?.(1),
          5_000,
        );
        interruptionTimer.unref();
      }
    } else {
      log(`${signal} while waiting. Leaving the queue.`);
      process.exit(130);
    }
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
    process.on(signal, onSignal);
  }

  const waitStart = Date.now();
  const lock = await acquire({ task, worktree, onWait: log });
  if (lock.reentrant) {
    log(`lock already held by parent ${describe(lock.entry)}`);
  } else {
    const waited = Math.round((Date.now() - waitStart) / 1000);
    log(`lock slot ${lock.slot} acquired after ${waited}s: ${task}`);
  }
  if (daemonDisabled) log('linked worktree: running Nx with NX_DAEMON=false');
  if (!lock.reentrant && !process.env.CI)
    for (const line of lowDiskWarning({ repoRoot })) log(line);

  const runStart = Date.now();
  // Every phase runs even when an earlier one failed, so one verify reports
  // all failures (as a single Nx run did). The first non-zero code wins.
  let code = 0;
  for (const phase of runs) {
    log(`starting ${phase.task}`);
    const phaseCode = await new Promise((resolve) => {
      settleInterruptedPhase = resolve;
      child = spawnCommand(phase.command, phase.args, {
        ...runEnv,
        [TOKEN_ENV]: lock.entry.token,
      });
      observeExit(child);
      if (!lock.reentrant && child.pid)
        recordChild(lock.entry, child.pid, lock.slot);
      child.on('error', (error) => {
        log(`could not start ${phase.command}: ${error.message}`);
        resolve(1);
      });
      child.on('exit', (exitCode, signal) =>
        resolve(exitCode ?? (signal ? 1 : 0)),
      );
    });
    if (interruptionTimer) clearTimeout(interruptionTimer);
    interruptionTimer = null;
    settleInterruptedPhase = null;
    // A phase leader may exit while descendants still hold its POSIX group.
    if (process.platform !== 'win32' && child?.pid) {
      try {
        process.kill(-child.pid, 0);
        process.kill(-child.pid, 'SIGTERM');
      } catch (error) {
        if (error?.code !== 'ESRCH')
          log(`process group cleanup failed: ${error}`);
      }
    }
    child = null;
    if (!code) code = phaseCode;
    if (interrupted) break;
  }
  lock.release();
  if (!lock.reentrant && !interrupted) jestCache.schedulePrune();
  const seconds = ((Date.now() - runStart) / 1000).toFixed(1);
  log(
    `${lock.reentrant ? 'done' : 'lock released'} after ${seconds}s, exit code ${code}`,
  );
  return interrupted ? 130 : code;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    log(error instanceof Error ? error.message : String(error));
    process.exit(1);
  },
);
