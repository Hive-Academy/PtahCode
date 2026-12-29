import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, statSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { parse } from 'yaml';

const root = join(__dirname, '..', '..', '..', '..');
const app = join(root, 'apps', 'ptah-electron');
const project = JSON.parse(readFileSync(join(app, 'project.json'), 'utf8')) as {
  implicitDependencies: string[];
  targets: Record<
    string,
    {
      dependsOn?: string[];
      options?: {
        main?: string;
        outputPath?: string;
        outputFileName?: string;
        tsConfig?: string;
        esbuildOptions?: {
          alias?: Record<string, string>;
          banner?: { js?: string };
        };
        external?: string[];
        commands?: string[];
      };
    }
  >;
};
const builderText = readFileSync(join(app, 'electron-builder.yml'), 'utf8');
const builder = parse(builderText) as {
  productName: string;
  extraResources?: Array<{ from: string; to: string }>;
  linux?: {
    extraResources?: Array<{ from: string; to: string; filter?: string[] }>;
    target?: string[];
  };
  deb?: { fpm?: string[] };
  fuses?: Record<string, unknown>;
};
const launcherPath = join(app, 'worker-host', 'ptah-worker');
const launcher = readFileSync(launcherPath, 'utf8');
const unit = readFileSync(
  join(app, 'worker-host', 'ptah-worker.service'),
  'utf8',
);

it('builds the worker host beside the workspace watch host', () => {
  const target = project.targets['build-worker-host'];
  expect(project.implicitDependencies).toContain('@ptah-extension/worker-host');
  expect(target.options).toMatchObject({
    main: 'libs/backend/worker-host/src/worker-host.entry.ts',
    outputPath: 'dist/apps/ptah-electron',
    outputFileName: 'worker-host.mjs',
    tsConfig: 'apps/ptah-electron/tsconfig.worker-host.json',
  });
  expect(target.options?.esbuildOptions?.alias?.['vscode']).toBe(
    './libs/backend/cli-engine/src/lib/shims/vscode-shim.ts',
  );
  expect(target.options?.esbuildOptions?.banner?.js).toContain('createRequire');
  expect(project.targets['build'].dependsOn).toContain('build-worker-host');
  expect(project.targets['build-dev'].options?.commands).toContain(
    'nx build-worker-host ptah-electron',
  );
  const dependencies = JSON.parse(
    readFileSync(join(app, 'package.json'), 'utf8'),
  ) as {
    dependencies: Record<string, string>;
  };
  for (const external of target.options?.external ?? []) {
    expect(dependencies.dependencies).toHaveProperty(external);
  }
});

