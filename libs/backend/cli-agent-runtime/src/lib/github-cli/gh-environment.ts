import { installerEnvironment } from '../cli-setup/cli-install-env';
import { fullyQualified, pathRules } from './gh-paths';

type Environment = Readonly<Record<string, string | undefined>>;

export function executableDirectories(
  env: Environment,
  platform = process.platform,
): string[] {
  const key =
    platform === 'win32'
      ? Object.keys(env)
          .sort()
          .find((k) => k.toUpperCase() === 'PATH')
      : 'PATH';
  return (key ? (env[key] ?? '') : '')
    .split(pathRules(platform).delimiter)
    .filter((entry) => fullyQualified(entry, platform));
}

export function ghEnvironment(
  env: Environment = process.env,
  platform = process.platform,
): Record<string, string> {
  const result = installerEnvironment(env);
  for (const key of Object.keys(result)) {
    if (['PATH', 'LC_ALL'].includes(key.toUpperCase())) delete result[key];
  }
  const dirs = executableDirectories(env, platform);
  // A null device is never a directory. An empty component would search cwd.
  result['PATH'] = dirs.length
    ? dirs.join(pathRules(platform).delimiter)
    : platform === 'win32'
      ? 'C:\\NUL'
      : '/dev/null';
  for (const key of ['GH_CONFIG_DIR', 'DBUS_SESSION_BUS_ADDRESS']) {
    if (env[key] !== undefined) result[key] = env[key];
  }
  return Object.assign(result, {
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
}
