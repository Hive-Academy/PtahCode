import { fullyQualified, ghPaths } from './gh-paths';

describe('ghPaths', () => {
  it('keeps the stable executable under the platform data directory', () => {
    expect(ghPaths('win32', { LOCALAPPDATA: 'D:\\Local' }).executable).toBe(
      'D:\\Local\\Ptah\\tools\\gh\\bin\\gh.exe',
    );
    expect(ghPaths('darwin', {}, '/home/example').bin).toBe(
      '/home/example/Library/Application Support/Ptah/tools/gh/bin',
    );
    expect(
      ghPaths('linux', { XDG_DATA_HOME: '/data' }, '/home/example').root,
    ).toBe('/data/ptah/tools/gh');
    expect(ghPaths('linux', { XDG_DATA_HOME: '.' }, '/home/example').root).toBe(
      '/home/example/.local/share/ptah/tools/gh',
    );
  });
  it('refuses drive-relative and current-drive roots', () => {
    for (const path of ['C:bin', '\\bin', '.', ''])
      expect(fullyQualified(path, 'win32')).toBe(false);
    expect(() => ghPaths('win32', { LOCALAPPDATA: 'C:local' })).toThrow();
  });
});
