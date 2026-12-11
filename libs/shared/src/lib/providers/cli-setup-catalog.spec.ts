import { SYSTEM_CLI_TYPES } from '../types/agent-process.types';
import {
  CLI_SETUP_CATALOG,
  CLI_SETUP_PROVIDER_IDS,
  cliSetupEntry,
  isCliSetupPlatform,
  isCliSetupProviderId,
  nativeInstallerFor,
  troubleshootingFor,
  type CliNativeInstaller,
  type CliScriptInstaller,
  type CliWingetInstaller,
} from './cli-setup-catalog';
import { ANTHROPIC_PROVIDERS } from './provider-registry';

const SCRIPT_URL = /^https:\/\/[A-Za-z0-9./_-]+$/;
const WINGET_ID = /^[A-Za-z0-9.]+$/;

const allInstallers = (): CliNativeInstaller[] =>
  CLI_SETUP_PROVIDER_IDS.flatMap((id) =>
    Object.values(CLI_SETUP_CATALOG[id].installers).filter(
      (installer): installer is CliNativeInstaller => installer !== undefined,
    ),
  );

describe('CLI_SETUP_CATALOG', () => {
  it('has one entry per provider id, keyed by its own id', () => {
    expect(Object.keys(CLI_SETUP_CATALOG).sort()).toEqual(
      [...CLI_SETUP_PROVIDER_IDS].sort(),
    );
    for (const id of CLI_SETUP_PROVIDER_IDS) {
      expect(cliSetupEntry(id).providerId).toBe(id);
    }
  });

  it('uses only provider registry ids and known detection types', () => {
    const registryIds = new Set(ANTHROPIC_PROVIDERS.map((entry) => entry.id));
    for (const id of CLI_SETUP_PROVIDER_IDS) {
      expect(registryIds.has(id)).toBe(true);
      expect(SYSTEM_CLI_TYPES).toContain(CLI_SETUP_CATALOG[id].cliType);
    }
  });

  it('fetches every install script from a constant, plain HTTPS URL', () => {
    const scripts = allInstallers().filter(
      (installer): installer is CliScriptInstaller =>
        installer.kind !== 'windows-winget',
    );
    expect(scripts.length).toBeGreaterThan(0);
    for (const installer of scripts) {
      expect(installer.scriptUrl).toMatch(SCRIPT_URL);
      expect(installer.displayCommand).toContain(installer.scriptUrl);
    }
  });

  it('pins every winget id to a plain package id', () => {
    const winget = allInstallers().filter(
      (installer): installer is CliWingetInstaller =>
        installer.kind === 'windows-winget',
    );
    expect(winget).toHaveLength(1);
    for (const installer of winget) {
      expect(installer.wingetId).toMatch(WINGET_ID);
    }
    expect(nativeInstallerFor('copilot-cli', 'win32')).toEqual({
      kind: 'windows-winget',
      wingetId: 'GitHub.Copilot',
      displayCommand: 'winget install GitHub.Copilot',
    });
  });

  it('pairs each installer kind with its operating system', () => {
    for (const id of CLI_SETUP_PROVIDER_IDS) {
      const { installers } = CLI_SETUP_CATALOG[id];
      for (const platform of ['darwin', 'linux'] as const) {
        const kind = installers[platform]?.kind;
        if (kind) expect(kind.startsWith('posix-')).toBe(true);
      }
      const win = installers.win32?.kind;
      if (win) expect(win.startsWith('windows-')).toBe(true);
    }
  });

  it('keeps the Claude Code rows equal to the commands shown today', () => {
    const claude = cliSetupEntry('claude-cli');
    expect(claude.startCommand).toBe('claude');
    expect(claude.docsUrl).toBe('https://code.claude.com/docs/en/setup');
    expect(claude.manualCommands).toEqual([
      {
        id: 'unix',
        tab: 'unix',
        label: 'macOS, Linux, WSL (Terminal)',
        command: 'curl -fsSL https://claude.ai/install.sh | bash',
      },
      {
        id: 'powershell',
        tab: 'windows',
        label: 'Windows PowerShell (prompt starts with PS)',
        command: 'irm https://claude.ai/install.ps1 | iex',
      },
      {
        id: 'cmd',
        tab: 'windows',
        label: 'Windows CMD (prompt has no PS)',
        command:
          'curl -fsSL https://claude.ai/install.cmd -o install.cmd && install.cmd && del install.cmd',
      },
      {
        id: 'npm',
        tab: 'npm',
        label: 'Any system with Node.js 22 or later (do not use sudo)',
        command: 'npm install -g @anthropic-ai/claude-code',
      },
    ]);
  });

  it('keeps Codex sign-in in the app and every other provider in a terminal', () => {
    for (const id of CLI_SETUP_PROVIDER_IDS) {
      expect(CLI_SETUP_CATALOG[id].signIn.primary).toBe(
        id === 'openai-codex' ? 'in-app' : 'terminal',
      );
    }
  });

  it('ends every next-steps list with the close-the-terminal step and fills the copy', () => {
    for (const id of CLI_SETUP_PROVIDER_IDS) {
      const entry = CLI_SETUP_CATALOG[id];
      expect(entry.signIn.nextSteps.at(-1)).toBe(
        "When you're done, close the terminal — Ptah updates the status here automatically.",
      );
      expect(entry.accountRequirement.trim()).not.toBe('');
      expect(entry.docsUrl).toMatch(/^https:\/\//);
      expect(entry.manualCommands.length).toBeGreaterThan(0);
      expect(entry.installDirs.length).toBeGreaterThan(0);
      const tips = troubleshootingFor(id, 'linux');
      expect(tips.some((tip) => tip.includes('restart Ptah'))).toBe(true);
      expect(tips.some((tip) => tip.includes('per-user'))).toBe(true);
    }
  });

  it('shows the macOS Automation tip only on macOS', () => {
    const automation = (platform: 'darwin' | 'linux' | 'win32') =>
      troubleshootingFor('claude-cli', platform).some((tip) =>
        tip.includes('Privacy & Security → Automation'),
      );
    expect(automation('darwin')).toBe(true);
    expect(automation('linux')).toBe(false);
    expect(automation('win32')).toBe(false);
  });

  it('narrows provider ids and platforms', () => {
    expect(isCliSetupProviderId('kimi-cli')).toBe(true);
    expect(isCliSetupProviderId('cursor-cli')).toBe(false);
    expect(isCliSetupProviderId(42)).toBe(false);
    expect(isCliSetupPlatform('darwin')).toBe(true);
    expect(isCliSetupPlatform('freebsd')).toBe(false);
    expect(nativeInstallerFor('claude-cli', 'linux')?.kind).toBe('posix-curl-bash');
  });

  it('lists the native install folders the post-install PATH update adds', () => {
    expect(CLI_SETUP_CATALOG['kimi-cli'].installDirs).toContainEqual({
      base: 'home',
      segments: ['.kimi-code', 'bin'],
    });
    expect(CLI_SETUP_CATALOG['copilot-cli'].installDirs).toContainEqual({
      base: 'localAppData',
      segments: ['Microsoft', 'WinGet', 'Links'],
    });
  });
});
