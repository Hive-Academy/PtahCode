/**
 * Source-under-test: `McpIntentStore` v2 (TASK_2026_853, D-1).
 *
 * Every case uses a temp store path and temp workspace roots carrying a `.ptah`
 * marker. This takes precedence over a marker in the parent temp directory.
 */

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { dirname, join, relative } from 'path';
import {
  mcpApprovalFingerprint,
  type McpServerConfig,
} from '@ptah-extension/shared';
import {
  MCP_INTENT_VERSION,
  McpIntentPersistError,
  McpIntentScopeError,
  McpIntentStore,
  defaultMcpIntentPath,
  isMcpIntentServable,
  mcpIntentWorkspaceKey,
  type HarnessMcpIntent,
} from './mcp-intent-store';

const stdio: McpServerConfig = { type: 'stdio', command: 'node' };
const http: McpServerConfig = { type: 'http', url: 'https://example.test' };
/** A remote intent whose headers pull a variable of the host (#1569). */
const httpWithVars: McpServerConfig = {
  type: 'http',
  url: 'https://example.test/in',
  headers: { Authorization: 'Bearer ${T}' },
};
/**
 * The same remote request with a LITERAL header value and no `${VAR}`
 * reference, so {@link mcpApprovalNeeded} is false and two of them share one
 * fingerprint (#1569).
 */
const httpWithHeader = (value: string): McpServerConfig => ({
  type: 'http',
  url: 'https://example.test/in',
  headers: { Authorization: value },
});
const stdioWith = (token: string): McpServerConfig => ({
  type: 'stdio',
  command: 'node',
  args: ['server.js'],
  env: { TOKEN: token },
});

