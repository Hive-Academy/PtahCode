import type { ElectronApplication } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import * as files from 'node:fs';
import { join } from 'node:path';

interface Options {
  userData: string;
  settings: string;
  endpoint: string;
  result: string;
  root: string;
  // Only for runs with a fake key.
  showOutput: boolean;
}
interface Scan {
  leak: boolean;
  count: number;
}
type Report = Record<
  | 'environment'
  | 'arguments'
  | 'settings'
  | 'history'
  | 'logs'
  | 'other'
  | 'result',
  Scan
>;
interface Probe {
  status(): {
    requests: number;
    questions: number;
    tools: number;
    workers: number;
    spawned: number;
    testCancel: boolean;
    testAllow: boolean;
    invalid: boolean;
    completed: number;
    failed: number;
    interrupted: number;
    files: number;
    read: number;
    bash: number;
    write: number;
  };
  startLiveChat(): void;
  disable(): void;
  scan(): Report;
}
declare global {
  var piLiveProbe: Probe;
}

// Serialized into the ephemeral Electron entry point. No Playwright-side invocation.
function install(
  { app, dialog, safeStorage, utilityProcess }: typeof import('electron'),
  opts: Options,
) {
  const fs = process.getBuiltinModule('fs');
  const path = process.getBuiltinModule('path');
  const places: Report = {
    environment: { leak: false, count: 0 },
    arguments: { leak: false, count: 0 },
    settings: { leak: false, count: 0 },
    history: { leak: false, count: 0 },
    logs: { leak: false, count: 0 },
    other: { leak: false, count: 0 },
    result: { leak: false, count: 0 },
  };
  let needles: string[] = [];
  function check(place: Scan, data: Buffer) {
    place.count++;
    place.leak ||= needles.some((value) => data.includes(value));
  }
  let invalid = false;
  let showOutput = false;
  const restart = process.env['PTAH_E2E_PI_RESTART'] === '1';
  delete process.env['PTAH_E2E_PI_RESTART'];
  // Playwright forces the plain text store. Use the keyring of the desktop.
  app.commandLine.removeSwitch('password-store');
  app.once('ready', () => {
    try {
      if (
        app.getPath('userData') !== opts.userData ||
        !safeStorage.isEncryptionAvailable() ||
        safeStorage.getSelectedStorageBackend() === 'basic_text'
      )
        throw Error();
      const file = process.env['PTAH_E2E_PI_KEY_FILE'];
      delete process.env['PTAH_E2E_PI_KEY_FILE'];
      if (!file) throw Error();
      const value = fs.readFileSync(file, 'utf8').trim();
      if (!/^[!-~]{16,8192}$/.test(value)) throw Error();
      needles = [value, Buffer.from(value).toString('base64')];
      showOutput = opts.showOutput && value.startsWith('fake-');
      if (restart) return;
      fs.writeFileSync(
        path.join(opts.userData, 'secrets.json'),
        JSON.stringify({
          'ptah.auth.provider.studio': safeStorage
            .encryptString(value)
            .toString('base64'),
        }),
        { flag: 'wx', mode: 0o600 },
      );
    } catch {
      app.exit(1);
    }
  });
  // Check all output, also when a key is split over writes.
  function logSink() {
    let tail = Buffer.alloc(0);
    return (chunk: Buffer | string) => {
      if (!needles.length) return;
      const data = Buffer.concat([tail, Buffer.from(chunk)]);
      check(places.logs, data);
      // A late detection may happen after the last in-process scan.
      if (places.logs.leak)
        fs.writeFileSync(path.join(opts.root, 'output-leak'), '1');
      tail = Buffer.from(data.subarray(-needles[1].length));
    };
  }
  for (const stream of [process.stdout, process.stderr]) {
    const inspect = logSink();
    stream.write = new Proxy(stream.write, {
      apply(write, self, args) {
        if (needles.length) {
          inspect(args[0]);
          // A key can arrive in parts, so a real run forwards nothing.
          if (!showOutput || places.logs.leak) args[0] = '';
        }
        return Reflect.apply(write, self, args);
      },
    });
  }
  const answers: {
    title: string;
    destination: string;
    buttons: string[];
    response: number;
  }[] = [];
  let liveChat = false;
  const original = dialog.showMessageBox.bind(dialog);
  dialog.showMessageBox = async (
    ...args:
      | [Electron.MessageBoxOptions]
      | [Electron.BaseWindow, Electron.MessageBoxOptions]
  ) => {
    const options = args.length === 1 ? args[0] : args[1];
    if (options.title !== 'Allow this Pi connection?')
      return args.length === 1 ? original(args[0]) : original(...args);
    const destination = options.detail?.split('\n')[1] ?? '';
    const buttons = options.buttons ?? [];
    invalid ||=
      restart ||
      destination !== opts.endpoint ||
      buttons.join('|') !== 'Cancel|Allow' ||
      answers.length !== (liveChat ? 1 : 0);
    const response = answers.length === 1 && !invalid ? 1 : 0;
    answers.push({ title: options.title, destination, buttons, response });
    return { response, checkboxChecked: false };
  };
  let requests = 0,
    spawned = 0;
  const fetchImpl = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin === new URL(opts.endpoint).origin) {
      requests++;
      if (
        invalid ||
        (!restart && answers[1]?.response !== 1) ||
        url.href !== opts.endpoint
      ) {
        invalid = true;
        return Promise.reject(Error('Unexpected Pi request'));
      }
    }
    return fetchImpl(input, init);
  };
  const pids = new Set<number>();
  const fork = utilityProcess.fork.bind(utilityProcess);
  utilityProcess.fork = (modulePath, args, options) => {
    const child = fork(modulePath, args, options);
    if (options?.serviceName === 'ptah-pi') {
      spawned++;
      child.stdout?.on('data', logSink());
      child.stderr?.on('data', logSink());
      child.once('spawn', () => {
        const pid = child.pid;
        if (!pid) {
          invalid = true;
          return;
        }
        pids.add(pid);
        try {
          check(
            places.environment,
            fs.readFileSync('/proc/' + pid + '/environ'),
          );
          check(places.arguments, fs.readFileSync('/proc/' + pid + '/cmdline'));
        } catch {
          invalid = true;
        }
      });
    }
    return child;
  };
  const history = path.join(opts.userData, 'pi', 'history');
  function counts() {
    const n = {
      files: 0,
      tools: 0,
      completed: 0,
      failed: 0,
      interrupted: 0,
      read: 0,
      bash: 0,
      write: 0,
    };
    if (!fs.existsSync(history)) return n;
    for (const file of fs.readdirSync(history)) {
      if (!file.endsWith('.jsonl')) continue;
      n.files++;
      const rows = fs
        .readFileSync(path.join(history, file), 'utf8')
        .split('\n');
      rows.pop();
      for (const row of rows) {
        const { body } = JSON.parse(row) as {
          body: {
            kind: string;
            status?: string;
            entry?: { message?: { role: string; toolName: string } };
          };
        };
        if (
          body.kind === 'end' &&
          (body.status === 'completed' ||
            body.status === 'failed' ||
            body.status === 'interrupted')
        )
          n[body.status]++;
        const msg = body.entry?.message;
        if (msg?.role === 'toolResult') n.tools++;
        if (
          msg?.role === 'toolResult' &&
          (msg.toolName === 'read' ||
            msg.toolName === 'write' ||
            msg.toolName === 'bash')
        )
          n[msg.toolName]++;
      }
    }
    return n;
  }
  function walk(dir: string) {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, item.name);
      if (item.isDirectory()) walk(file);
      if (!item.isFile()) continue;
      const group = file.startsWith(history + path.sep)
        ? places.history
        : /\.log(\.|$)|\/logs?\//i.test(file)
          ? places.logs
          : file.startsWith(opts.settings + path.sep) ||
              file.startsWith(opts.userData + path.sep + 'pi/') ||
              file === path.join(opts.userData, 'secrets.json') ||
              file === path.join(opts.userData, 'config.json')
            ? places.settings
            : places.other;
      let data: Buffer;
      try {
        data = fs.readFileSync(file);
      } catch (error) {
        // The running app can delete its own temporary files during the scan.
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }
      check(group, data);
    }
  }
  globalThis.piLiveProbe = {
    status: () => ({
      ...counts(),
      requests,
      questions: answers.length,
      spawned,
      workers: [...pids].filter((pid) => fs.existsSync('/proc/' + pid)).length,
      testCancel: answers[0]?.response === 0,
      testAllow: answers[1]?.response === 1,
      invalid: invalid || !needles.length,
    }),
    startLiveChat() {
      if (invalid || answers.length !== 1 || requests || spawned)
        throw Error('Cancel check failed');
      liveChat = true;
    },
    disable() {
      const file = path.join(opts.settings, 'settings.json');
      const data = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<
        string,
        unknown
      >;
      delete data['provider.ptah-pi.selection'];
      // The app can also store the same key as nested objects.
      const provider = data['provider'] as
        Record<string, Record<string, unknown> | undefined> | undefined;
      delete provider?.['ptah-pi']?.['selection'];
      fs.writeFileSync(file, JSON.stringify(data));
    },
    scan() {
      walk(opts.root);
      check(places.result, fs.readFileSync(opts.result));
      return places;
    },
  };
}

