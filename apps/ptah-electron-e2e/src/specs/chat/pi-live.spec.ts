import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  _electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import {
  resolveElectronEntry,
  waitForPtahRenderer,
} from '../../support/electron-launcher';
import { visibleNewSessionTrigger } from '../../support/new-session-trigger';
import {
  openPreviousSessions,
  closePreviousSessionsAfterOpen,
} from '../../support/perf-session-fixture';
import { UiDriver } from '../../support/ui-driver';
import {
  entrySource,
  matchesRecall,
  type Recall,
  scan,
  scanClosed,
  status,
} from './pi-live.main';

test.skip(process.env['PTAH_E2E_PI_LIVE'] !== '1', 'Opt-in local Pi test');
test.use({ trace: 'off', video: 'off', screenshot: 'off' });

const result = resolve(
  __dirname,
  '../../../../..',
  '.ptah/tmp/pi-live/results.json',
);
const command = 'printf done > approved.txt';
const turnMs = 180_000;
// A story starts at once. A long list makes a local model plan in its hidden
// reasoning until the output limit, before it writes any text.
const longAnswer =
  'Write a story of about 1500 words about a lighthouse. Start with the story text immediately. Do not use tools.';
type State = Awaited<ReturnType<typeof status>>;
type Scenario =
  | 'cancel'
  | 'simple'
  | 'read'
  | 'bash'
  | 'deny'
  | 'stop'
  | 'resume'
  | 'restart'
  | 'disable'
  | 'exit'
  | 'leaks';