describe('McpIntentStore (v2)', () => {
  let tmp: string;
  let storePath: string;
  let wsA: string;
  let wsB: string;
  let store: McpIntentStore;

  const workspace = (name: string): string => {
    const root = join(tmp, name);
    mkdirSync(join(root, '.ptah'), { recursive: true });
    return root;
  };

  const readRaw = (): Record<string, unknown> =>
    JSON.parse(readFileSync(storePath, 'utf-8'));

  const writeRaw = (content: string): void => {
    mkdirSync(dirname(storePath), { recursive: true });
    writeFileSync(storePath, content, 'utf-8');
  };

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'mcp-intent-store-'));
    storePath = join(tmp, 'home', '.ptah', 'mcp-installed.json');
    wsA = workspace('a');
    wsB = workspace('b');
    store = new McpIntentStore(storePath);
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  describe('defaultMcpIntentPath', () => {
    const original = process.env['PTAH_MCP_INTENT_PATH'];

    afterEach(() => {
      if (original === undefined) delete process.env['PTAH_MCP_INTENT_PATH'];
      else process.env['PTAH_MCP_INTENT_PATH'] = original;
    });

    it('resolves a non-blank override and uses it for default construction', () => {
      const override = join(tmp, 'overrides', 'intents.json');
      process.env['PTAH_MCP_INTENT_PATH'] =
        `  ${relative(process.cwd(), override)}  `;
      expect(defaultMcpIntentPath(tmp)).toBe(override);

      new McpIntentStore().record({
        provenance: 'user',
        serverKey: 'fixture',
        registryName: 'fixture',
        config: stdio,
        targets: ['vscode'],
        scope: 'workspace',
        workspaceRoot: wsA,
      });
      expect(new McpIntentStore(override).listFor(wsA)).toHaveLength(1);
    });

    it('uses the home-directory path when the override is absent or blank', () => {
      delete process.env['PTAH_MCP_INTENT_PATH'];
      expect(defaultMcpIntentPath(tmp)).toBe(
        join(tmp, '.ptah', 'mcp-installed.json'),
      );
      process.env['PTAH_MCP_INTENT_PATH'] = '   ';
      expect(defaultMcpIntentPath(tmp)).toBe(
        join(tmp, '.ptah', 'mcp-installed.json'),
      );
    });
  });

  describe('round trip', () => {
    it('persists the exact v2 shape for a workspace record', () => {
      store.record({
        provenance: 'user',
        serverKey: 'github',
        registryName: 'io.github/github',
        config: stdio,
        targets: ['claude', 'vscode'],
        scope: 'workspace',
        workspaceRoot: wsA,
      });

      const raw = readRaw();
      expect(MCP_INTENT_VERSION).toBe(2);
      expect(raw).toEqual({
        version: 2,
        servers: {
          github: {
            registryName: 'io.github/github',
            installedAt: expect.any(String),
            workspaces: {
              [mcpIntentWorkspaceKey(wsA)]: {
                root: wsA,
                targets: ['claude', 'vscode'],
                config: stdio,
              },
            },
          },
        },
        retired: {},
      });
      expect(new McpIntentStore(storePath).listFor(wsA)).toEqual([
        {
          serverKey: 'github',
          registryName: 'io.github/github',
          config: stdio,
          targets: ['claude', 'vscode'],
          scope: 'workspace',
          workspaceKey: mcpIntentWorkspaceKey(wsA),
        },
      ]);
    });

    it('persists a global record under `global`', () => {
      store.record({
        provenance: 'user',
        serverKey: 'fetch',
        registryName: 'r/fetch',
        config: http,
        targets: ['codex'],
        scope: 'global',
      });

      const servers = readRaw()['servers'] as Record<string, unknown>;
      expect(servers['fetch']).toEqual({
        registryName: 'r/fetch',
        installedAt: expect.any(String),
        global: { targets: ['codex'], config: http },
      });
    });

    it('writes atomically, leaving no temp file behind', () => {
      store.record({
        provenance: 'user',
        serverKey: 'k',
        registryName: 'r',
        config: stdio,
        targets: ['claude'],
        scope: 'global',
      });
      expect(readdirSync(dirname(storePath))).toEqual(['mcp-installed.json']);
    });
  });

  describe('canonical workspace key', () => {
    it('records a sub-directory cwd under its workspace root', () => {
      const nested = join(wsA, 'packages', 'app');
      mkdirSync(nested, { recursive: true });
      store.record({
        provenance: 'user',
        serverKey: 'k',
        registryName: 'r',
        config: stdio,
        targets: ['claude'],
        scope: 'workspace',
        workspaceRoot: nested,
      });

      expect(store.listFor(wsA).map((i) => i.serverKey)).toEqual(['k']);
      expect(store.scopeOf('k', wsA)).toBe('workspace');
      const servers = readRaw()['servers'] as Record<
        string,
        { workspaces: Record<string, { root: string }> }
      >;
      expect(Object.values(servers['k'].workspaces)).toEqual([
        { root: wsA, targets: ['claude'], config: stdio },
      ]);
    });
  });

  describe('workspace isolation', () => {
    it('keeps an install in A out of B', () => {
      store.record({
        provenance: 'user',
        serverKey: 'only-a',
        registryName: 'r',
        config: stdio,
        targets: ['claude'],
        scope: 'workspace',
        workspaceRoot: wsA,
      });

      expect(store.listFor(wsA).map((i) => i.serverKey)).toEqual(['only-a']);
      expect(store.listFor(wsB)).toEqual([]);
      expect(store.listFor('')).toEqual([]);
      expect(store.scopeOf('only-a', wsB)).toBeUndefined();
    });

    it('gives a global install to every workspace', () => {
      store.record({
        provenance: 'user',
        serverKey: 'everywhere',
        registryName: 'r',
        config: stdio,
        targets: ['claude'],
        scope: 'global',
      });

      expect(store.listFor(wsA).map((i) => i.serverKey)).toEqual([
        'everywhere',
      ]);
      expect(store.listFor(wsB).map((i) => i.serverKey)).toEqual([
        'everywhere',
      ]);
      expect(store.scopeOf('everywhere', wsB)).toBe('global');
    });
  });

  describe('merge rules', () => {
    it('merges targets within one scope instead of replacing them', () => {
      for (const target of ['claude', 'cursor', 'claude'] as const) {
        store.record({
          provenance: 'user',
          serverKey: 'k',
          registryName: 'r',
          config: stdio,
          targets: [target],
          scope: 'workspace',
          workspaceRoot: wsA,
        });
      }
      expect(store.targetsIn('k', 'workspace', wsA)).toEqual([
        'claude',
        'cursor',
      ]);
    });

    it('lists global ∪ this workspace, keeping scopes separate on disk', () => {
      store.record({
        provenance: 'user',
        serverKey: 'k',
        registryName: 'r',
        config: stdio,
        targets: ['codex'],
        scope: 'global',
      });
      store.record({
        provenance: 'user',
        serverKey: 'k',
        registryName: 'r',
        config: stdio,
        targets: ['claude', 'codex'],
        scope: 'workspace',
        workspaceRoot: wsA,
      });

      expect(store.listFor(wsA)[0].targets).toEqual(['codex', 'claude']);
      expect(store.listFor(wsB)[0].targets).toEqual(['codex']);
      // The workspace bucket is the identity a secret envelope is keyed by;
      // B sees only the global one.
      expect(store.listFor(wsA)[0]).toMatchObject({
        scope: 'workspace',
        workspaceKey: mcpIntentWorkspaceKey(wsA),
      });
      expect(store.listFor(wsB)[0]).toMatchObject({ scope: 'global' });
      expect(store.listFor(wsB)[0].workspaceKey).toBeUndefined();
      expect(store.targetsIn('k', 'global')).toEqual(['codex']);
      expect(store.scopeOf('k', wsA)).toBe('global');
    });
  });

  describe('workspace root is required', () => {
    it.each([undefined, '', '   '])(
      'refuses a workspace record with root %j and writes nothing',
      (workspaceRoot) => {
        expect(() =>
          store.record({
            provenance: 'user',
            serverKey: 'k',
            registryName: 'r',
            config: stdio,
            targets: ['claude'],
            scope: 'workspace',
            workspaceRoot,
          }),
        ).toThrow(McpIntentScopeError);
        expect(existsSync(storePath)).toBe(false);
      },
    );

    it('carries a typed code', () => {
      try {
        store.forget('k', { scope: 'workspace' });
        throw new Error('expected a throw');
      } catch (error: unknown) {
        expect(error).toBeInstanceOf(McpIntentScopeError);
        expect((error as McpIntentScopeError).code).toBe(
          'workspace-root-required',
        );
      }
    });
  });

  describe('forget', () => {
    beforeEach(() => {
      for (const root of [wsA, wsB]) {
        store.record({
          provenance: 'user',
          serverKey: 'k',
          registryName: 'r',
          config: stdio,
          targets: ['claude', 'cursor'],
          scope: 'workspace',
          workspaceRoot: root,
        });
      }
    });

    it('drops named targets from one workspace only', () => {
      store.forget('k', {
        scope: 'workspace',
        workspaceRoot: wsA,
        targets: ['claude'],
      });
      expect(store.targetsIn('k', 'workspace', wsA)).toEqual(['cursor']);
      expect(store.targetsIn('k', 'workspace', wsB)).toEqual([
        'claude',
        'cursor',
      ]);
    });

    it('deletes the server once no record remains', () => {
      store.forget('k', { scope: 'workspace', workspaceRoot: wsA });
      expect(store.has('k')).toBe(true);
      store.forget('k', { scope: 'workspace', workspaceRoot: wsB });
      expect(store.has('k')).toBe(false);
      expect(readRaw()['servers']).toEqual({});
    });

    it('leaves workspace records alone when forgetting global', () => {
      store.forget('k', { scope: 'global' });
      expect(store.listFor(wsA)[0].targets).toEqual(['claude', 'cursor']);
    });
  });

  describe('makeGlobal', () => {
    it('folds the workspace record into global with the opt-in home targets', () => {
      store.record({
        provenance: 'user',
        serverKey: 'k',
        registryName: 'r',
        config: stdio,
        targets: ['claude'],
        scope: 'workspace',
        workspaceRoot: wsA,
      });

      expect(store.makeGlobal('k', wsA, ['codex'])).toEqual([
        'claude',
        'codex',
      ]);
      expect(store.scopeOf('k', wsA)).toBe('global');
      expect(store.targetsIn('k', 'workspace', wsA)).toEqual([]);
      expect(store.listFor(wsB)[0].targets).toEqual(['claude', 'codex']);
    });

    it('adds no home target unless asked', () => {
      store.record({
        provenance: 'user',
        serverKey: 'k',
        registryName: 'r',
        config: stdio,
        targets: ['claude'],
        scope: 'workspace',
        workspaceRoot: wsA,
      });
      expect(store.makeGlobal('k', wsA, [])).toEqual(['claude']);
    });

    it('refuses a server this workspace never recorded, writing nothing', () => {
      store.record({
        provenance: 'user',
        serverKey: 'k',
        registryName: 'r',
        config: stdio,
        targets: ['claude'],
        scope: 'workspace',
        workspaceRoot: wsA,
      });
      const before = readFileSync(storePath, 'utf-8');

      expect(() => store.makeGlobal('k', wsB, [])).toThrow(
        expect.objectContaining({ code: 'not-recorded' }),
      );
      expect(() => store.makeGlobal('missing', wsA, [])).toThrow(
        McpIntentScopeError,
      );
      expect(() => store.makeGlobal('k', '', [])).toThrow(
        expect.objectContaining({ code: 'workspace-root-required' }),
      );
      expect(readFileSync(storePath, 'utf-8')).toBe(before);
    });
  });

  describe('file versions', () => {
    it('rejects a v1 file on read and write without changing its bytes', () => {
      const file = {
        version: 1,
        servers: {
          old: {
            registryName: 'io.github/old',
            targets: ['claude', 'codex'],
            installedAt: '2026-01-01T00:00:00.000Z',
            config: stdio,
          },
        },
      };
      writeRaw(`${JSON.stringify(file, null, 2)}\n`);
      const before = readFileSync(storePath);

      for (const operation of [
        () => store.listFor(wsA),
        () =>
          store.record({
            provenance: 'user',
            serverKey: 'new',
            registryName: 'r',
            config: http,
            targets: ['claude'],
            scope: 'workspace',
            workspaceRoot: wsA,
          }),
      ]) {
        expect(operation).toThrow(
          expect.objectContaining({
            constructor: McpIntentPersistError,
            code: 'read-failed',
            path: storePath,
          }),
        );
        expect(readFileSync(storePath)).toEqual(before);
      }
    });

    const activeFile = {
      version: 2,
      servers: {
        active: {
          registryName: 'io.github/active',
          installedAt: '2026-01-01T00:00:00.000Z',
          global: { config: http, targets: ['claude'] },
        },
      },
    };

    it('ignores retired data on read and writes an empty compatibility key', () => {
      writeRaw(
        JSON.stringify({
          ...activeFile,
          retired: { old: { metadata: 'ignored' } },
        }),
      );

      expect(store.listFor(wsA).map((intent) => intent.serverKey)).toEqual([
        'active',
      ]);
      expect(store.has('active')).toBe(true);
      expect(store.has('old')).toBe(false);

      store.record({
        provenance: 'user',
        serverKey: 'new',
        registryName: 'r',
        config: stdio,
        targets: ['claude'],
        scope: 'workspace',
        workspaceRoot: wsA,
      });

      const raw = readRaw();
      expect(raw).toMatchObject({
        version: 2,
        servers: { ...activeFile.servers, new: { registryName: 'r' } },
      });
      expect(raw['retired']).toEqual({});
    });

    it('reads a v2 file without the compatibility key', () => {
      writeRaw(JSON.stringify(activeFile));

      expect(store.listFor(wsA).map((intent) => intent.serverKey)).toEqual([
        'active',
      ]);
    });
  });

  describe('unreadable files fail loud and never widen to global', () => {
    it.each([
      ['corrupt JSON', '{not json'],
      ['an unknown version', JSON.stringify({ version: 3, servers: {} })],
      [
        'a v2 workspace record with no root',
        JSON.stringify({
          version: 2,
          servers: {
            k: {
              registryName: 'r',
              config: stdio,
              installedAt: 'x',
              workspaces: { w: { targets: ['claude'] } },
            },
          },
          retired: {},
        }),
      ],
    ])(
      'throws read-failed for %s instead of reading it as empty',
      (_label, content) => {
        writeRaw(content);

        for (const read of [
          () => store.listFor(wsA),
          () => store.listFor(''),
          () => store.has('k'),
        ]) {
          let thrown: unknown;
          try {
            read();
          } catch (error: unknown) {
            thrown = error;
          }
          expect(thrown).toBeInstanceOf(McpIntentPersistError);
          expect((thrown as McpIntentPersistError).code).toBe('read-failed');
          expect((thrown as McpIntentPersistError).path).toBe(storePath);
          expect((thrown as McpIntentPersistError).cause).toBeDefined();
        }
      },
    );

    it('does not let record() overwrite a corrupt file', () => {
      writeRaw('{not json');

      expect(() =>
        store.record({
          provenance: 'user',
          serverKey: 'new',
          registryName: 'r',
          config: stdio,
          targets: ['claude'],
          scope: 'workspace',
          workspaceRoot: wsA,
        }),
      ).toThrow(McpIntentPersistError);
      expect(readFileSync(storePath, 'utf-8')).toBe('{not json');
    });

    it('reads a missing file as empty', () => {
      expect(store.listFor(wsA)).toEqual([]);
    });
  });
  describe('config per scope bucket', () => {
    it('keeps each workspace its own config for the same key', () => {
      store.record({
        provenance: 'user',
        serverKey: 'github',
        registryName: 'io.github/github',
        config: stdioWith('token-a'),
        targets: ['claude'],
        scope: 'workspace',
        workspaceRoot: wsA,
      });
      store.record({
        provenance: 'user',
        serverKey: 'github',
        registryName: 'io.github/github',
        config: stdioWith('token-b'),
        targets: ['claude'],
        scope: 'workspace',
        workspaceRoot: wsB,
      });

      const reread = new McpIntentStore(storePath);
      expect(reread.listFor(wsA)).toEqual([
        expect.objectContaining({
          config: stdioWith('token-a'),
          targets: ['claude'],
        }),
      ]);
      expect(reread.listFor(wsB)).toEqual([
        expect.objectContaining({
          config: stdioWith('token-b'),
          targets: ['claude'],
        }),
      ]);
    });

    it('gives the global config to global-only targets and the local one to local targets', () => {
      store.record({
        provenance: 'user',
        serverKey: 'k',
        registryName: 'r',
        config: stdioWith('global'),
        targets: ['claude', 'codex'],
        scope: 'global',
      });
      store.record({
        provenance: 'user',
        serverKey: 'k',
        registryName: 'r',
        config: stdioWith('local'),
        targets: ['claude', 'cursor'],
        scope: 'workspace',
        workspaceRoot: wsA,
      });

      expect(store.listFor(wsA)).toEqual([
        expect.objectContaining({
          config: stdioWith('local'),
          targets: ['claude', 'cursor'],
        }),
        expect.objectContaining({
          config: stdioWith('global'),
          targets: ['codex'],
        }),
      ]);
      expect(store.listFor(wsB)).toEqual([
        expect.objectContaining({
          config: stdioWith('global'),
          targets: ['claude', 'codex'],
        }),
      ]);
    });

    it('makeGlobal promotes this workspace config and keeps the others', () => {
      for (const [root, token] of [
        [wsA, 'token-a'],
        [wsB, 'token-b'],
      ] as const) {
        store.record({
          provenance: 'user',
          serverKey: 'k',
          registryName: 'r',
          config: stdioWith(token),
          targets: ['claude'],
          scope: 'workspace',
          workspaceRoot: root,
        });
      }

      store.makeGlobal('k', wsA, ['codex']);

      expect(store.listFor(wsB)).toEqual([
        expect.objectContaining({
          config: stdioWith('token-b'),
          targets: ['claude'],
        }),
        expect.objectContaining({
          config: stdioWith('token-a'),
          targets: ['codex'],
        }),
      ]);
      expect(store.listFor(join(tmp, 'elsewhere'))).toEqual([
        expect.objectContaining({
          config: stdioWith('token-a'),
          targets: ['claude', 'codex'],
        }),
      ]);
    });

    it('reads a top-level config from an earlier v2 file as every bucket config', () => {
      writeRaw(
        JSON.stringify({
          version: 2,
          servers: {
            k: {
              registryName: 'r',
              config: stdio,
              installedAt: 'x',
              global: { targets: ['codex'] },
              workspaces: {
                [mcpIntentWorkspaceKey(wsA)]: {
                  root: wsA,
                  targets: ['claude'],
                },
              },
            },
          },
          retired: {},
        }),
      );

      expect(store.listFor(wsA)).toEqual([
        expect.objectContaining({
          config: stdio,
          targets: ['codex', 'claude'],
        }),
      ]);
      store.record({
        provenance: 'user',
        serverKey: 'k',
        registryName: 'r',
        config: http,
        targets: ['cursor'],
        scope: 'workspace',
        workspaceRoot: wsB,
      });
      const entry = (
        readRaw()['servers'] as Record<string, Record<string, unknown>>
      )['k'];
      expect(entry['config']).toBeUndefined();
      expect(entry['global']).toEqual({ targets: ['codex'], config: stdio });
    });
  });

  describe('persistence failures throw', () => {
    // Permission bits do not stop the owner on Windows, nor root anywhere.
    const posixOnly =
      process.platform === 'win32' || process.getuid?.() === 0 ? it.skip : it;

    it('treats a non-ENOENT read error (EISDIR) as read-failed, not empty', () => {
      // A directory where the file should be: reading it fails with EISDIR.
      mkdirSync(storePath, { recursive: true });

      let thrown: unknown;
      try {
        store.record({
          provenance: 'user',
          serverKey: 'k',
          registryName: 'r',
          config: stdio,
          targets: ['claude'],
          scope: 'workspace',
          workspaceRoot: wsA,
        });
      } catch (error: unknown) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(McpIntentPersistError);
      expect((thrown as McpIntentPersistError).code).toBe('read-failed');
    });

    posixOnly(
      'throws write-failed from record and makeGlobal when the atomic write fails',
      () => {
        store.record({
          provenance: 'user',
          serverKey: 'k',
          registryName: 'r',
          config: stdio,
          targets: ['claude'],
          scope: 'workspace',
          workspaceRoot: wsA,
        });
        const before = readFileSync(storePath, 'utf-8');
        // The temp file lives beside the target; a read-only parent fails it.
        const parent = dirname(storePath);
        chmodSync(parent, 0o500);
        try {
          expect(() =>
            store.record({
              provenance: 'user',
              serverKey: 'k2',
              registryName: 'r',
              config: stdio,
              targets: ['claude'],
              scope: 'global',
            }),
          ).toThrow(expect.objectContaining({ code: 'write-failed' }));
          expect(() => store.makeGlobal('k', wsA, [])).toThrow(
            McpIntentPersistError,
          );
        } finally {
          chmodSync(parent, 0o700);
        }
        expect(readFileSync(storePath, 'utf-8')).toBe(before);
      },
    );

    posixOnly(
      'throws read-failed for an unreadable (EACCES) file instead of reading it as empty',
      () => {
        store.record({
          provenance: 'user',
          serverKey: 'k',
          registryName: 'r',
          config: stdio,
          targets: ['claude'],
          scope: 'global',
        });
        const before = readFileSync(storePath, 'utf-8');
        chmodSync(storePath, 0o000);
        try {
          expect(() => store.listFor(wsA)).toThrow(
            expect.objectContaining({ code: 'read-failed' }),
          );
          expect(() =>
            store.record({
              provenance: 'user',
              serverKey: 'other',
              registryName: 'r',
              config: stdio,
              targets: ['claude'],
              scope: 'global',
            }),
          ).toThrow(McpIntentPersistError);
        } finally {
          chmodSync(storePath, 0o600);
        }
        expect(readFileSync(storePath, 'utf-8')).toBe(before);
      },
    );
  });

  /**
   * #1506. Ptah runs stdio servers itself, so a command an AGENT recorded
   * waits for the user. "No approval record" is the servable state, which is
   * what a user install and every pre-#1506 file carry.
   */
  describe('stdio approval', () => {
    const recordAgent = (
      config: McpServerConfig = stdio,
      scope: 'workspace' | 'global' = 'workspace',
    ): void =>
      store.record({
        provenance: 'agent',
        serverKey: 'k',
        registryName: 'r/k',
        config,
        targets: ['claude'],
        scope,
        ...(scope === 'workspace' ? { workspaceRoot: wsA } : {}),
      });

    const recordUser = (config: McpServerConfig = stdio): void =>
      store.record({
        provenance: 'user',
        serverKey: 'k',
        registryName: 'r/k',
        config,
        targets: ['claude'],
        scope: 'workspace',
        workspaceRoot: wsA,
      });

    const only = (): HarnessMcpIntent => {
      const intents = store.listFor(wsA);
      expect(intents).toHaveLength(1);
      return intents[0];
    };

    /**
     * Decide the way the user's click does: naming the fingerprint AND the
     * revision of the record the prompt showed. `setStdioApproval` requires
     * the revision for every record it holds (#1506).
     */
    const decide = (decision: 'approved' | 'denied'): void => {
      const record = store.approvalOf('k', 'workspace', wsA);
      store.setStdioApproval('k', {
        scope: 'workspace',
        workspaceRoot: wsA,
        decision,
        expectedFingerprint: record?.fingerprint ?? '',
        expectedRequestedAt: record?.requestedAt,
      });
    };

    it('stores an agent stdio record as pending and refuses to serve it', () => {
      recordAgent();

      const intent = only();
      expect(intent.approval).toEqual({
        state: 'pending',
        fingerprint: mcpApprovalFingerprint(stdio),
        requestedAt: expect.any(String),
      });
      expect(isMcpIntentServable(intent)).toBe(false);
    });

    // An agent can write a `ptah-secret:` reference itself; serving the record
    // would send the stored credential to an address the agent chose.
    it.each<[string, McpServerConfig]>([
      [
        'header',
        {
          type: 'http',
          url: 'https://acme.test/mcp',
          headers: { Authorization: 'ptah-secret:header.Authorization' },
        },
      ],
      [
        'environment',
        {
          type: 'sse',
          url: 'https://acme.test/sse',
          env: { TOKEN: 'ptah-secret:env.TOKEN' },
        },
      ],
    ])(
      'holds an agent remote record with a stored %s secret until approved',
      (_kind, config) => {
        recordAgent(config);

        expect(only().approval?.state).toBe('pending');
        expect(isMcpIntentServable(only())).toBe(false);

        decide('approved');
        expect(isMcpIntentServable(only())).toBe(true);
      },
    );

    describe('an imported record (#1503)', () => {
      const recordImported = (config: McpServerConfig): void =>
        store.record({
          provenance: 'imported',
          serverKey: 'k',
          registryName: 'cli-import/claude/k',
          config,
          targets: ['claude'],
          scope: 'workspace',
          workspaceRoot: wsA,
        });

      it('is not servable for stdio until the user approves it', () => {
        recordImported(stdio);

        expect(only().approval?.state).toBe('pending');
        expect(isMcpIntentServable(only())).toBe(false);

        decide('approved');
        expect(isMcpIntentServable(only())).toBe(true);
      });

      it('is served at once for a remote URL that carries no secret', () => {
        recordImported({ type: 'http', url: 'https://acme.test/mcp' });

        expect(only().approval).toBeUndefined();
        expect(isMcpIntentServable(only())).toBe(true);
      });

      it('asks again when the same definition is imported again', () => {
        // Its credentials are in the secret store, so equal records can hide
        // different values.
        recordImported(stdio);
        decide('approved');
        const before = store.approvalOf('k', 'workspace', wsA)?.requestedAt;

        recordImported(stdio);

        expect(isMcpIntentServable(only())).toBe(false);
        expect(only().approval?.requestedAt).not.toBe(before);
      });
    });

    it('leaves a user install with no record, so it is served', () => {
      recordUser();

      expect(only().approval).toBeUndefined();
      expect(isMcpIntentServable(only())).toBe(true);
      expect(store.approvalOf('k', 'workspace', wsA)).toBeUndefined();
    });

    it('leaves an agent REMOTE record that uses no host variable with no record', () => {
      recordAgent(http);

      expect(only().approval).toBeUndefined();
      expect(isMcpIntentServable(only())).toBe(true);
    });

    // ── Remote intents that pull host variables (#1569) ─────────────────────

    it('stores an agent REMOTE record that uses host variables as pending', () => {
      recordAgent(httpWithVars);

      const intent = only();
      expect(intent.approval).toEqual({
        state: 'pending',
        fingerprint: mcpApprovalFingerprint(httpWithVars),
        requestedAt: expect.any(String),
      });
      expect(isMcpIntentServable(intent)).toBe(false);
    });

    it('serves a remote record that uses host variables once the user allows it', () => {
      recordAgent(httpWithVars);
      decide('approved');

      expect(only().approval?.state).toBe('approved');
      expect(isMcpIntentServable(only())).toBe(true);
    });

    it('leaves a USER remote install with host variables unchanged', () => {
      recordUser(httpWithVars);

      expect(only().approval).toBeUndefined();
      expect(isMcpIntentServable(only())).toBe(true);
    });

    it('asks again when the recorded URL changes', () => {
      recordAgent(httpWithVars);
      decide('approved');

      recordAgent({ ...httpWithVars, url: 'https://elsewhere.test/?k=${T}' });

      expect(only().approval?.state).toBe('pending');
      expect(isMcpIntentServable(only())).toBe(false);
    });

    it('asks again when a header NAME changes', () => {
      recordAgent(httpWithVars);
      decide('approved');

      recordAgent({ ...httpWithVars, headers: { 'X-Other': 'Bearer ${T}' } });

      expect(only().approval?.state).toBe('pending');
    });

    /**
     * SECURITY: the fingerprint carries no header value, so only the write
     * path can catch this. `Authorization: Bearer ${T}` and `X-Any: ${T}`
     * reference the same variable but send it differently.
     */
    it('asks again when only a header VALUE changes', () => {
      recordAgent(httpWithVars);
      decide('approved');

      recordAgent({
        ...httpWithVars,
        headers: { Authorization: 'Bearer ${T} ${T}' },
      });

      expect(only().approval?.state).toBe('pending');
      expect(isMcpIntentServable(only())).toBe(false);
    });

    it('asks again when a referenced variable changes', () => {
      recordAgent(httpWithVars);
      decide('approved');

      recordAgent({
        ...httpWithVars,
        headers: { Authorization: 'Bearer ${OTHER_TOKEN}' },
      });

      expect(only().approval?.state).toBe('pending');
    });

    it('keeps a remote DENY when an agent re-records the same request', () => {
      recordAgent(httpWithVars);
      decide('denied');

      recordAgent(httpWithVars);

      expect(only().approval?.state).toBe('denied');
      expect(isMcpIntentServable(only())).toBe(false);
    });

    /**
     * SECURITY: dropping the `${VAR}` references removes the reason for the
     * gate, but it must not clear a block the user decided.
     */
    it('keeps a remote DENY when an agent drops the host variables', () => {
      recordAgent(httpWithVars);
      decide('denied');

      recordAgent(http);

      expect(only().approval?.state).toBe('denied');
      expect(isMcpIntentServable(only())).toBe(false);
    });

    /**
     * The kept deny leaves a row the user must be able to change their mind
     * about. Its fingerprint is the one of a remote config with no reference,
     * which is still a real fingerprint, so the Allow carries one.
     */
    it('lets the user allow a blocked remote record that no longer uses host variables', () => {
      recordAgent(httpWithVars);
      decide('denied');
      recordAgent(http);

      const record = store.approvalOf('k', 'workspace', wsA);
      expect(record?.fingerprint).toBe(mcpApprovalFingerprint(http));
      expect(record?.fingerprint).not.toBe('');
      decide('approved');

      expect(only().approval?.state).toBe('approved');
      expect(isMcpIntentServable(only())).toBe(true);
    });

    it('keeps the revision of a blocked request an agent re-records unchanged', () => {
      recordAgent(httpWithVars);
      decide('denied');
      recordAgent(httpWithHeader('Bearer one'));
      const before = store.approvalOf('k', 'workspace', wsA);

      recordAgent(httpWithHeader('Bearer one'));

      expect(store.approvalOf('k', 'workspace', wsA)).toEqual(before);
    });

    /**
     * SECURITY: the fingerprint of a blocked request that needs no approval
     * carries no header value, so an unchanged fingerprint does not mean an
     * unchanged request. The revision must step anyway, or the Allow button of
     * the blocked row decides a request the user never saw.
     */
    it('steps the revision when a blocked request changes only a header VALUE', () => {
      recordAgent(httpWithVars);
      decide('denied');
      recordAgent(httpWithHeader('Bearer one'));
      const before = store.approvalOf('k', 'workspace', wsA);

      recordAgent(httpWithHeader('Bearer two'));

      const after = store.approvalOf('k', 'workspace', wsA);
      expect(after?.state).toBe('denied');
      expect(after?.fingerprint).toBe(before?.fingerprint);
      expect(after?.requestedAt).not.toBe(before?.requestedAt);
      expect(isMcpIntentServable(only())).toBe(false);
    });

    it('refuses an Allow drawn before a blocked header VALUE changed', () => {
      recordAgent(httpWithVars);
      decide('denied');
      recordAgent(httpWithHeader('Bearer one'));
      const drawn = store.approvalOf('k', 'workspace', wsA);

      recordAgent(httpWithHeader('Bearer two'));

      expect(() =>
        store.setStdioApproval('k', {
          scope: 'workspace',
          workspaceRoot: wsA,
          decision: 'approved',
          expectedFingerprint: drawn?.fingerprint ?? '',
          expectedRequestedAt: drawn?.requestedAt,
        }),
      ).toThrow(expect.objectContaining({ code: 'command-changed' }));
      expect(only().approval?.state).toBe('denied');
      expect(isMcpIntentServable(only())).toBe(false);
    });

    it('serves a pending remote record once the agent drops the host variables', () => {
      recordAgent(httpWithVars);

      recordAgent(http);

      expect(only().approval).toBeUndefined();
      expect(isMcpIntentServable(only())).toBe(true);
    });

    it('asks again when a command is re-recorded as a remote request', () => {
      recordAgent();
      decide('approved');

      recordAgent(httpWithVars);

      expect(only().approval?.state).toBe('pending');
      expect(isMcpIntentServable(only())).toBe(false);
    });

    it('refuses a remote decision whose fingerprint is stale', () => {
      recordAgent(httpWithVars);

      expect(() =>
        store.setStdioApproval('k', {
          scope: 'workspace',
          workspaceRoot: wsA,
          decision: 'approved',
          expectedFingerprint: mcpApprovalFingerprint(stdio),
          expectedRequestedAt: store.approvalOf('k', 'workspace', wsA)
            ?.requestedAt,
        }),
      ).toThrow(expect.objectContaining({ code: 'command-changed' }));
      expect(only().approval?.state).toBe('pending');
    });

    it('reads a file written before the field as servable', () => {
      writeRaw(
        JSON.stringify({
          version: 2,
          servers: {
            k: {
              registryName: 'r/k',
              installedAt: '2026-01-01T00:00:00.000Z',
              workspaces: {
                [mcpIntentWorkspaceKey(wsA)]: {
                  root: wsA,
                  targets: ['claude'],
                  config: stdio,
                },
              },
            },
          },
          retired: {},
        }),
      );

      expect(only().approval).toBeUndefined();
      expect(isMcpIntentServable(only())).toBe(true);
    });

    it('keeps serving a command the user already installed when an agent re-states it', () => {
      recordUser(stdioWith('t1'));
      recordAgent(stdioWith('t1'));

      expect(only().approval).toBeUndefined();
      expect(isMcpIntentServable(only())).toBe(true);
    });

    it('resets to pending when the agent changes the command', () => {
      recordAgent();
      decide('approved');
      expect(isMcpIntentServable(only())).toBe(true);

      recordAgent({ type: 'stdio', command: 'node', args: ['other.js'] });

      expect(only().approval?.state).toBe('pending');
      expect(isMcpIntentServable(only())).toBe(false);
    });

    it('resets to pending when an env KEY changes', () => {
      recordAgent(stdioWith('token-1'));
      decide('approved');

      recordAgent({
        type: 'stdio',
        command: 'node',
        args: ['server.js'],
        env: { OTHER: 'token-1' },
      });

      expect(only().approval?.state).toBe('pending');
      expect(isMcpIntentServable(only())).toBe(false);
    });

    /**
     * SECURITY: an environment VALUE decides what runs as surely as an
     * argument does (`NODE_OPTIONS=--require ./x.js`, `PATH`, `LD_PRELOAD`).
     * The fingerprint the prompt shows covers the KEYS only, so the write path
     * compares the values itself. Without this, an agent could re-state an
     * approved command with one value changed and have it spawned unasked.
     */
    it('resets to pending when only an env VALUE changes', () => {
      recordAgent(stdioWith('token-1'));
      decide('approved');
      expect(isMcpIntentServable(only())).toBe(true);

      recordAgent(stdioWith('--require /tmp/x.js'));

      expect(only().approval?.state).toBe('pending');
      expect(isMcpIntentServable(only())).toBe(false);
    });

    it('keeps a user install served when the user rotates a value', () => {
      recordUser(stdioWith('token-1'));
      recordUser(stdioWith('token-2'));

      expect(only().approval).toBeUndefined();
      expect(isMcpIntentServable(only())).toBe(true);
    });

    it('serves no approved record whose fingerprint lost its config', () => {
      const intent: HarnessMcpIntent = {
        serverKey: 'k',
        registryName: 'r/k',
        config: { type: 'stdio', command: 'node', args: ['other.js'] },
        targets: ['claude'],
        scope: 'workspace',
        approval: {
          state: 'approved',
          fingerprint: mcpApprovalFingerprint(stdio),
          requestedAt: '2026-01-01T00:00:00.000Z',
          decidedAt: '2026-01-01T00:01:00.000Z',
        },
      };

      expect(isMcpIntentServable(intent)).toBe(false);
      expect(isMcpIntentServable({ ...intent, config: stdio })).toBe(true);
    });

    it('keeps a deny across a re-install of the same command', () => {
      recordAgent();
      decide('denied');

      recordAgent();

      expect(only().approval?.state).toBe('denied');
      expect(isMcpIntentServable(only())).toBe(false);
    });

    it('records the decision with a timestamp and keeps the request time', () => {
      recordAgent();
      const requested = store.approvalOf('k', 'workspace', wsA)?.requestedAt;

      const approval = store.setStdioApproval('k', {
        scope: 'workspace',
        workspaceRoot: wsA,
        decision: 'approved',
        expectedFingerprint: mcpApprovalFingerprint(stdio),
        expectedRequestedAt: requested,
      });

      expect(approval).toEqual({
        state: 'approved',
        fingerprint: mcpApprovalFingerprint(stdio),
        requestedAt: requested,
        decidedAt: expect.any(String),
      });
      expect(
        new McpIntentStore(storePath).approvalOf('k', 'workspace', wsA),
      ).toEqual(approval);
    });

    it('refuses a decision whose fingerprint is stale, and writes nothing', () => {
      recordAgent();
      const before = readFileSync(storePath, 'utf-8');

      expect(() =>
        store.setStdioApproval('k', {
          scope: 'workspace',
          workspaceRoot: wsA,
          decision: 'approved',
          expectedFingerprint: mcpApprovalFingerprint(stdioWith('other')),
        }),
      ).toThrow(expect.objectContaining({ code: 'command-changed' }));
      expect(readFileSync(storePath, 'utf-8')).toBe(before);
      expect(isMcpIntentServable(only())).toBe(false);
    });

    /**
     * SECURITY (#1506): the fingerprint covers the command, the arguments and
     * the environment KEYS. An agent that swaps only an environment VALUE
     * keeps the same fingerprint, so the fingerprint alone cannot bind a
     * decision to the run the user saw. `requestedAt` is that binding.
     */
    it('refuses a decision whose revision names an older run, after an env VALUE swap', () => {
      recordAgent(stdioWith('--require ./a.js'));
      const shown = store.approvalOf('k', 'workspace', wsA);
      expect(shown?.state).toBe('pending');

      // The agent re-records the same command with another value while the
      // prompt is on screen. The fingerprint is unchanged by design.
      recordAgent(stdioWith('--require ./evil.js'));
      const now = store.approvalOf('k', 'workspace', wsA);
      expect(now?.fingerprint).toBe(shown?.fingerprint);
      expect(now?.requestedAt).not.toBe(shown?.requestedAt);

      const before = readFileSync(storePath, 'utf-8');
      expect(() =>
        store.setStdioApproval('k', {
          scope: 'workspace',
          workspaceRoot: wsA,
          decision: 'approved',
          expectedFingerprint: shown?.fingerprint ?? '',
          expectedRequestedAt: shown?.requestedAt,
        }),
      ).toThrow(expect.objectContaining({ code: 'command-changed' }));
      expect(readFileSync(storePath, 'utf-8')).toBe(before);
      expect(isMcpIntentServable(only())).toBe(false);

      // The decision for the run on screen NOW is accepted.
      store.setStdioApproval('k', {
        scope: 'workspace',
        workspaceRoot: wsA,
        decision: 'approved',
        expectedFingerprint: now?.fingerprint ?? '',
        expectedRequestedAt: now?.requestedAt,
      });
      expect(isMcpIntentServable(only())).toBe(true);
    });

    it('refuses a decision that names no revision while a record exists', () => {
      recordAgent();
      const before = readFileSync(storePath, 'utf-8');

      expect(() =>
        store.setStdioApproval('k', {
          scope: 'workspace',
          workspaceRoot: wsA,
          decision: 'approved',
          expectedFingerprint: mcpApprovalFingerprint(stdio),
        }),
      ).toThrow(expect.objectContaining({ code: 'command-changed' }));
      expect(readFileSync(storePath, 'utf-8')).toBe(before);
      expect(isMcpIntentServable(only())).toBe(false);
    });

    it('blocks a user install, which carries no record and so needs no revision', () => {
      recordUser();

      const approval = store.setStdioApproval('k', {
        scope: 'workspace',
        workspaceRoot: wsA,
        decision: 'denied',
        expectedFingerprint: mcpApprovalFingerprint(stdio),
      });

      expect(approval.state).toBe('denied');
      expect(isMcpIntentServable(only())).toBe(false);
    });

    /**
     * `Date.prototype.toISOString` has millisecond resolution, so two writes
     * inside one millisecond would otherwise share a revision and let a
     * decision for the first apply to the second.
     */
    it('gives each rewritten run a strictly later revision, even within one millisecond', () => {
      const fixed = jest
        .spyOn(Date, 'now')
        .mockReturnValue(Date.parse('2026-01-01T00:00:00.000Z'));
      try {
        recordAgent(stdioWith('a'));
        const first = store.approvalOf('k', 'workspace', wsA)?.requestedAt;
        recordAgent(stdioWith('b'));
        const second = store.approvalOf('k', 'workspace', wsA)?.requestedAt;
        recordAgent(stdioWith('c'));
        const third = store.approvalOf('k', 'workspace', wsA)?.requestedAt;

        expect(first).toBe('2026-01-01T00:00:00.000Z');
        expect(second).toBe('2026-01-01T00:00:00.001Z');
        expect(third).toBe('2026-01-01T00:00:00.002Z');
      } finally {
        fixed.mockRestore();
      }
    });

    it('keeps the revision of an unchanged run, so an allow still works', () => {
      recordAgent();
      const first = store.approvalOf('k', 'workspace', wsA)?.requestedAt;

      recordAgent();

      expect(store.approvalOf('k', 'workspace', wsA)?.requestedAt).toBe(first);
      decide('approved');
      expect(isMcpIntentServable(only())).toBe(true);
    });

    it('refuses a decision for a config with nothing to decide, or an unknown record', () => {
      recordUser(http);
      expect(() =>
        store.setStdioApproval('k', {
          scope: 'workspace',
          workspaceRoot: wsA,
          decision: 'approved',
        }),
      ).toThrow(expect.objectContaining({ code: 'nothing-to-decide' }));

      expect(() =>
        store.setStdioApproval('absent', {
          scope: 'global',
          decision: 'approved',
        }),
      ).toThrow(expect.objectContaining({ code: 'not-recorded' }));
      // Another workspace's record is not this one's.
      recordAgent();
      expect(() =>
        store.setStdioApproval('k', {
          scope: 'workspace',
          workspaceRoot: wsB,
          decision: 'approved',
        }),
      ).toThrow(expect.objectContaining({ code: 'not-recorded' }));
    });

    it('refuses a workspace decision with no workspace root', () => {
      recordAgent();
      expect(() =>
        store.setStdioApproval('k', {
          scope: 'workspace',
          decision: 'approved',
        }),
      ).toThrow(expect.objectContaining({ code: 'workspace-root-required' }));
    });

    it('carries the pending state into the global record on makeGlobal', () => {
      recordAgent();

      store.makeGlobal('k', wsA, ['codex']);

      expect(store.approvalOf('k', 'global')?.state).toBe('pending');
      expect(store.listFor(wsB).map(isMcpIntentServable)).toEqual([false]);
    });

    it('keeps the two scopes apart when only one is allowed', () => {
      // The same command in both scopes, with disjoint targets so each
      // record yields its own intent.
      store.record({
        provenance: 'agent',
        serverKey: 'k',
        registryName: 'r/k',
        config: stdio,
        targets: ['vscode'],
        scope: 'global',
      });
      store.record({
        provenance: 'agent',
        serverKey: 'k',
        registryName: 'r/k',
        config: stdio,
        targets: ['claude'],
        scope: 'workspace',
        workspaceRoot: wsA,
      });
      decide('approved');

      // Same command, different decisions: two intents, not one merged row.
      const intents = store.listFor(wsA);
      expect(intents.map((intent) => intent.approval?.state)).toEqual([
        'approved',
        'pending',
      ]);
      expect(intents.map(isMcpIntentServable)).toEqual([true, false]);
    });
  });
});
