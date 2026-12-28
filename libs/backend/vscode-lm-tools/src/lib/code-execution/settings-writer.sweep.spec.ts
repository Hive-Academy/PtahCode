/**
 * An agent must not be able to give itself rights in the real browser profiles
 * through `execute_code`. These sweeps look at the declared `PtahAPI` surface
 * and at the source of this library.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';

const LIBRARY = path.resolve(__dirname, '..');

/** Dotted names of every method that `PtahAPI` declares in `types.ts`. */
function ptahApiMethods(): string[] {
  const source = ts.createSourceFile(
    'types.ts',
    fs.readFileSync(path.join(__dirname, 'types.ts'), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const interfaces = new Map<string, ts.InterfaceDeclaration>();
  source.forEachChild((node) => {
    if (ts.isInterfaceDeclaration(node)) interfaces.set(node.name.text, node);
  });
  const walk = (
    members: ts.NodeArray<ts.TypeElement>,
    prefix: string,
  ): string[] =>
    members.flatMap((member) => {
      const name = prefix + (member.name?.getText(source) ?? '()');
      if (!ts.isPropertySignature(member) || !member.type) return [name];
      if (ts.isTypeLiteralNode(member.type)) {
        return walk(member.type.members, `${name}.`);
      }
      const target = ts.isTypeReferenceNode(member.type)
        ? interfaces.get(member.type.typeName.getText(source))
        : undefined;
      return target ? walk(target.members, `${name}.`) : [name];
    });
  const root = interfaces.get('PtahAPI');
  if (!root) throw new Error('PtahAPI was not found in types.ts');
  return walk(root.members, '');
}

describe('settings writers', () => {
  it('PtahAPI declares no method for the settings of Ptah', () => {
    const methods = ptahApiMethods();
    expect(methods).toContain('browser.click');
    expect(methods.length).toBeGreaterThan(100);
    // The one match only answers a yes-or-no question.
    expect(
      methods.filter((name) => /setting|config|preference|confirm/i.test(name)),
    ).toEqual(['agent.hasConfiguredSpawnLane']);
  });

  it('only the host runtime of the browser policy touches the writers', () => {
    const writers =
      /\.setConfiguration\(|\bfileSettings\b|PtahFileSettingsManager|\bwriteSettings\b|\bconfirmCurrent\(|\.storeProtected\(|BrowserProfileAdmin\b/;
    const files = fs
      .readdirSync(LIBRARY, { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts'));
    expect(files.length).toBeGreaterThan(50);
    const outside = files.filter(
      (name) =>
        !name.split(path.sep).includes('browser-policy') &&
        writers.test(fs.readFileSync(path.join(LIBRARY, name), 'utf8')),
    );
    expect(outside).toEqual([]);
  });

  it('the gate of the browser tools sees no settings side', () => {
    const gate = fs.readFileSync(
      path.join(__dirname, 'namespace-builders', 'browser-profile-gate.ts'),
      'utf8',
    );
    expect(gate).not.toMatch(/admin|confirm|writeSettings/i);
  });
});
