import 'reflect-metadata';
import * as fs from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';
import { container as rootContainer, type DependencyContainer } from 'tsyringe';
import {
  DESKTOP_OPERATIONS,
  DesktopControlService,
  toSessionHandle,
} from '@ptah-extension/desktop-control';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  DESKTOP_CAPABILITIES_TOKEN,
  type IDesktopCapabilities,
} from '@ptah-extension/vscode-lm-tools';
import { registerDesktopControl } from './desktop-control-composition';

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

describe('desktop-control DI composition', () => {
  it('registers DESKTOP_CAPABILITIES_TOKEN with a real DesktopControlService', async () => {
    const child = rootContainer.createChildContainer();
    const logger = createMockLogger();

    registerDesktopControl(child, logger, 'linux');

    expect(child.isRegistered(DESKTOP_CAPABILITIES_TOKEN)).toBe(true);
    const port = child.resolve<IDesktopCapabilities>(
      DESKTOP_CAPABILITIES_TOKEN,
    );
    expect(port).toBeInstanceOf(DesktopControlService);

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

  it('degrades without throwing and logs at error when container registration fails', () => {
    const logger = createMockLogger();
    const brokenContainer = {
      register: jest.fn(() => {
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
