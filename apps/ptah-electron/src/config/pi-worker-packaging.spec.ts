import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve, sep } from 'node:path';
import { minimatch } from 'minimatch';
import { parse } from 'yaml';

const app = resolve(__dirname, '../..');
const packages = ['pi-ai', 'pi-coding-agent', 'pi-mcp'].map(
  (name) => '@earendil-works/' + name,
);
interface Manifest {
  version: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}
function manifest(path: string): Manifest {
  return JSON.parse(readFileSync(path, 'utf8'));
}

describe('Pi production worker configuration', () => {
  it('pins the Pi imports, installs them with main, and keeps the worker external', () => {
    const electron = manifest(join(app, 'package.json'));
    const project = JSON.parse(readFileSync(join(app, 'project.json'), 'utf8'));
    const options = project.targets['build-pi-worker'].options;
    expect(options.external.slice().sort()).toEqual(packages.slice().sort());
    expect(options).toMatchObject({
      main: 'apps/ptah-electron/src/di/pi/pi-worker.ts',
      outputFileName: 'pi-worker.mjs',
      format: ['esm'],
    });
    for (const pkg of packages) {
      expect(electron.dependencies?.[pkg]).toBe('1.10.0');
      expect(project.targets['build-main'].options.external).toContain(pkg);
    }
    const core = manifest(
      resolve(
        app,
        '../../node_modules/@earendil-works/pi-agent-core/package.json',
      ),
    );
    expect(core.version).toBe('1.10.0');
  });
  it('unpacks each installed production dependency reachable from Pi', () => {
    const config = parse(
      readFileSync(join(app, 'electron-builder.yml'), 'utf8'),
    ) as { asarUnpack: string[]; files: string[] };
    expect(config.files).toContain('node_modules/@earendil-works/**');
    // The last pattern that matches wins, so the exclusion must come second.
    expect(
      config.files.indexOf('!**/node_modules/@earendil-works/pi-tui/native/**'),
    ).toBeGreaterThan(config.files.indexOf('node_modules/@earendil-works/**'));
    expect(config.asarUnpack).toContain('pi-worker.mjs');
    const modules = realpathSync(resolve(app, '../../node_modules'));
    const roots = packages.map((name) => join(modules, name, 'package.json'));
    const visited = new Set<string>();
    const pending = [...roots];
    while (pending.length) {
      const file = pending.pop();
      if (!file) break;
      if (visited.has(file)) continue;
      visited.add(file);
      const relative =
        'node_modules/' +
        file
          .slice(modules.length + 1)
          .split(sep)
          .join('/');
      expect(
        config.asarUnpack.some((pattern) => minimatch(relative, pattern)),
      ).toBe(true);
      const pkg = manifest(file);
      const resolver = createRequire(file);
      for (const name of Object.keys({
        ...pkg.dependencies,
        ...pkg.optionalDependencies,
        ...pkg.peerDependencies,
      })) {
        const found = resolver.resolve
          .paths(name)
          ?.filter((path) => path === modules || path.startsWith(modules + sep))
          .map((path) => join(path, name, 'package.json'))
          .find((path) => existsSync(path));
        if (found) pending.push(found);
        else if (pkg.dependencies?.[name] && !pkg.optionalDependencies?.[name])
          throw Error('Missing ' + name + ' from ' + dirname(file));
      }
    }
    expect(visited.size).toBeGreaterThan(roots.length);
  });
});
