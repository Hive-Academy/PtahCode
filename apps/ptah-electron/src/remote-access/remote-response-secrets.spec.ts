import 'reflect-metadata';
import { resolve } from 'node:path';
import sync from 'node:fs';
import fs from 'node:fs/promises';
import ts from 'typescript';
import {
  findSecretShapes,
  REMOTE_METHOD_POLICIES,
  type RemoteReachableMethod,
  type RpcResponseEnvelope,
} from '@ptah-extension/remote-access';
import { TavilySearchProvider } from '@ptah-extension/vscode-lm-tools';
import {
  canaries,
  REMOTE_LEAK_FIXTURES,
  SweepHarness,
  type InternalHandlers,
  type LeakFixture,
} from './remote-response-secrets.fixtures';

jest.mock('@ptah-extension/memory-curator', () => ({
  ...jest.requireActual('@ptah-extension/memory-curator'),
  embeddingDirectory: (canonical: string) => ({ canonical, identity: 'sweep' }),
  readEmbeddingSelection: () => ({
    revision: 1,
    config: {
      providerId: 'openai-compat',
      endpoint: 'https://example.invalid/v1',
      model: 'embed',
      dimension: 512,
    },
  }),
  configureEmbeddingWorkspace: () => true,
  embeddingSelections: () => [],
}));

jest.mock('@ptah-extension/agent-sdk', () => ({
  ...jest.requireActual('@ptah-extension/agent-sdk'),
  readSyncedClaudeSkills: async () => [
    { id: 'anthropic-skills:sweep', name: 'Sweep' },
  ],
}));

jest.mock(
  '../../../../libs/backend/rpc-handlers/src/lib/utils/skills-sh-cli',
  () => ({
    ...jest.requireActual(
      '../../../../libs/backend/rpc-handlers/src/lib/utils/skills-sh-cli',
    ),
    stageSkillsInstall: async () => ({ success: true }),
    runSkillsCli: async () => ({
      exitCode: 0,
      stdout: 'example/team@sweep 42 installs',
    }),
  }),
);

// Fail closed if a new code path bypasses a seeded CLI adapter.
jest.mock('node:child_process', () => {
  const blocked = () => {
    throw new Error('Unexpected real process invocation');
  };
  return {
    ...jest.requireActual('node:child_process'),
    exec: blocked,
    execSync: blocked,
    execFile: blocked,
    execFileSync: blocked,
    spawn: blocked,
    spawnSync: blocked,
    fork: blocked,
  };
});

// The host wires these handlers internally. Load the actual classes without
// adding public exports or pulling Jest types into the fixture table.
function handler<K extends keyof InternalHandlers>(
  file: string,
  name: K,
): InternalHandlers[K] {
  const path =
    '../../../../libs/backend/rpc-handlers/src/lib/handlers/' +
    file +
    '-rpc.handlers';
  return jest.requireActual<Pick<InternalHandlers, K>>(path)[name];
}
const internal: InternalHandlers = {
  GitWorkflowRpcHandlers: handler('git-workflow', 'GitWorkflowRpcHandlers'),
  GitChangeSetRpcHandlers: handler('git-change-set', 'GitChangeSetRpcHandlers'),
  TasksEvidenceRpcHandlers: handler(
    'tasks-evidence',
    'TasksEvidenceRpcHandlers',
  ),
  SurfaceRpcHandlers: handler('surface', 'SurfaceRpcHandlers'),
  PeerSessionRpcHandlers: handler('peer-session', 'PeerSessionRpcHandlers'),
  DiagnosticsConsentRpcHandlers: handler(
    'diagnostics-consent',
    'DiagnosticsConsentRpcHandlers',
  ),
};

const version = Object.getOwnPropertyDescriptor(process.versions, 'electron');
beforeAll(() => {
  Object.defineProperty(process.versions, 'electron', {
    configurable: true,
    value: '37.0.0',
  });
});
afterAll(() => {
  if (version) Object.defineProperty(process.versions, 'electron', version);
  else Reflect.deleteProperty(process.versions, 'electron');
});
beforeEach(() => {
  jest.replaceProperty(process, 'env', {
    ...process.env,
    HOME: '/sweep',
    USERPROFILE: '/sweep',
    CURSOR_API_KEY: 'CANARY_Cursor',
  });
  jest.spyOn(fs, 'readFile').mockResolvedValue('{}');
  jest.spyOn(fs, 'mkdtemp').mockResolvedValue('/sweep/tmp');
  jest.spyOn(fs, 'realpath').mockImplementation(async (path) => String(path));
  jest
    .spyOn(fs, 'stat')
    .mockImplementation(
      async () => ({ isDirectory: () => true }) as sync.Stats,
    );
  // Remote reads accept one regular file with a single link.
  jest.spyOn(fs, 'lstat').mockImplementation(
    async () =>
      ({
        isFile: () => true,
        isDirectory: () => false,
        isSymbolicLink: () => false,
        nlink: 1,
        dev: 1,
        ino: 2,
      }) as sync.Stats,
  );
  jest.spyOn(fs, 'readdir').mockResolvedValue([]);
  jest.spyOn(fs, 'access').mockResolvedValue(undefined);
  jest.spyOn(fs, 'writeFile').mockResolvedValue(undefined);
  jest.spyOn(fs, 'rm').mockResolvedValue(undefined);
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (
      String(url).startsWith('https://example.invalid/') &&
      init?.method === 'POST'
    ) {
      return Response.json({
        choices: [
          {
            message: {
              tool_calls: [
                {
                  type: 'function',
                  function: { name: 'ptah_connection_probe', arguments: '{}' },
                },
              ],
            },
          },
        ],
      });
    }
    throw new Error('Unexpected network request');
  });
  jest
    .spyOn(TavilySearchProvider.prototype, 'search')
    .mockResolvedValue({ results: [] });
});
afterEach(() => {
  jest.restoreAllMocks();
});

