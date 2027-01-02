import * as fs from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';

const WORKSPACE_ROOT = path.resolve(__dirname, '../../../../..');
const DCC_SRC_DIR = path.join(
  WORKSPACE_ROOT,
  'libs/backend/desktop-control-contracts/src',
);
const DC_SRC_DIR = path.join(
  WORKSPACE_ROOT,
  'libs/backend/desktop-control/src',
);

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
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return hits;
}

function findRuntimeStatements(sourceFile: ts.SourceFile): string[] {
  const runtimeKinds: string[] = [];
  for (const stmt of sourceFile.statements) {
    if (
      ts.isInterfaceDeclaration(stmt) ||
      ts.isTypeAliasDeclaration(stmt) ||
      (ts.isImportDeclaration(stmt) &&
        stmt.importClause?.isTypeOnly === true) ||
      (ts.isExportDeclaration(stmt) && stmt.isTypeOnly)
    ) {
      continue;
    }
    runtimeKinds.push(ts.SyntaxKind[stmt.kind]);
  }
  return runtimeKinds;
}

function collectModuleImports(sourceFile: ts.SourceFile): string[] {
  const specifiers: string[] = [];
  for (const stmt of sourceFile.statements) {
    if (
      ts.isImportDeclaration(stmt) &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      specifiers.push(stmt.moduleSpecifier.text);
    }
  }
  return specifiers;
}

describe('desktop-control contract and source invariants', () => {
  const dccFiles = collectTsFiles(DCC_SRC_DIR);
  const dcFiles = collectTsFiles(DC_SRC_DIR);
  const dcRuntimeFiles = dcFiles.filter(
    (file) => !file.endsWith('.spec.ts') && !file.endsWith('.test.ts'),
  );

  it('has non-empty source roots for both libraries', () => {
    expect(dccFiles.length).toBeGreaterThan(0);
    expect(dcFiles.length).toBeGreaterThan(0);
    expect(dcRuntimeFiles.length).toBeGreaterThan(0);
  });

  it('proves the AnyKeyword AST walker detects union/alias/generic any usage in a fixture', () => {
    const fixture = [
      'export type UnionWithAny = string | any;',
      'export type GenericWithAny<T = Array<any>> = T;',
    ].join('\n');
    const sourceFile = ts.createSourceFile(
      'fixture.ts',
      fixture,
      ts.ScriptTarget.Latest,
      true,
    );
    expect(findAnyKeywords(sourceFile)).toHaveLength(2);
  });

  it('contains zero AnyKeyword occurrences across desktop-control-contracts and desktop-control', () => {
    for (const file of [...dccFiles, ...dcFiles]) {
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

  it('contains zero runtime statements in desktop-control-contracts', () => {
    for (const file of dccFiles) {
      const content = fs.readFileSync(file, 'utf8');
      const sourceFile = ts.createSourceFile(
        file,
        content,
        ts.ScriptTarget.Latest,
        true,
      );
      expect({ file, runtime: findRuntimeStatements(sourceFile) }).toEqual({
        file,
        runtime: [],
      });
    }
  });

  it('ensures desktop-control runtime imports only desktop-control-contracts and relative modules', () => {
    for (const file of dcRuntimeFiles) {
      const content = fs.readFileSync(file, 'utf8');
      const sourceFile = ts.createSourceFile(
        file,
        content,
        ts.ScriptTarget.Latest,
        true,
      );
      for (const spec of collectModuleImports(sourceFile)) {
        const isAuditNodeBuiltin =
          path.basename(file) === 'desktop-audit-log.ts' &&
          (spec === 'node:fs' || spec === 'node:path');
        const allowed =
          spec === '@ptah-extension/desktop-control-contracts' ||
          spec.startsWith('./') ||
          spec.startsWith('../') ||
          isAuditNodeBuiltin;
        expect({ file, spec, allowed }).toEqual({
          file,
          spec,
          allowed: true,
        });
      }
    }
  });

  it('contains zero window focus or raise API calls in both libraries', () => {
    for (const file of [...dccFiles, ...dcFiles]) {
      const content = fs.readFileSync(file, 'utf8');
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
});
