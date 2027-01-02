import 'reflect-metadata';
jest.mock('electron', () => ({
  app: { getPath: () => '/ptah-test/logs', once: jest.fn() },
}));

import * as fs from 'node:fs';
import { app } from 'electron';
import * as os from 'node:os';
import * as path from 'node:path';
import ts from 'typescript';
import { container as rootContainer, type DependencyContainer } from 'tsyringe';
import {
  DESKTOP_OPERATIONS,
  CapabilityFirstDesktopPort,
  toSessionHandle,
} from '@ptah-extension/desktop-control';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { assertCodexSpawnAllowed } from '@ptah-extension/codex-runtime';
import { desktopApprovalGuard, type Logger } from '@ptah-extension/vscode-core';
import {
  DESKTOP_CAPABILITIES_TOKEN,
  type IDesktopCapabilities,
} from '@ptah-extension/vscode-lm-tools';
import * as electronDesktopControl from '../services/electron-desktop-control';
import {
  registerDesktopControl,
  releaseDesktopControlSpawnGate,
} from './desktop-control-composition';

const WORKSPACE_ROOT = path.resolve(__dirname, '../../../..');

const FORBIDDEN_WINDOW_APIS = new Set([
  'focus',
  'moveTop',
  'show',
  'showInactive',
  'restore',
  'setAlwaysOnTop',
  'focusOnWebView',
  'activateWindow',
  'raiseWindow',
  'setForegroundWindow',
]);

function collectTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      results.push(fullPath);
    }
  }
  return results.sort();
}