it('ships the executable launcher and systemd template outside app.asar', () => {
  expect(builder.linux?.extraResources).toContainEqual({
    from: '../../../apps/ptah-electron/worker-host',
    to: 'bin',
    filter: [
      'ptah-worker',
      'ptah-worker.service',
      'ptah-tunnel-key',
      'tunnel-key-core.cjs',
    ],
  });
  // Windows does not preserve POSIX executable bits in stat(), but Git's
  // tracked mode is the bit that Linux packaging receives on checkout.
  const trackedMode = execFileSync(
    'git',
    ['ls-files', '--stage', '--', 'apps/ptah-electron/worker-host/ptah-worker'],
    { cwd: root, encoding: 'utf8' },
  );
  expect(trackedMode).toMatch(/^100755 [0-9a-f]{40} 0\t/);
  if (process.platform !== 'win32') {
    expect(statSync(launcherPath).mode & 0o111).not.toBe(0);
  }
  expect(launcher).toContain('#!/bin/sh');
  expect(launcher).toContain('readlink "$script"');
  // app.asar is a file; a shell test of a path inside it is always false.
  expect(launcher).not.toMatch(/\[ [^\]]*app\.asar\/worker-host\.mjs/);
  expect(launcher).toContain('[ ! -f "$archive" ]');
  expect(launcher).toContain(
    'ELECTRON_RUN_AS_NODE=1 exec "$appdir/ptah-desktop" "$appdir/resources/app.asar/worker-host.mjs" "$@"',
  );
  expect(unit).toContain(
    'ExecStart=/opt/Ptah/resources/bin/ptah-worker serve --port 41873',
  );
  for (const line of [
    'Restart=on-failure',
    'RestartSec=5',
    'KillSignal=SIGTERM',
    'TimeoutStopSec=20',
    '[Install]',
    'WantedBy=default.target',
  ]) {
    expect(unit).toContain(line);
  }
  expect(builder.fuses?.['RunAsNode']).not.toBe(false);
  expect(builder.fuses?.['runAsNode']).not.toBe(false);
  expect(builderText).not.toMatch(
    /(?:RunAsNode|runAsNode|enableRunAsNode)\s*:\s*false/i,
  );
  const validateDeps = readFileSync(
    join(app, 'scripts', 'validate-deps.js'),
    'utf8',
  );
  expect(validateDeps).toContain("'worker-host.mjs'");
  // Widening the optional set hides a real missing dependency; keep it reviewed.
  expect(validateDeps).toContain(
    "const OPTIONAL_WORKER_HOST_IMPORTS = new Set(['keytar']);",
  );
  expect(project.targets['validate-deps']?.dependsOn).toContain(
    'build-worker-host',
  );
});

it('maps the tunnel-key helper and core into the root-owned Debian resource tree', () => {
  expect(builder.linux?.target).toContain('deb');
  expect(builder.deb?.fpm?.slice(0, 4)).toEqual([
    '--deb-user',
    'root',
    '--deb-group',
    'root',
  ]);

  const stage = builder.linux?.extraResources?.find(({ to }) => to === 'bin');
  if (!stage) throw new Error('Missing Linux worker resource mapping');

  const projectDir = join(root, 'dist', 'apps', 'ptah-electron');
  const sourceDir = resolve(projectDir, stage.from);
  const installedDir = posix.join(
    '/opt',
    builder.productName,
    'resources',
    stage.to,
  );
  expect(installedDir).toBe('/opt/Ptah/resources/bin');
  expect(lstatSync(sourceDir).isDirectory()).toBe(true);

  // Git records the modes of the staged inputs independent of checkout umask
  // and Windows mode emulation. Linux packaging uses a POSIX checkout.
  for (const [file, mode] of [
    ['ptah-tunnel-key', '100755'],
    ['tunnel-key-core.cjs', '100644'],
  ]) {
    expect(stage.filter).toContain(file);
    const source = join(sourceDir, file);
    const stat = lstatSync(source);
    expect(stat.isFile()).toBe(true);
    const trackedMode = execFileSync(
      'git',
      ['ls-files', '--stage', '--', source],
      { cwd: root, encoding: 'utf8' },
    );
    expect(trackedMode).toMatch(new RegExp(`^${mode} [0-9a-f]{40} 0\\t`));
  }

  const helper = join(sourceDir, 'ptah-tunnel-key');
  if (process.platform !== 'win32') {
    expect(statSync(helper).mode & 0o111).not.toBe(0);
  }
  expect(readFileSync(helper, 'utf8')).toContain(
    '/opt/Ptah/ptah-desktop /opt/Ptah/resources/bin/tunnel-key-core.cjs "$@"',
  );
});

it('stages the controller candidate reporter outside the worker bin directory', () => {
  const reporter = 'ssh-host-key-candidate.cjs';
  const from = '../../../apps/ptah-electron/src/activation/' + reporter;
  expect(builder.extraResources).toContainEqual({ from, to: reporter });
  expect(
    lstatSync(resolve(root, 'dist', 'apps', 'ptah-electron', from)).isFile(),
  ).toBe(true);
  for (const resource of builder.linux?.extraResources ?? []) {
    expect(resource.filter).not.toContain(reporter);
  }
});