function checkLeaks(
  response: RpcResponseEnvelope,
  allow: { rule: string; path: string; reason: string }[] = [],
) {
  const wire = JSON.stringify(response);
  const found = findSecretShapes(JSON.parse(wire)).filter(
    (finding) =>
      !allow.some(
        (item) =>
          item.path === finding.path &&
          item.rule === finding.rule &&
          item.reason.trim(),
      ),
  );
  const markers = canaries.filter((value) => wire.includes(value));
  if (found.length || markers.length) {
    throw new Error('response leak: ' + JSON.stringify({ found, markers }));
  }
}

async function sweep(h: SweepHarness) {
  if (h.method === 'session:delete') {
    jest
      .spyOn(fs, 'access')
      .mockRejectedValue(new Error('No transcript directory'));
  }
  if (h.method.startsWith('file:')) {
    const bytes =
      h.method === 'file:viewBinary'
        ? Buffer.from('89504e470d0a1a0a', 'hex')
        : Buffer.from('Review');
    const stat = {
      dev: 1n,
      ino: 2n,
      nlink: 1n,
      size: BigInt(bytes.length),
      isFile: () => true,
    };
    jest.spyOn(fs, 'stat').mockResolvedValue(stat as sync.BigIntStats);
    jest.spyOn(fs, 'open').mockResolvedValue({
      stat: async (options?: { bigint?: boolean }) =>
        options?.bigint
          ? stat
          : {
              ...stat,
              dev: 1,
              ino: 2,
              nlink: 1,
              size: bytes.length,
              mode: 0o644,
            },
      close: async () => undefined,
      read: async (buffer: Buffer) => ({ bytesRead: bytes.copy(buffer) }),
      chmod: async () => undefined,
      writeFile: async () => undefined,
      sync: async () => undefined,
    } as unknown as fs.FileHandle);
    jest.spyOn(fs, 'rename').mockResolvedValue(undefined);
  }
  if (h.method.startsWith('tasks:hygiene')) {
    // A remote caller gets only text of a regular file that is on disk.
    jest.spyOn(fs, 'stat').mockImplementation(async (path) => {
      const isFile = /\.(md|ts)$/.test(String(path));
      return {
        isFile: () => isFile,
        isDirectory: () => !isFile,
      } as sync.Stats;
    });
  }
  if (h.method.startsWith('skillSynthesis:')) {
    jest.spyOn(sync, 'existsSync').mockReturnValue(true);
    jest.spyOn(sync, 'readFileSync').mockReturnValue('Review instructions');
  }
  const fixture: LeakFixture = REMOTE_LEAK_FIXTURES[h.method];
  if ('noHostSecret' in fixture)
    return tripwire(h.method, fixture.noHostSecret);
  let response: RpcResponseEnvelope;
  try {
    response = await fixture.drive(h);
  } catch (cause) {
    throw new Error('driven call did not succeed: ' + String(cause), { cause });
  }
  if (response.success !== true) {
    throw new Error('driven call did not succeed: ' + response.error);
  }
  try {
    fixture.expect(response.data);
  } catch (cause) {
    throw new Error('branch assertion failed: ' + String(cause), { cause });
  }
  checkLeaks(response, fixture.allow);
}

const files = new Map<string, ts.SourceFile>();
function source(path: string) {
  const cached = files.get(path);
  if (cached) return cached;
  const contents = sync.readFileSync(
    resolve(__dirname, '../../../..', path),
    'utf8',
  );
  const file = ts.createSourceFile(
    path,
    contents,
    ts.ScriptTarget.Latest,
    true,
  );
  files.set(path, file);
  return file;
}

// SECRET_FIELD_NAMES is exported by the policy module but not by its package barrel.
const { SECRET_FIELD_NAMES } = jest.requireActual<
  typeof import('../../../../libs/backend/remote-access/src/lib/policy/secret-shape')
>('../../../../libs/backend/remote-access/src/lib/policy/secret-shape');
const names = new Set([...SECRET_FIELD_NAMES, 'maskkeyhint', 'secret_storage']);