function findForbiddenWindowCalls(sourceFile: ts.SourceFile): string[] {
  const hits: string[] = [];
  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node)) {
      const expr = node.expression;
      if (ts.isIdentifier(expr) && FORBIDDEN_WINDOW_APIS.has(expr.text)) {
        hits.push(expr.text);
      } else if (
        ts.isPropertyAccessExpression(expr) &&
        FORBIDDEN_WINDOW_APIS.has(expr.name.text)
      ) {
        hits.push(expr.name.text);
      } else if (
        ts.isElementAccessExpression(expr) &&
        ts.isStringLiteralLike(expr.argumentExpression) &&
        FORBIDDEN_WINDOW_APIS.has(expr.argumentExpression.text)
      ) {
        hits.push(expr.argumentExpression.text);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return hits;
}

function findAnyKeywords(sourceFile: ts.SourceFile): number[] {
  const positions: number[] = [];
  function visit(node: ts.Node): void {
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      positions.push(node.getStart(sourceFile));
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return positions;
}

function createMockLogger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

function createContainer(folders: string[] = []): DependencyContainer {
  const child = rootContainer.createChildContainer();
  child.register(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
    useValue: { getWorkspaceFolders: () => folders },
  });
  child.register(PLATFORM_TOKENS.PLATFORM_INFO, {
    useValue: { extensionPath: '/ptah-test/app' },
  });
  return child;
}

describe('desktop-control DI composition', () => {
  it('registers DESKTOP_CAPABILITIES_TOKEN with the capability check first', async () => {
    const child = createContainer();
    const logger = createMockLogger();

    registerDesktopControl(child, logger, 'linux');

    expect(child.isRegistered(DESKTOP_CAPABILITIES_TOKEN)).toBe(true);
    const port = child.resolve<IDesktopCapabilities>(
      DESKTOP_CAPABILITIES_TOKEN,
    );
    expect(port).toBeInstanceOf(CapabilityFirstDesktopPort);

    const caps = await port.getCapabilities();
    expect(caps.platform).toBe('linux');
    for (const op of DESKTOP_OPERATIONS) {
      const entry = caps.operations[op];
      expect(entry.supported).toBe(false);
      if (!entry.supported) {
        expect(entry.category).toBe('no-backend');
        expect(entry.reason).toContain('linux');
      }
    }

    const listResult = await port.listMonitors(toSessionHandle('di-session'));
    expect(listResult.ok).toBe(false);
    if (!listResult.ok) {
      expect(listResult.error.code).toBe('unsupported');
      expect(listResult.error.operation).toBe('listMonitors');
    }
  });

  it('refuses desktop operations through the composed port and leaves no grant active', async () => {
    const child = createContainer();
    registerDesktopControl(child, createMockLogger(), 'linux');
    const port = child.resolve<IDesktopCapabilities>(
      DESKTOP_CAPABILITIES_TOKEN,
    );

    const session = toSessionHandle('composed-session');

    for (const result of [
      await port.click(session, { button: 'left', clickCount: 1 }),
      await port.typeText(session, { text: 'hello' }),
      await port.captureScreen(session, { monitorId: 'm00000000' }),
    ]) {
      expect(result.ok).toBe(false);
    }
    expect(desktopApprovalGuard.isGrantActive()).toBe(false);
  });

  it('refuses a Codex App Server spawn while the approval guard sees a grant', () => {
    registerDesktopControl(createContainer(), createMockLogger(), 'linux');
    expect(() => assertCodexSpawnAllowed()).not.toThrow();

    const release = desktopApprovalGuard.bindGrantActivity(() => true);
    try {
      expect(() => assertCodexSpawnAllowed()).toThrow(
        expect.objectContaining({ errorCode: 'DESKTOP_GRANT_ACTIVE' }),
      );
    } finally {
      release();
    }
  });

  it('releases the Codex spawn gate on quit, not on will-quit', () => {
    const once = jest.mocked(app.once);
    once.mockClear();
    registerDesktopControl(createContainer(), createMockLogger(), 'linux');
    const calls = once.mock.calls as unknown as Array<[string, () => void]>;
    const events = calls.map(([event]) => event);
    expect(events).toContain('quit');
    expect(events).not.toContain('will-quit');
    const quit = calls.find(([event]) => event === 'quit');
    if (!quit) throw new Error('The quit listener was not registered');
    const release = desktopApprovalGuard.bindGrantActivity(() => true);
    try {
      expect(() => assertCodexSpawnAllowed()).toThrow();
      quit[1]();
      expect(() => assertCodexSpawnAllowed()).not.toThrow();
    } finally {
      release();
    }
  });

  it('stops gating the Codex spawn when the host tears the gate down', () => {
    registerDesktopControl(createContainer(), createMockLogger(), 'linux');
    const release = desktopApprovalGuard.bindGrantActivity(() => true);
    try {
      expect(() => assertCodexSpawnAllowed()).toThrow();
      releaseDesktopControlSpawnGate();
      expect(() => assertCodexSpawnAllowed()).not.toThrow();
      // A second call, as at quit after a manual release, does nothing.
      expect(() => releaseDesktopControlSpawnGate()).not.toThrow();
    } finally {
      release();
    }
  });

  it('has no production caller that opens or answers a consent challenge', () => {
    const callers: string[] = [];
    const flagged: string[] = [];
    for (const root of ['libs/backend', 'apps/ptah-electron/src']) {
      for (const file of collectTsFiles(path.join(WORKSPACE_ROOT, root))) {
        if (/\.spec\.ts$/.test(file)) continue;
        // The arbiter itself defines the challenge methods.
        if (file.includes(`${path.sep}desktop-control${path.sep}src`)) continue;
        const text = fs.readFileSync(file, 'utf8');
        if (/\.(requestChallenge|answerChallenge)\(/.test(text)) {
          callers.push(path.relative(WORKSPACE_ROOT, file));
        }
        if (/desktopControl: true/.test(text)) {
          flagged.push(path.relative(WORKSPACE_ROOT, file));
        }
      }
    }
    expect(callers).toEqual([]);
    expect(flagged).toEqual([]);
  });

  it('binds nothing when an open folder contains the audit log', () => {
    const child = createContainer(['/ptah-test']);
    const logger = createMockLogger();
    registerDesktopControl(child, logger, 'linux');
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(child.isRegistered(DESKTOP_CAPABILITIES_TOKEN)).toBe(false);
  });

  it('refuses the audit log once a folder opened after the setup contains it', async () => {
    const root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-composition-')),
    );
    const getPath = jest.spyOn(app, 'getPath').mockReturnValue(root);
    const create = jest.spyOn(
      electronDesktopControl,
      'createElectronDesktopControl',
    );
    try {
      const folders: string[] = [];
      registerDesktopControl(
        createContainer(folders),
        createMockLogger(),
        'linux',
      );
      const { auditLog } = create.mock.calls[0][0];
      const entry = {
        sessionLabel: 'sess-a1b2c3d4',
        agentId: 'agent-a1b2c3d4',
        operation: 'click',
        outcome: 'allowed',
      } as const;
      await expect(auditLog.append(entry)).resolves.toBeUndefined();
      folders.push(root);
      await expect(auditLog.append(entry)).rejects.toThrow(
        /outside workspaces/,
      );
    } finally {
      create.mockRestore();
      getPath.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('degrades without throwing and logs at error when container registration fails', () => {
    const logger = createMockLogger();
    const brokenContainer = {
      resolve: jest.fn(() => {
        throw new Error('container locked');
      }),
    } as unknown as DependencyContainer;

    expect(() =>
      registerDesktopControl(brokenContainer, logger, 'darwin'),
    ).not.toThrow();
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Desktop control registration failed'),
      expect.objectContaining({ message: 'container locked' }),
    );
  });
});

describe('AC 6: desktop-control source AST scan for forbidden window focus/raise APIs', () => {
  const dccSrcDir = path.join(
    WORKSPACE_ROOT,
    'libs/backend/desktop-control-contracts/src',
  );
  const dcSrcDir = path.join(
    WORKSPACE_ROOT,
    'libs/backend/desktop-control/src',
  );
  const vltDesktopFiles = [
    path.join(
      WORKSPACE_ROOT,
      'libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/desktop-tools.ts',
    ),
    path.join(
      WORKSPACE_ROOT,
      'libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/desktop-tool-handlers.ts',
    ),
    path.join(
      WORKSPACE_ROOT,
      'libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/desktop-namespace.builder.ts',
    ),
  ];
  const electronDesktopFiles = [
    path.join(
      WORKSPACE_ROOT,
      'apps/ptah-electron/src/services/electron-desktop-control.ts',
    ),
    path.join(
      WORKSPACE_ROOT,
      'apps/ptah-electron/src/di/desktop-control-composition.ts',
    ),
  ];

  it('proves the AST walker detects every call shape of forbidden window APIs', () => {
    const fixture = [
      'win.focus();',
      'win?.showInactive();',
      'win["raiseWindow"]();',
      'activateWindow();',
      'panel.setAlwaysOnTop(true);',
      'other.listMonitors();',
    ].join('\n');
    const sourceFile = ts.createSourceFile(
      'fixture.ts',
      fixture,
      ts.ScriptTarget.Latest,
      true,
    );
    expect(findForbiddenWindowCalls(sourceFile)).toEqual([
      'focus',
      'showInactive',
      'raiseWindow',
      'activateWindow',
      'setAlwaysOnTop',
    ]);
  });

  it('confirms every scanned root is non-empty and calls none of the forbidden window APIs', () => {
    const dccFiles = collectTsFiles(dccSrcDir);
    const dcFiles = collectTsFiles(dcSrcDir);

    expect(dccFiles.length).toBeGreaterThan(0);
    expect(dcFiles.length).toBeGreaterThan(0);

    for (const file of [...vltDesktopFiles, ...electronDesktopFiles]) {
      expect(fs.existsSync(file)).toBe(true);
    }

    const allFiles = [
      ...dccFiles,
      ...dcFiles,
      ...vltDesktopFiles,
      ...electronDesktopFiles,
    ];
    for (const file of allFiles) {
      const content = fs.readFileSync(file, 'utf8');
      expect({ file, length: content.trim().length }).toEqual({
        file,
        length: expect.any(Number),
      });
      expect(content.trim().length).toBeGreaterThan(0);

      const sourceFile = ts.createSourceFile(
        file,
        content,
        ts.ScriptTarget.Latest,
        true,
      );
      expect({ file, calls: findForbiddenWindowCalls(sourceFile) }).toEqual({
        file,
        calls: [],
      });
    }
  });

  it('contains zero AnyKeyword occurrences in the Electron desktop-control files', () => {
    const electronAllFiles = [
      ...electronDesktopFiles,
      path.join(
        WORKSPACE_ROOT,
        'apps/ptah-electron/src/services/electron-desktop-control.spec.ts',
      ),
      __filename,
    ];
    for (const file of electronAllFiles) {
      const content = fs.readFileSync(file, 'utf8');
      const sourceFile = ts.createSourceFile(
        file,
        content,
        ts.ScriptTarget.Latest,
        true,
      );
      expect({ file, anyPositions: findAnyKeywords(sourceFile) }).toEqual({
        file,
        anyPositions: [],
      });
    }
  });
});
