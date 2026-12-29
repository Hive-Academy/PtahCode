/**
 * `readInotifyWatchBudget` — unit specs (TASK_2026_2502 F4).
 *
 * Every `/proc` read is injected, so the specs run the same on every platform.
 */
import {
  WATCH_BUDGET_WARN_FRACTION,
  describeWatchBudget,
  readInotifyWatchBudget,
} from './inotify-watch-budget';

const LIMIT_FILE = '/proc/sys/fs/inotify/max_user_watches';

/** Two watches, in the exact shape `/proc/<pid>/fdinfo/<fd>` writes. */
const TWO_WATCHES = [
  'pos:\t0',
  'flags:\t02004000',
  'mnt_id:\t19',
  'inotify wd:3 ino:1a2b sdev:fc00001 mask:fce ignored_mask:0',
  'inotify wd:2 ino:1a2c sdev:fc00001 mask:fce ignored_mask:0',
  '',
].join('\n');

const NO_WATCHES = ['pos:\t0', 'flags:\t02', 'mnt_id:\t19', ''].join('\n');

function probe(
  files: Record<string, string>,
  descriptors: readonly string[],
  platform: NodeJS.Platform = 'linux',
) {
  return readInotifyWatchBudget({
    platform,
    listDescriptors: () => descriptors,
    readTextFile: (filePath) => {
      const content = files[filePath];
      if (content === undefined) throw new Error(`ENOENT ${filePath}`);
      return content;
    },
  });
}

describe('readInotifyWatchBudget', () => {
  it('counts one watch per `inotify wd:` line over every descriptor', () => {
    const snapshot = probe(
      {
        [LIMIT_FILE]: '65536\n',
        '/proc/self/fdinfo/3': TWO_WATCHES,
        '/proc/self/fdinfo/4': NO_WATCHES,
        '/proc/self/fdinfo/5': TWO_WATCHES,
      },
      ['3', '4', '5'],
    );

    expect(snapshot).toEqual({
      watches: 4,
      limit: 65536,
      usedFraction: 4 / 65536,
    });
  });

  it('returns null off Linux without reading anything', () => {
    const readTextFile = jest.fn<string, [string]>();
    const listDescriptors = jest.fn<readonly string[], []>();

    const snapshot = readInotifyWatchBudget({
      platform: 'win32',
      readTextFile,
      listDescriptors,
    });

    expect(snapshot).toBeNull();
    expect(readTextFile).not.toHaveBeenCalled();
    expect(listDescriptors).not.toHaveBeenCalled();
  });

  it('returns null when /proc cannot be listed', () => {
    const snapshot = readInotifyWatchBudget({
      platform: 'linux',
      listDescriptors: () => {
        throw new Error('EACCES');
      },
      readTextFile: () => '65536',
    });

    expect(snapshot).toBeNull();
  });

  it('skips a descriptor closed between the listing and the read', () => {
    const snapshot = probe(
      { [LIMIT_FILE]: '8192\n', '/proc/self/fdinfo/3': TWO_WATCHES },
      ['3', '4'],
    );

    expect(snapshot?.watches).toBe(2);
  });

  it('reports the count with an unknown fraction when the ceiling is unreadable', () => {
    const snapshot = probe({ '/proc/self/fdinfo/3': TWO_WATCHES }, ['3']);

    expect(snapshot).toEqual({ watches: 2, limit: 0, usedFraction: 0 });
  });

  it('crosses the warning fraction at the documented share of the ceiling', () => {
    const descriptors = ['3'];
    const watches = Array.from(
      { length: 900 },
      (_, index) => `inotify wd:${index} ino:0 sdev:0`,
    ).join('\n');

    const snapshot = probe(
      { [LIMIT_FILE]: '1000', '/proc/self/fdinfo/3': watches },
      descriptors,
    );

    expect(snapshot?.usedFraction).toBeGreaterThanOrEqual(
      WATCH_BUDGET_WARN_FRACTION,
    );
  });
});

describe('describeWatchBudget', () => {
  it('names the root cost, the total and the percentage', () => {
    expect(
      describeWatchBudget({ watches: 705, limit: 65536, usedFraction: 0.0107 }, 705),
    ).toBe(
      '705 watches added by this root; 705 held by this process of 65536 allowed (1.1%)',
    );
  });

  it('leaves the root cost out when it is unknown', () => {
    expect(
      describeWatchBudget({ watches: 100, limit: 1000, usedFraction: 0.1 }),
    ).toBe('100 held by this process of 1000 allowed (10%)');
  });

  it('says so rather than printing a meaningless 0% when the ceiling is unknown', () => {
    expect(
      describeWatchBudget({ watches: 100, limit: 0, usedFraction: 0 }, 10),
    ).toBe(
      '10 watches added by this root; 100 held by this process of an unknown ceiling',
    );
  });
});