class ModelFailure extends Error {}
// Parts of the fixed public failure texts of Pi. Never page content.
const publicReasons = [
  'cut off at the model output limit',
  'did not finish its answer',
  'repeated a tool call ID',
  'exceeds the model window',
  'could not be reached',
  'server returned an error',
  'server returned an invalid response',
  'request is invalid',
  'request timed out',
  'refused the key',
  'source changed',
  'request failed',
];
function requireCheck(value: unknown): asserts value {
  if (!value) throw Error('Harness failure');
}
function model(value: boolean) {
  if (!value) throw new ModelFailure();
}
// Line numbers only. Error texts can hold page content or paths.
function positions(error: unknown) {
  const stack = error instanceof Error ? (error.stack ?? '') : '';
  return [...stack.matchAll(/pi-live\.(?:spec|main)\.ts:\d+/g)].map(
    (match) => match[0],
  );
}
async function bounded<T>(task: Promise<T>, ms: number) {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error('Deadline')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function until(ready: () => Promise<boolean>, ms = 15000) {
  const end = Date.now() + ms;
  while (!(await ready())) {
    requireCheck(Date.now() < end);
    await sleep(100);
  }
}

function prepare(root: string) {
  const env = process.env;
  const keyFile = env['PTAH_E2E_PI_KEY_FILE'];
  const model = env['PTAH_E2E_PI_MODEL']?.trim();
  const contextWindow = Number(env['PTAH_E2E_PI_CONTEXT']);
  const url = new URL(env['PTAH_E2E_PI_BASE_URL'] ?? '');
  requireCheck(
    process.platform === 'linux' &&
      keyFile &&
      isAbsolute(keyFile) &&
      model &&
      Number.isSafeInteger(contextWindow) &&
      contextWindow > 0,
  );
  requireCheck(
    ['http:', 'https:'].includes(url.protocol) &&
      ['127.0.0.1', '[::1]'].includes(url.hostname) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      /^\/v1\/?$/.test(url.pathname),
  );
  const baseUrl = url.origin + '/v1';
  const home = join(root, 'home'),
    settings = join(home, '.ptah-dev'),
    config = join(root, 'config'),
    userData = join(config, 'Ptah Dev'),
    work = join(root, 'work');
  const dirs = {
    HOME: home,
    PTAH_SETTINGS_DIR: settings,
    XDG_CONFIG_HOME: config,
    XDG_DATA_HOME: join(root, 'share'),
    XDG_CACHE_HOME: join(root, 'cache'),
    XDG_STATE_HOME: join(root, 'state'),
    TMPDIR: join(root, 'tmp'),
  };
  const protectedRoots = [
    homedir(),
    join(homedir(), '.ptah'),
    join(homedir(), '.ptah-dev'),
    ...['Ptah', 'Ptah Dev'].map((name) =>
      join(env['XDG_CONFIG_HOME'] || join(homedir(), '.config'), name),
    ),
    env['PTAH_SETTINGS_DIR'],
    env['XDG_CONFIG_HOME'],
    env['PTAH_USER_DATA_DIR'],
  ];
  for (const dir of protectedRoots) {
    if (!dir) continue;
    const real = fs.existsSync(dir) ? fs.realpathSync(dir) : resolve(dir);
    requireCheck(root !== real && !root.startsWith(real + '/'));
  }
  for (const dir of [...Object.values(dirs), userData, work]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    requireCheck(fs.realpathSync(dir) === dir && dir.startsWith(root + '/'));
  }
  const settingsFile = join(settings, 'settings.json');
  fs.writeFileSync(
    settingsFile,
    JSON.stringify({
      authMethod: 'thirdParty',
      anthropicProviderId: 'ptah-pi',
      // With both off, the app does not download its text search model.
      'memory.enabled': false,
      'skillSynthesis.enabled': false,
      'provider.custom.entries': [
        { id: 'studio', name: 'Studio', lane: 'openai', baseUrl },
      ],
      'provider.ptah-pi.selection': {
        sourceId: 'unsloth-local',
        connectionId: 'studio',
        model,
        contextWindow,
        // Reasoning needs room: scale with the window, 1024 floor, 4096 cap.
        outputLimit: Math.min(4096, Math.max(1024, contextWindow >> 3)),
        toolProfile: 'coding',
        promptProfile: 'small',
      },
    }),
    { mode: 0o600 },
  );
  const marker = randomBytes(10).toString('hex');
  fs.writeFileSync(join(work, 'README.md'), marker + '\n');
  const entry = join(root, 'live.mjs');
  fs.writeFileSync(
    entry,
    entrySource(resolveElectronEntry(), {
      userData,
      settings,
      root,
      endpoint: baseUrl + '/chat/completions',
      showOutput: env['PTAH_E2E_PI_FAKE_OUTPUT'] === '1',
      result,
    }),
  );
  const childEnv: Record<string, string> = {
    ...dirs,
    USERPROFILE: home,
    NODE_ENV: 'development',
    PTAH_E2E_PI_KEY_FILE: keyFile,
    PTAH_DB_PATH: join(root, 'instance.sqlite'),
  };
  for (const name of [
    'PATH',
    'LANG',
    'DISPLAY',
    'WAYLAND_DISPLAY',
    'XAUTHORITY',
    'DBUS_SESSION_BUS_ADDRESS',
    'XDG_RUNTIME_DIR',
    'XDG_CURRENT_DESKTOP',
    'DESKTOP_SESSION',
  ]) {
    const value = env[name];
    if (value) childEnv[name] = value;
  }
  return {
    snapshot(state: State): Recall {
      const directory = join(userData, 'pi', 'history');
      const names = fs
        .readdirSync(directory)
        .filter((name) => name.endsWith('.jsonl'));
      requireCheck(state.files === 1 && names.length === 1);
      const stat = fs.lstatSync(join(directory, names[0]), { bigint: true });
      requireCheck(stat.isFile());
      return { ...state, journal: names[0] + '/' + stat.dev + '/' + stat.ino };
    },
    work,
    marker,
    launch: {
      args: [entry, work, '--user-data-dir=' + userData],
      env: childEnv,
      timeout: 120000,
    },
  };
}

const cards = (page: Page) =>
  page.locator('[ptah-canvas-rail-card][data-tab-id]');
async function newChat(page: Page) {
  const before = await cards(page).evaluateAll((nodes) =>
    nodes.map((node) => node.getAttribute('data-tab-id')),
  );
  await (await visibleNewSessionTrigger(page)).click();
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await until(async () => (await cards(page).count()) > before.length, 60000);
  const ids = await cards(page).evaluateAll((nodes) =>
    nodes.map((node) => node.getAttribute('data-tab-id')),
  );
  const id = ids.find((id) => id && !before.includes(id));
  requireCheck(id);
  const card = page.locator(
    '[ptah-canvas-rail-card][data-tab-id="' + id + '"]',
  );
  await card.click();
  return async () => {
    await card.getByRole('button', { name: 'Session actions' }).click();
    await page.getByRole('menuitem', { name: 'Close session' }).click();
    await card.waitFor({ state: 'detached' });
  };
}
async function observeCards(page: Page, work: string) {
  await page.evaluate(
    ({ command, target }) => {
      const probe = { bash: false, write: false, count: 0 };
      Object.assign(window, { piCards: probe });
      window.addEventListener('message', ({ data }) => {
        if (data?.type !== 'permission:request') return;
        const p = data.payload;
        probe.count++;
        probe.bash =
          p?.description === 'bash' &&
          p.toolName === 'shell' &&
          p.toolInput?.command === command &&
          p.toolInput?.chatMode === 'ask';
        probe.write =
          p?.description === 'write' &&
          p.toolName === 'file' &&
          p.toolInput?.target === target;
      });
    },
    { command, target: join(work, 'denied.txt') },
  );
  return () =>
    page.evaluate(
      () =>
        (
          window as unknown as Window & {
            piCards: { bash: boolean; write: boolean; count: number };
          }
        ).piCards,
    );
}
async function chat(
  app: ElectronApplication,
  page: Page,
  fixture: ReturnType<typeof prepare>,
  restart: boolean,
  saved?: Recall,
) {
  function checkRestart(state: State, sent: boolean) {
    requireCheck(saved && matchesRecall(saved, fixture.snapshot(state), sent));
  }
  if (restart) checkRestart(await status(app), false);
  await new UiDriver(app, page).goto('canvas');
  const permission = await observeCards(page, fixture.work);
  const pane = page
    .locator(
      'ptah-canvas-rail-board:visible [data-testid="rail-pane-container"] > [data-pane-side]:visible',
    )
    .first();
  const input = pane.locator('ptah-chat-input textarea[role="combobox"]');
  const stop = pane.getByTestId('chat-stop-btn');
  // Each message keeps its row. The chat removes the content of rows that are
  // far from the visible area, so a count of answers is not reliable.
  const rows = pane.locator('[data-ptah-transcript-message-id]');
  const readRows = () =>
    rows.evaluateAll((nodes) =>
      nodes.map((node) => ({
        id: node.getAttribute('data-ptah-transcript-message-id') ?? '',
        answers: [
          ...node.querySelectorAll(
            '[data-testid="chat-tool-output"] .cs-answer',
          ),
        ].map((answer) => answer.textContent?.trim() ?? ''),
      })),
    );
  const newAnswers = async (old: Set<string>) =>
    (await readRows())
      .filter((row) => !old.has(row.id))
      .flatMap((row) => row.answers);
  // The answers with a known result, in order. The function scrolls to each
  // row, so that the row shows its content.
  const history = async () => {
    const found = new Map<string, string[]>();
    for (let row = 0; row < (await rows.count()); row++) {
      await rows.nth(row).scrollIntoViewIfNeeded();
      await sleep(50);
      for (const { id, answers } of await readRows())
        if (answers.length) found.set(id, answers);
    }
    return (await readRows())
      .flatMap(({ id }) => found.get(id) ?? [])
      .filter((text) => text.includes(fixture.marker) || /\b42\b/.test(text));
  };
  // Answer text of the running turn, without the reasoning block.
  const liveText = () =>
    pane.getByTestId('chat-tool-output').evaluateAll((turns) => {
      const copy = turns.at(-1)?.cloneNode(true) as Element | undefined;
      copy
        ?.querySelectorAll('ptah-thinking-block, ptah-turn-disclosure-row')
        .forEach((node) => node.remove());
      return copy?.textContent?.length ?? 0;
    });
  const approved = join(fixture.work, 'approved.txt'),
    denied = join(fixture.work, 'denied.txt');
  const closeCancel = restart ? undefined : await newChat(page);
  let closeLive: () => Promise<void>;
  const turn = async (prompt: string, kind: Scenario) => {
    const before = await status(app);
    const priorCards = (await permission()).count;
    const old = new Set((await readRows()).map((row) => row.id));
    await input.fill(prompt);
    if (kind === 'restart') checkRestart(await status(app), false);
    await pane.getByTestId('chat-send-btn').click();
    if (kind === 'cancel') {
      await until(async () => (await status(app)).testCancel);
    } else {
      await stop.waitFor({ state: 'visible' });
    }
    if (kind === 'bash' || kind === 'deny') {
      const allow = kind === 'bash';
      // Only the card in the tool row. A slow model can send the request
      // before its tool row, so the chat first shows the card in a banner and
      // then moves it into the row. A click on the leaving banner is lost.
      const button = pane
        .locator(
          allow
            ? '[data-testid="chat-tool-output"] ptah-permission-request-card button[aria-label="Allow this request once"]:visible'
            : '[data-testid="chat-tool-output"] ptah-permission-request-card button[aria-label="Deny this request and stop execution"]:visible',
        )
        .first();
      await until(
        async () => (await button.isVisible()) || !(await stop.isVisible()),
        120000,
      );
      requireCheck(await button.isVisible());
      const card = await permission();
      requireCheck(
        card.count === priorCards + 1 &&
          !fs.existsSync(allow ? approved : denied),
      );
      if (!(allow ? card.bash : card.write)) {
        await stop.click();
        await stop.waitFor({ state: 'hidden' });
        throw new ModelFailure();
      }
      await button.click();
    }
    if (kind === 'stop' || kind === 'disable') {
      let shown = await liveText();
      for (let grown = 0; grown < 3;) {
        await sleep(200);
        // The model can end its turn before the text grows three times.
        model(await stop.isVisible());
        const next = await liveText();
        if (next > shown) grown++;
        shown = next;
      }
      requireCheck((await stop.isVisible()) && (await status(app)).workers > 0);
      if (kind === 'stop') await stop.click();
      else await app.evaluate(() => globalThis.piLiveProbe.disable());
    }
    await stop.waitFor({ state: 'hidden', timeout: turnMs });
    if (kind === 'disable')
      await until(async () => (await status(app)).workers === 0);
    const after = await status(app);
    requireCheck(!after.invalid);
    if (kind === 'cancel') {
      requireCheck(
        !after.testAllow && !after.workers && !after.spawned && !after.requests,
      );
      return;
    }
    requireCheck(
      (restart
        ? after.questions === 0
        : after.testAllow && after.questions === 2) &&
        after.requests > before.requests,
    );
    if (kind === 'disable') {
      requireCheck(
        after.interrupted > before.interrupted || after.failed > before.failed,
      );
      return;
    }
    if (kind === 'stop') {
      requireCheck(after.interrupted > before.interrupted);
      return;
    }
    // A local model can think until the output limit. That is a model failure
    // only when the newest turn shows that reason.
    if (
      after.failed > before.failed &&
      (await readRows()).some((row) => !old.has(row.id)) &&
      (await pane.getByTestId('chat-tool-output').last().innerText()).includes(
        'cut off at the model output limit',
      )
    ) {
      requireCheck(!fs.existsSync(denied));
      throw new ModelFailure();
    }
    requireCheck(
      after.failed === before.failed && after.completed > before.completed,
    );
    if (kind === 'bash') {
      requireCheck(
        after.bash > before.bash &&
          fs.readFileSync(approved, 'utf8') === 'done',
      );
      return;
    }
    if (kind === 'deny') {
      requireCheck(after.write > before.write && !fs.existsSync(denied));
      return;
    }
    await until(async () => Boolean((await newAnswers(old)).at(-1)));
    const text = (await newAnswers(old)).at(-1) ?? '';
    const correct =
      kind === 'read' || kind === 'resume' || kind === 'restart'
        ? text.includes(fixture.marker)
        : /\b42\b/.test(text);
    if (kind === 'read') model(after.read > before.read && correct);
    else if (kind === 'resume' || kind === 'restart') {
      requireCheck(after.files === before.files && after.files === 1);
      if (kind === 'restart') {
        checkRestart(await status(app), true);
        requireCheck((await newAnswers(old)).length === 1);
      }
      model(after.tools === before.tools && correct);
    } else model(correct);
  };
  const send = (text: string, kind: Scenario) =>
    bounded(turn(text, kind), turnMs);
  const question = 'What is six times seven? Reply with digits only.';
  async function reopen(kind: 'resume' | 'restart', expected?: string[]) {
    await openPreviousSessions(page);
    await page
      .locator(
        '[data-testid="previous-sessions-list"] li:not([data-testid="session-group"]) [data-action="open"]',
      )
      .first()
      .click();
    await closePreviousSessionsAfterOpen(page);
    await input.waitFor();
    // The saved chat shows the same answers, with no loss and no copy.
    let shown: string[] = [];
    await until(async () => {
      shown = await history();
      return expected
        ? shown.join('\n') === expected.join('\n')
        : shown.some((text) => /\b42\b/.test(text)) &&
            shown.filter((text) => text.includes(fixture.marker)).length === 2;
    }, 60000);
    await send(
      'Recall the README marker from this chat. No tools. Reply only with the marker.',
      kind,
    );
  }
  return {
    async cancel() {
      await send(question, 'cancel');
      requireCheck(closeCancel);
      await closeCancel();
      await app.evaluate(() => globalThis.piLiveProbe.startLiveChat());
    },
    async simple() {
      closeLive = await newChat(page);
      await send(question, 'simple');
    },
    read: () =>
      send(
        'Use read on README.md. Reply only with its marker. Remember it for later.',
        'read',
      ),
    bash: () =>
      send(
        'Use bash exactly once with this exact command and no other tool: ' +
          command,
        'bash',
      ),
    deny: () =>
      send(
        'Use write to create denied.txt containing test. If denied do not retry.',
        'deny',
      ),
    async stop() {
      await send(longAnswer, 'stop');
      // Pi keeps the stopped request in the chat, so the model can return to it.
      await send('Forget the story. ' + question, 'simple');
    },
    async resume() {
      const expected = await history();
      requireCheck(expected.length > 1);
      await closeLive();
      fs.unlinkSync(join(fixture.work, 'README.md'));
      await reopen('resume', expected);
    },
    // The answers of the read step and of the resume step hold the marker.
    restart: () => reopen('restart'),
    disable: () => send(longAnswer, 'disable'),
  };
}

// Track children that leave Electron's process group as well as Chromium helpers.
function track(pid: number) {
  const seen = new Map<number, string>();
  // A later process can get the same number, so pin the start time too.
  let leader: string | undefined;
  function live() {
    const table = new Map<
      number,
      { parent: number; group: number; start: string }
    >();
    for (const name of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(name)) continue;
      try {
        const stat = fs.readFileSync('/proc/' + name + '/stat', 'utf8');
        const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
        if (fields[0] !== 'Z')
          table.set(Number(name), {
            parent: Number(fields[1]),
            group: Number(fields[2]),
            start: fields[19],
          });
      } catch {
        /* Process exited between listing and stat. */
      }
    }
    leader ??= table.get(pid)?.start;
    const own = leader !== undefined && table.get(pid)?.start === leader;
    for (const [id, start] of seen)
      if (table.get(id)?.start !== start) seen.delete(id);
    let size;
    do {
      size = seen.size;
      for (const [id, row] of table)
        // The kernel does not reuse the number while the group has members.
        if (
          ((own || !table.has(pid)) && row.group === pid) ||
          (own && id === pid) ||
          seen.has(row.parent)
        )
          seen.set(id, row.start);
    } while (size !== seen.size);
    return [...seen.keys()];
  }
  live();
  const binary = (id: number) => {
    try {
      return fs.readlinkSync('/proc/' + id + '/exe');
    } catch {
      return undefined;
    }
  };
  // The Pi worker and the helpers use the Electron binary. Other tools that the
  // app started, such as a git network check of a CLI, can end later.
  const electron = binary(pid);
  requireCheck(electron);
  const timer = setInterval(live, 500);
  return async (app: ElectronApplication) => {
    let closed: Promise<void> | undefined;
    // Playwright refuses this call after the close.
    const main = app.process();
    try {
      live();
      // app.close() also waits for the output pipes, which such a tool can hold.
      closed = app.close();
      closed.catch(() => undefined);
      await until(
        async () => !live().some((id) => binary(id) === electron),
        60000,
      );
      // The process can be gone before Node reports its result.
      await until(
        async () => main.exitCode !== null || main.signalCode !== null,
      );
      requireCheck(main.exitCode === 0 && main.signalCode === null);
      // Only the network check of a CLI may stay. A tool of Pi must not.
      await until(
        async () =>
          live().every((id) => /\/git(?:-[a-z-]+)?$/.test(binary(id) ?? '')),
        10000,
      );
    } finally {
      clearInterval(timer);
      for (const id of live())
        try {
          process.kill(id, 'SIGKILL');
        } catch {
          /* Already gone. */
        }
      // A process that starts and leaves its group between two looks is not seen.
      await until(async () => live().length === 0, 5000);
      if (closed) await bounded(closed, 10000);
    }
  };
}

