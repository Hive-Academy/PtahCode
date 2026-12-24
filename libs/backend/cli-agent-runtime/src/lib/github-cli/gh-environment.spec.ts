import { executableDirectories, ghEnvironment } from './gh-environment';

describe('ghEnvironment', () => {
  it('discards inherited tokens, gh overrides and git configuration', () => {
    const env = ghEnvironment(
      {
        PATH: ':relative:/opt/bin::.',
        GH_TOKEN: 'synthetic',
        GITHUB_TOKEN: 'synthetic',
        GH_ENTERPRISE_TOKEN: 'synthetic',
        Gh_Debug: '1',
        GH_HOST: 'elsewhere',
        GH_REPO: 'elsewhere',
        GIT_CONFIG_GLOBAL: 'elsewhere',
        GIT_ASKPASS: 'elsewhere',
        GH_CONFIG_DIR: '/config',
        DBUS_SESSION_BUS_ADDRESS: 'session',
      },
      'linux',
    );
    expect(env).toEqual({
      PATH: '/opt/bin',
      GH_CONFIG_DIR: '/config',
      DBUS_SESSION_BUS_ADDRESS: 'session',
      GH_PROMPT_DISABLED: '1',
      GH_NO_UPDATE_NOTIFIER: '1',
      GH_TELEMETRY: 'false',
      GH_PAGER: 'cat',
      NO_COLOR: '1',
      LC_ALL: 'C',
      GIT_TERMINAL_PROMPT: '0',
      GCM_INTERACTIVE: 'never',
      GIT_ASKPASS: '',
    });
  });
  it('canonicalizes Windows PATH and provides no empty search component', () => {
    const env = { Path: ';relative;\\root;D:\\safe;', path: 'D:relative' };
    expect(executableDirectories(env, 'win32')).toEqual(['D:\\safe']);
    expect(ghEnvironment(env, 'win32')).toMatchObject({ PATH: 'D:\\safe' });
    expect(ghEnvironment(env, 'win32')).not.toHaveProperty('Path');
    expect(ghEnvironment({ PATH: '.::' }, 'linux').PATH.split(':')).toEqual([
      '/dev/null',
    ]);
  });
});
