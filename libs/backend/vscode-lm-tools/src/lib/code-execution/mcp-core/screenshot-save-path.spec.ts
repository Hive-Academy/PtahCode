import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  resolveContainedScreenshotPath,
  writeContainedScreenshot,
} from './screenshot-save-path';

const IMAGE = Buffer.from('image-bytes');

describe('screenshot save path', () => {
  let base: string;
  let root: string;
  let outside: string;
  let folder: string;

  beforeEach(async () => {
    base = await fs.mkdtemp(path.join(os.tmpdir(), 'ptah-shot-'));
    root = path.join(base, 'workspace');
    outside = path.join(base, 'outside');
    folder = path.join(root, '.ptah', 'screenshots');
    await fs.mkdir(root);
    await fs.mkdir(outside);
  });

  afterEach(async () => {
    await fs.rm(base, { recursive: true, force: true });
  });

  /** A refusal must also leave nothing behind outside the folder. */
  async function expectRefused(
    saveTo: unknown,
    reason: RegExp,
    workspaceRoot: string | undefined = root,
  ): Promise<void> {
    const result = await writeContainedScreenshot(
      saveTo,
      'png',
      workspaceRoot,
      IMAGE,
    );
    expect(result).toEqual({
      ok: false,
      reason: expect.stringMatching(reason),
    });
    await expect(fs.readdir(outside)).resolves.toEqual([]);
  }

  it.each([
    ['home.png', 'home.png'],
    ['  home.png  ', 'home.png'],
    ['login/dark/home.webp', 'login/dark/home.webp'],
    ['login/../home.JPG', 'home.JPG'],
    ['..home.png', '..home.png'],
    ['home', 'home.jpeg'],
  ])('writes %p to %p inside the folder', async (saveTo, expected) => {
    const filePath = path.join(folder, ...expected.split('/'));
    await expect(
      writeContainedScreenshot(saveTo, 'jpeg', root, IMAGE),
    ).resolves.toEqual({ ok: true, filePath });
    await expect(fs.readFile(filePath)).resolves.toEqual(IMAGE);
  });

  it('accepts an absolute path inside the folder', async () => {
    const filePath = path.join(folder, 'sub', 'home.png');
    await expect(
      resolveContainedScreenshotPath(filePath, 'png', root),
    ).resolves.toEqual({ ok: true, filePath });
  });

  it('replaces the bytes of an existing screenshot', async () => {
    await writeContainedScreenshot(
      'home.png',
      'png',
      root,
      Buffer.alloc(100, 1),
    );
    await writeContainedScreenshot('home.png', 'png', root, IMAGE);
    await expect(fs.readFile(path.join(folder, 'home.png'))).resolves.toEqual(
      IMAGE,
    );
  });

  it('refuses a relative path that leaves the folder', async () => {
    await expectRefused('../x.png', /outside/);
    await expectRefused('../../../outside/x.png', /outside/);
    await expectRefused('../screenshots-other/x.png', /outside/);
  });

  it('refuses an absolute path outside the folder', async () => {
    await expectRefused(path.join(outside, 'x.png'), /outside/);
    await expectRefused(path.join(root, 'x.png'), /outside/);
  });

  it.each(['x.json', 'x.png.sh', '.bashrc.txt', 'x.', '../../settings.json'])(
    'refuses the extension of %p',
    async (saveTo) => {
      await expectRefused(saveTo, /extension/);
    },
  );

  it('refuses empty, NUL and non-string names', async () => {
    await expectRefused('', /empty/);
    await expectRefused('   ', /empty/);
    await expectRefused(42, /empty/);
    await expectRefused('a\0b.png', /not valid/);
  });

  it('refuses to save without a workspace root', async () => {
    await expect(
      writeContainedScreenshot('x.png', 'png', undefined, IMAGE),
    ).resolves.toEqual({ ok: false, reason: 'no workspace folder is open' });
    await expectRefused('x.png', /no workspace/, '');
    await expectRefused('x.png', /no workspace/, 'relative/root');
  });

  it('reports a write failure instead of throwing', async () => {
    await expectRefused(
      'x.png',
      /could not be written \(ENOENT\)/,
      path.join(base, 'missing'),
    );
  });

  it('refuses a sub-folder that is a link to another place', async () => {
    await fs.mkdir(folder, { recursive: true });
    await fs.symlink(outside, path.join(folder, 'link'), 'junction');
    await expectRefused('link/x.png', /link/);
    await expectRefused('link/deeper/x.png', /link/);
  });

  it.each([['.ptah'], ['.ptah/screenshots']])(
    'refuses when %p itself is a link out of the workspace',
    async (linked) => {
      const linkPath = path.join(root, ...linked.split('/'));
      await fs.mkdir(path.dirname(linkPath), { recursive: true });
      await fs.symlink(outside, linkPath, 'junction');
      await expectRefused('x.png', /link/);
    },
  );

  it('refuses an existing target that is a link or a folder', async () => {
    await fs.mkdir(path.join(folder, 'dir.png'), { recursive: true });
    await expectRefused('dir.png', /link or a file/);
    if (process.platform !== 'win32') {
      // A file symlink needs a privilege on Windows.
      await fs.symlink(path.join(outside, 'x'), path.join(folder, 'x.png'));
      await expectRefused('x.png', /link/);
    }
  });
});