// Look at returned expressions, ignoring comments and whitespace between tokens.
function returnsInjectedMember(node: ts.Node): boolean {
  let result = ts.isReturnStatement(node)
    ? node.expression
    : ts.isArrowFunction(node) && !ts.isBlock(node.body)
      ? node.body
      : undefined;
  if (result) {
    while (ts.isParenthesizedExpression(result) || ts.isAwaitExpression(result))
      result = result.expression;
    if (ts.isCallExpression(result)) result = result.expression;
    while (
      ts.isPropertyAccessExpression(result) ||
      ts.isElementAccessExpression(result)
    ) {
      const owner: ts.Expression = result.expression;
      if (
        (ts.isPropertyAccessExpression(owner) ||
          ts.isElementAccessExpression(owner)) &&
        owner.expression.kind === ts.SyntaxKind.ThisKeyword
      )
        return true;
      result = owner;
    }
  }
  return ts.forEachChild(node, returnsInjectedMember) === true;
}

const scanned = new Set<string>();
function tripwire(
  method: string,
  exemption: { producers: readonly string[]; reason: string },
) {
  const producers = [...new Set(exemption.producers)];
  expect(producers.length).toBeGreaterThan(0);
  expect(exemption.reason.trim()).toBeTruthy();
  for (const path of producers) {
    const file = source(path);
    if (scanned.has(path)) continue;
    function visit(node: ts.Node) {
      if (
        (ts.isIdentifier(node) ||
          (ts.isStringLiteralLike(node) &&
            (ts.isElementAccessExpression(node.parent) ||
              ts.isComputedPropertyName(node.parent) ||
              ('name' in node.parent && node.parent.name === node)))) &&
        names.has(node.text.toLowerCase())
      ) {
        const line =
          file.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        throw new Error(path + ':' + line + ' references ' + node.text);
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
    scanned.add(path);
  }
  if (producers.length === 1) {
    let registered = false;
    function inspect(node: ts.Node) {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'registerMethod' &&
        node.arguments[0]?.getText().slice(1, -1) === method
      ) {
        registered = true;
        if (returnsInjectedMember(node.arguments[1])) {
          throw new Error('pass-through needs its producer or a drive fixture');
        }
      }
      ts.forEachChild(node, inspect);
    }
    inspect(source(producers[0]));
    if (!registered)
      throw new Error('Cannot locate registerMethod for ' + method);
  }
}

const methods = Object.keys(REMOTE_LEAK_FIXTURES) as RemoteReachableMethod[];
it('covers exactly the remotely reachable policies', () => {
  const reachable = Object.entries(REMOTE_METHOD_POLICIES)
    .filter(
      ([, policy]) =>
        policy.policy === 'shared' ||
        ('via' in policy && policy.via === 'redacted'),
    )
    .map(([method]) => method);
  expect([...methods].sort()).toEqual(reachable.sort());
});

it.each(methods)('%s remote response', (method) =>
  sweep(new SweepHarness(method, internal)),
);

it('detects the saved Gemini hint only at the leak step before 4287b84e28', async () => {
  await expect(
    sweep(new SweepHarness('auth:getEffectiveRoute', internal, 'pre-fix')),
  ).rejects.toThrow(
    /^response leak: .*nativeApiKeyStatus\.keyHint.*MASKED_HINT_PATTERN/,
  );
});

it('rejects an unseeded provider status dependency', async () => {
  // M2: the generic "driven call did not succeed" prefix alone would also
  // match an unrelated failure. Pin the actual reason the missing provider
  // status dependency produces, so this stays a test of that dependency.
  await expect(
    sweep(
      new SweepHarness('auth:getEffectiveRoute', internal, 'missing-provider'),
    ),
  ).rejects.toThrow(
    /^driven call did not succeed: Unable to read authentication status$/,
  );
});

it('keeps the storage exception out of the error envelope', async () => {
  const fixture = REMOTE_LEAK_FIXTURES['bots:get'];
  if (!('drive' in fixture)) throw new Error('bots:get must be driven');
  const response = await fixture.drive(
    new SweepHarness('bots:get', internal, 'storage-error'),
  );
  expect(response).toMatchObject({
    success: false,
    error: 'Bot storage is unavailable.',
  });
  checkLeaks(response);
  expect(() =>
    checkLeaks({ ...response, error: 'failure: CANARY_Device' }),
  ).toThrow(/^response leak/);
});

it('rejects a bare pass-through and scans the additional producer too', () => {
  const handler =
    'libs/backend/rpc-handlers/src/lib/handlers/git-rpc.handlers.ts';
  const producer =
    'libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.ts';
  const reason = 'Exercise the exemption guard';
  expect(() =>
    tripwire('git:branches', { producers: [handler], reason }),
  ).toThrow(/pass-through/);
  expect(() =>
    tripwire('git:branches', { producers: [handler, producer], reason }),
  ).toThrow(/references/);
});