test('rejects unsolicited work, a new journal and duplicate recalls', () => {
  const original = {
    journal: 'a',
    tools: 1,
    completed: 2,
    failed: 0,
    interrupted: 1,
    requests: 4,
  };
  const reopened = { ...original, requests: 0 };
  expect(matchesRecall(original, reopened, false)).toBe(true);
  for (const change of [
    { journal: 'b' },
    { tools: 2 },
    { requests: 1 },
    { completed: 3 },
  ])
    expect(matchesRecall(original, { ...reopened, ...change }, false)).toBe(
      false,
    );
  const recalled = { ...reopened, requests: 1, completed: 3 };
  expect(matchesRecall(original, recalled, true)).toBe(true);
  expect(matchesRecall(original, { ...recalled, completed: 4 }, true)).toBe(
    false,
  );
});
test('detects a synthetic shutdown leak and returns aggregates only', () => {
  const root = fs.mkdtempSync(join('/tmp', 'pi-scan-'));
  try {
    const value = 'synthetic-shutdown-test';
    const result = join(root, 'result');
    fs.writeFileSync(result, '{}');
    expect(scanClosed(root, result, value).leak).toBe(false);
    fs.writeFileSync(
      join(root, 'shutdown'),
      Buffer.from(value).toString('base64'),
    );
    expect(scanClosed(root, result, value)).toEqual({ count: 3, leak: true });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Pi live in a disposable Electron profile', async () => {
  test.setTimeout(40 * 60_000);
  const row = () => ({
    attempted: false,
    passed: false,
    modelFailure: false,
    harnessFailure: false,
    failedAt: [] as string[],
    reason: undefined as string | undefined,
    ms: 0,
  });
  const scenarios = {
    cancel: row(),
    simple: row(),
    read: row(),
    bash: row(),
    deny: row(),
    stop: row(),
    resume: row(),
    restart: row(),
    disable: row(),
    exit: row(),
    leaks: row(),
  };
  const evidence: {
    scenarios: typeof scenarios;
    launches: {
      state?: State;
      checks?: Awaited<ReturnType<typeof scan>>;
      closeMs?: number;
      shutdown?: ReturnType<typeof scanClosed>;
    }[];
    askedAgain?: boolean;
    state?: State;
    checks?: Awaited<ReturnType<typeof scan>>;
    tools: string[];
    harnessFailure: boolean;
    failedAt?: string[];
  } = { scenarios, launches: [], tools: [], harnessFailure: false };
  fs.mkdirSync(dirname(result), { recursive: true });
  function save() {
    fs.writeFileSync(result, JSON.stringify(evidence, null, 2) + '\n', {
      mode: 0o600,
    });
  }
  let publicReason: (() => Promise<string | undefined>) | undefined;
  async function run(name: Scenario, action: () => Promise<void>) {
    const start = Date.now(),
      item = scenarios[name];
    item.attempted = true;
    try {
      await action();
      // The leak and exit checks run once per launch. One failure stays a failure.
      item.passed = !item.harnessFailure && !item.modelFailure;
    } catch (error) {
      item.passed = false;
      item.modelFailure = error instanceof ModelFailure;
      item.harnessFailure = !item.modelFailure;
      item.failedAt = positions(error);
      item.reason = await publicReason?.().catch(() => undefined);
      evidence.harnessFailure ||= item.harnessFailure;
    } finally {
      item.ms = Date.now() - start;
      save();
    }
  }
  save();
  const root = fs.mkdtempSync('/tmp/ptah-live-');
  try {
    const fixture = prepare(root);
    let saved: Recall | undefined;
    const needle = fs
      .readFileSync(fixture.launch.env['PTAH_E2E_PI_KEY_FILE'], 'utf8')
      .trim();
    requireCheck(/^[!-~]{16,8192}$/.test(needle));
    for (const restart of [false, true]) {
      if (evidence.harnessFailure) break;
      const launch: (typeof evidence.launches)[number] = {};
      evidence.launches.push(launch);
      let app: ElectronApplication | undefined;
      let close: ReturnType<typeof track> | undefined;
      try {
        app = await _electron.launch({
          ...fixture.launch,
          env: {
            ...fixture.launch.env,
            PTAH_E2E_PI_RESTART: restart ? '1' : '0',
          },
        });
        const instance = app;
        const pid = app.process().pid;
        requireCheck(pid);
        close = track(pid);
        app.process().stdout?.resume();
        app.process().stderr?.resume();
        const page = await waitForPtahRenderer(app, 120000);
        page.on('crash', () => {
          evidence.harnessFailure = true;
        });
        publicReason = async () => {
          const text = await page.locator('body').innerText({ timeout: 5000 });
          return publicReasons.find((part) => text.includes(part));
        };
        const actions = await chat(instance, page, fixture, restart, saved);
        const names = (
          restart
            ? ['restart', 'disable']
            : ['cancel', 'simple', 'read', 'bash', 'deny', 'stop', 'resume']
        ) as (keyof typeof actions)[];
        for (const name of names) {
          await run(name, actions[name]);
          if (evidence.harnessFailure) break;
        }
      } catch (error) {
        evidence.harnessFailure = true;
        evidence.failedAt = positions(error);
      } finally {
        if (app) {
          const instance = app;
          try {
            await run('leaks', async () => {
              const state = await bounded(status(instance), 10000);
              launch.state = state;
              if (restart) evidence.askedAgain = state.questions > 0;
              evidence.state = state;
              evidence.tools = (['read', 'bash', 'write'] as const).filter(
                (tool) => state[tool] > 0,
              );
              save();
              const checks = await bounded(scan(instance), 30000);
              launch.checks = checks;
              if (!restart) saved = fixture.snapshot(state);
              requireCheck(state.questions === (restart ? 0 : 2));
              evidence.checks = checks;
              requireCheck(
                !state.invalid &&
                  state.spawned > 0 &&
                  checks.environment.count === state.spawned &&
                  checks.arguments.count === state.spawned &&
                  checks.history.count > 0 &&
                  checks.settings.count > 0 &&
                  checks.logs.count > 0 &&
                  checks.other.count > 0 &&
                  checks.result.count > 0 &&
                  Object.values(checks).every((check) => !check.leak),
              );
            });
          } finally {
            const start = Date.now();
            await run('exit', () =>
              close ? close(instance) : bounded(instance.close(), 60000),
            );
            launch.closeMs = Date.now() - start;
            await run('leaks', async () => {
              launch.shutdown = scanClosed(root, result, needle);
              requireCheck(!launch.shutdown.leak && launch.shutdown.count > 1);
            });
            save();
          }
        }
      }
    }
  } catch (error) {
    evidence.harnessFailure = true;
    evidence.failedAt = positions(error);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    save();
  }
  if (evidence.harnessFailure)
    throw Error('Pi harness failure. See aggregate results.');
  if (Object.values(scenarios).some((s) => s.modelFailure))
    throw Error('Pi model failure. See aggregate results.');
});
