import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  symlinkSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStaticResolver } from './static-files';
it('checks lexical and physical containment and classifies regular files', () => {
  const root = mkdtempSync(join(tmpdir(), 'ptah-static-'));
  try {
    const dir = join(root, 'renderer');
    mkdirSync(dir);
    for (const name of ['main-AB12CD34.js', 'main.css', 'index.html'])
      writeFileSync(join(dir, name), '');
    writeFileSync(join(root, 'pair.html'), '');
    symlinkSync(root, join(dir, 'escape'), 'junction');
    const files = createStaticResolver(dir, root);
    for (const segments of [
      ['..', 'pair.html'],
      ['escape', 'pair.html'],
      ['escape'],
      ['index.html'],
      ['missing'],
      [root],
    ])
      expect(files.resolve('renderer', segments)).toBeNull();
    expect(files.resolve('renderer', ['main-AB12CD34.js'])).toMatchObject({
      cache: 'immutable',
      mime: 'text/javascript; charset=utf-8',
    });
    expect(files.resolve('renderer', ['main.css'])).toMatchObject({
      cache: 'no-cache',
      mime: 'text/css; charset=utf-8',
    });
    expect(files.resolve('assets', ['pair.html'])).toMatchObject({
      cache: 'no-store',
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
