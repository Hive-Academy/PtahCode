export { cliInstallDirectories } from './cli-install-dirs';
export {
  CLI_INSTALL_FLUSH_MS,
  CLI_INSTALL_MAX_LINE_CHARS,
  CLI_INSTALL_MAX_LINES,
  CLI_INSTALL_TIMEOUT_MS,
  CliInstallRunner,
  type CliInstallRunnerDeps,
  type CliInstallStateListener,
} from './cli-install-runner';
export {
  CliSignInLauncher,
  type CliSignInLauncherDeps,
} from './cli-sign-in-launcher';
export {
  findInstalledCli,
  type ClaudeInstallFinder,
  type CliSetupDetectionDeps,
  type CliSetupDetectionMode,
  type CliSetupDetectionSource,
  type InstalledCli,
} from './cli-setup-detection';

export {
  GhExecutableResolver,
  GhProcess,
  GhUseLock,
  GithubSetupService,
  ghEnvironment,
  ghRelease,
  gitExecutable,
  type ExternalPagePort,
  type FolderPickerPort,
  type GhRequestPort,
  type MainWindowPort,
} from '../github-cli';
// Types only: the native file tests of the host load these modules by path.
export type {
  buildGitClonePrefix,
  executableGuard,
  GH_VERSION,
  GhInstaller,
  GhProcessPort,
  ghPaths,
  preparePrivateStage,
  publishStage,
  readFolderIdentity,
} from '../github-cli';
