import { redactSecrets } from '@ptah-extension/shared';
import { InstallLogFilter } from './install-log-filter';

jest.mock('@ptah-extension/shared', () => {
  const shared = jest.requireActual<typeof import('@ptah-extension/shared')>(
    '@ptah-extension/shared',
  );
  return { ...shared, redactSecrets: jest.fn(shared.redactSecrets) };
});

describe('InstallLogFilter', () => {
  it.each([
    'GH_TOKEN',
    'GH_ENTERPRISE_TOKEN',
    'GITHUB_TOKEN',
    'GITHUB_ENTERPRISE_TOKEN',
  ])('redacts %s values with either separator across chunks', (key) => {
    for (const separator of ['=', ': ']) {
      const value = 'synthetic' + '-value';
      const line = key + separator + value;
      const filter = new InstallLogFilter();
      expect(filter.write(line.slice(0, 5))).toEqual([]);
      expect(filter.write(line.slice(5) + '\n')).toEqual([
        key + separator + '[removed]',
      ]);
      expect(new InstallLogFilter().write(line + '\n')).toEqual([
        key + separator + '[removed]',
      ]);
    }
  });
  it('redacts credential forms after joining chunks and stripping ANSI', () => {
    const tokens = [
      'ghp_' + 'fixture',
      'ghs_' + 'sample',
      'github_pat_' + 'example',
      'sk-' + 'synthetic',
      ['eyJfixture', 'payload', 'signature'].join('.'),
    ];
    for (const token of tokens) {
      const filter = new InstallLogFilter();
      expect(filter.write(token.slice(0, 2) + '\x1b[31')).toEqual([]);
      expect(filter.write('m' + token.slice(2) + '\n')).toEqual(['[removed]']);
    }
    expect(
      new InstallLogFilter().write(
        'Bearer demo\rGITHUB_TOKEN="fake value"\nhttps://user:pass@example.test/path?q=demo&x=2\n',
      ),
    ).toEqual([
      'Bearer [removed]',
      'GITHUB_TOKEN="[removed]"',
      'https://[removed]@example.test/path?[removed]',
    ]);
  });

  it('removes quoted and unquoted values for other gh_ names with = or :', () => {
    const cases: Array<[string, string]> = [
      ['GH_PAT=hunter2', '[removed]'],
      ['GH_PAT: hunter2', '[removed]'],
      ['GH_PAT="hunter 2"', '[removed]'],
      ["GH_PAT='hunter 2'", '[removed]'],
      ['gh_custom: "my \\"quoted\\" value" done', '[removed] done'],
      [
        'GH_AUTH_KEY=secret-val GH_TOKEN=kept-name /opt/task-runner/bin v2.108.0',
        '[removed] GH_TOKEN=[removed] /opt/task-runner/bin v2.108.0',
      ],
      ['GH_AUTH: Basic hunter2', '[removed]'],
      ['GH_PAT=abc;def', '[removed]'],
      ['GH_PAT=ab"cd"', '[removed]'],
      ['GH_PAT="hunter 2', '[removed]'],
      ['MY_GH_PAT=hunter2 /opt/bin', '[removed] /opt/bin'],
    ];
    for (const [input, expected] of cases) {
      expect(new InstallLogFilter().write(input + '\n')).toEqual([expected]);
    }
  });

  it('keeps paths, versions, credential-free URLs and CR progress readable', () => {
    const filter = new InstallLogFilter();
    const line =
      'install v2.3.0 /opt/task-runner/bin from https://example.test/pkg';
    expect(filter.write(line + '\r')).toEqual([line]);
    expect(filter.write('\n10%\r20%')).toEqual(['10%']);
    expect(filter.end()).toEqual(['20%']);
  });

  it('retains the credential prefix across long chunks under the limit', () => {
    const filter = new InstallLogFilter();
    expect(filter.write('password=' + 'x'.repeat(3100))).toEqual([]);
    expect(filter.write('synthetic-tail\n')).toEqual(['password=[removed]']);
  });

  it('preserves split UTF-8 in paths', () => {
    const filter = new InstallLogFilter();
    const bytes = Buffer.from('/tmp/é\n');
    expect(filter.write(bytes.subarray(0, -2))).toEqual([]);
    expect(filter.write(bytes.subarray(-2))).toEqual(['/tmp/é']);
  });

  it('accepts exactly 4096 and discards every part of an oversized line through CR or EOF', () => {
    const filter = new InstallLogFilter();
    const full = 'x'.repeat(4096);
    expect(filter.write(full + '\n')).toEqual([full]);
    expect(filter.write('password=' + full)).toEqual([]);
    expect(filter.write('private tail\rprogress\n' + full + 'z')).toEqual([
      '[long line removed]',
      'progress',
    ]);
    expect(filter.end()).toEqual(['[long line removed]']);
    expect(filter.end()).toEqual([]);
  });

  it('drops the entire line on a redactor exception and resumes', () => {
    jest.mocked(redactSecrets).mockImplementationOnce(() => {
      throw new Error('private exception');
    });
    expect(new InstallLogFilter().write('private input\nnext\n')).toEqual([
      'next',
    ]);
  });
});
