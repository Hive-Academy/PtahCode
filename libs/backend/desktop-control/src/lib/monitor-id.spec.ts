import { deriveMonitorId } from './monitor-id';
import { MONITOR_ID_PATTERN } from './operations';

describe('deriveMonitorId', () => {
  it('computes m + 8 lowercase zero-padded hex digits of 32-bit FNV-1a over UTF-8 bytes', () => {
    const cases: ReadonlyArray<readonly [input: string, expected: string]> = [
      ['', 'm811c9dc5'],
      ['a', 'me40c292c'],
      ['foobar', 'mbf9cf968'],
      ['SECRET42', 'mfe31c937'],
      ['U0VDUkVUNDI=', 'mdf010617'],
      ['display-1', 'm27b6fe5b'],
      ['pad-302', 'm002c164c'],
      ['é', 'm1e9de8c1'],
      ['🖥️', 'm264533d7'],
    ];

    for (const [nativeId, expected] of cases) {
      const id = deriveMonitorId(nativeId);
      expect(id).toBe(expected);
      expect(MONITOR_ID_PATTERN.test(id)).toBe(true);
    }
  });

  it('is deterministic across repeated calls for the same backend id', () => {
    expect(deriveMonitorId('\\\\.\\DISPLAY1')).toBe(
      deriveMonitorId('\\\\.\\DISPLAY1'),
    );
  });
});