export function entrySource(entry: string, options: Options) {
  return `import electron from 'electron';
 (${install.toString()})(electron,${JSON.stringify(options)});
 await import(${JSON.stringify(pathToFileURL(entry).href)});
 `;
}
export function status(app: ElectronApplication) {
  return app.evaluate(() => globalThis.piLiveProbe.status());
}
export function scan(app: ElectronApplication) {
  return app.evaluate(() => globalThis.piLiveProbe.scan());
}

export type Recall = Pick<
  ReturnType<Probe['status']>,
  'completed' | 'interrupted' | 'failed' | 'tools' | 'requests'
> & { journal: string };

export function matchesRecall(saved: Recall, current: Recall, sent: boolean) {
  return (
    current.journal === saved.journal &&
    current.tools === saved.tools &&
    current.interrupted === saved.interrupted &&
    current.failed === saved.failed &&
    current.completed === saved.completed + Number(sent) &&
    current.requests === Number(sent)
  );
}

export function scanClosed(root: string, result: string, value: string): Scan {
  const needles = [value, Buffer.from(value).toString('base64')];
  const report = {
    count: 0,
    leak: files.existsSync(join(root, 'output-leak')),
  };
  function inspect(file: string) {
    const bytes = files.readFileSync(file);
    report.count++;
    report.leak ||= needles.some((needle) => bytes.includes(needle));
  }
  function visit(dir: string) {
    for (const entry of files.readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile()) inspect(file);
    }
  }
  visit(root);
  inspect(result);
  return report;
}
