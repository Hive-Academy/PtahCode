import ts from 'typescript';
import { readFileSync } from 'node:fs';
import { basename, relative, resolve, sep } from 'node:path';

const sourceRoot = resolve(__dirname, '../..');
// Heavy boot loads the primary and secondary Git watchers only for an active workspace.
const allowed = [
  'activation/boot-heavy-services.ts -> ../services/git-root-watcher-pool',
  'activation/boot-heavy-services.ts -> ../services/git-watcher.service',
];

function guardedImports(file: string, content: string): string[] {
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest);
  const imports: string[] = [];
  function visit(node: ts.Node) {
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    ) {
      const target = node.arguments[0];
      const literal = target && ts.isStringLiteralLike(target);
      if (
        !literal ||
        target.text.startsWith('.') ||
        target.text.startsWith('@ptah-extension/')
      ) {
        imports.push(
          file + ' -> ' + (literal ? target.text : target.getText(source)),
        );
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return imports;
}

const sourceExtensions = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.mjs',
  '.cjs',
  '.jsx',
];
function productionSources(paths: readonly string[]) {
  return paths.filter((path) => !/\.(?:spec|test)\./.test(basename(path)));
}
const electronSources = productionSources(
  ts.sys.readDirectory(sourceRoot, sourceExtensions),
);
function scanElectronSources(appendTo?: string, extraSource = '') {
  return electronSources
    .flatMap((path) => {
      const file = relative(sourceRoot, path).split(sep).join('/');
      const content = readFileSync(path, 'utf8');
      return guardedImports(
        file,
        file === appendTo ? content + '\n' + extraSource : content,
      );
    })
    .sort();
}

it('allows only the named Electron lazy workspace imports', () => {
  expect(scanElectronSources()).toEqual(allowed);
});

it('excludes spec and test files from the production import guard', () => {
  expect(
    productionSources([
      'di/example.spec.ts',
      'di/example.test.mjs',
      'di/example.ts',
    ]),
  ).toEqual(['di/example.ts']);
});

it('detects relative and computed imports added to a copy outside di/pi', () => {
  const file = 'di/provider-session-composition.ts';
  const imports = scanElectronSources(
    file,
    "import('./pi/pi-history'); import(`./pi/${name}`);",
  );
  expect(imports).toEqual(
    [
      ...allowed,
      file + ' -> ./pi/pi-history',
      file + ' -> `./pi/${name}`',
    ].sort(),
  );
});

it('builds the Pi worker before validating Electron bundle dependencies', () => {
  const project = JSON.parse(
    readFileSync(resolve(__dirname, '../../../project.json'), 'utf8'),
  );
  expect(project.targets['validate-deps'].dependsOn).toContain(
    'build-pi-worker',
  );
});
