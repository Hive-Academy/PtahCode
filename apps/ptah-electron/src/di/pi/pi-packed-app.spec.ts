import { createPackage } from '@electron/asar';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const { main } = require('../../../scripts/verify-packed-pi.js') as {
  main(releaseDir: string, runtime: string): void;
};

describe('packed Pi worker check', () => {
  let root: string;
  let app: string;
  const write = (path: string, text: string): void => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  // Plain Node runs the check here; packaging runs it with Electron.
  const check = (): void => main(join(root, 'release'), process.execPath);

  // The archive lists all files of the app, as electron-builder writes it.
  const pack = (): Promise<unknown> =>
    createPackage(app, app.replace(/\.unpacked$/, ''));

  beforeEach(async () => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    root = realpathSync(mkdtempSync(join(tmpdir(), 'packed-pi-')));
    app = join(root, 'release/linux-unpacked/resources/app.asar.unpacked');
    const ai = join(app, 'node_modules/@earendil-works/pi-ai');
    write(
      join(app, 'pi-worker.mjs'),
      'if (!process.parentPort) throw Error("no port");\n' +
        'export const start = () => import("@earendil-works/pi-ai");\n',
    );
    write(
      join(ai, 'package.json'),
      '{"type":"module","exports":"./dist/index.js"}',
    );
    write(join(ai, 'dist/index.js'), 'import "sdk";');
    write(join(ai, 'dist/api/openai-completions.js'), 'import "sdk";');
    write(join(ai, 'dist/api/anthropic-messages.js'), 'import "sdk";');
    write(join(app, 'node_modules/sdk/index.js'), '');
    await pack();
  });
  afterEach(() => {
    jest.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  it('accepts an app with all packages', () => {
    expect(check).not.toThrow();
  });

  it('rejects a package that exists only outside the packed app', () => {
    const sdk = join(app, 'node_modules/sdk');
    const outside = join(root, 'node_modules/sdk');
    cpSync(sdk, outside, { recursive: true });
    rmSync(sdk, { recursive: true });
    expect(check).toThrow('"sdk" is missing in the packed app');
    // A link to the build machine breaks on the computer of a user.
    symlinkSync(outside, sdk, 'junction');
    const before = process.env['NODE_OPTIONS'];
    process.env['NODE_OPTIONS'] = '--preserve-symlinks';
    try {
      expect(check).toThrow('"sdk" is missing in the packed app');
    } finally {
      if (before === undefined) delete process.env['NODE_OPTIONS'];
      else process.env['NODE_OPTIONS'] = before;
    }
  });

  it('rejects a missing package, worker, or app', () => {
    rmSync(join(app, 'node_modules/sdk'), { recursive: true });
    expect(check).toThrow("Cannot find package 'sdk'");
    rmSync(join(app, 'pi-worker.mjs'));
    expect(check).toThrow('pi-worker.mjs is not in app.asar.unpacked');
    rmSync(join(root, 'release'), { recursive: true });
    expect(check).toThrow('No app.asar found');
  });

  it('checks each app of the release', () => {
    write(join(root, 'release/mac/Ptah.app/Resources/app.asar'), '');
    expect(check).toThrow('Resources');
  });

  it('rejects native files of the Pi terminal, also in a nested copy', async () => {
    write(
      join(
        app,
        'node_modules/sdk/node_modules/@earendil-works/pi-tui/native/x/clip.node',
      ),
      '',
    );
    await pack();
    expect(check).toThrow('pi-tui has native files');
  });
});
