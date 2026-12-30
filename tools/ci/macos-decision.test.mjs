import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  decideMac,
  importClosure,
  macReason,
  printable,
} from './macos-decision.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const closure = importClosure(root);
const decide = (files, texts = {}, eventName = 'pull_request') =>
  decideMac({
    eventName,
    listFiles: () => files,
    readTexts: (file) => [texts[file] ?? 'export const a = 1;'],
    readClosure: () => closure,
  });

test('leaves macOS out only when every file is shown irrelevant', () => {
  const files = [
    'README.md',
    'docs/a.png',
    '.ptah/specs/TASK_1/task.md',
    'libs/frontend/chat/src/lib/electron-shell.component.ts',
    'libs/web/ui/src/index.ts',
    'apps/ptah-extension-webview/src/main.ts',
    'apps/ptah-landing-page/src/main.ts',
    'libs/backend/bots/src/lib/a.ts',
    'libs/backend/bots/src/lib/a.spec.ts',
  ];
  assert.equal(decide(files).macos, false);
});

test('runs macOS for every kind of trigger path', () => {
  for (const file of [
    '.github/workflows/ci.yml',
    '.github/actions/setup-ci/action.yml',
    'tools/ci/macos-decision.mjs',
    'package-lock.json',
    'tsconfig.base.json',
    'jest.preset.js',
    'libs/backend/bots/project.json',
    'libs/backend/vscode-core/src/services/git-info.service.ts',
    'libs/backend/vscode-core/src/services/git/git-root-cache.ts',
    'libs/backend/vscode-core/src/utils/exec-git.ts',
    'libs/backend/rpc-handlers/src/lib/handlers/git-rpc.handlers.ts',
    'libs/shared/src/lib/utils/path.utils.ts',
    'libs/backend/platform-electron/src/index.ts',
    'libs/backend/windows-job-native/src/job.cc',
    'libs/backend/vscode-lm-tools/src/lib/code-execution/services/browser-request-guard.ts',
    'apps/ptah-electron/src/di/pi/pi-gate.ts',
    'apps/ptah-electron/src/services/git-watcher.service.ts',
    'apps/ptah-electron/scripts/rebuild-native.js',
    'apps/ptah-electron/src/services/git-watcher.real-git.spec.ts',
    'apps/ptah-electron/src/di/safe-pid.ts',
    'libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/sandbox-wire.ts',
    'libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/sandbox-child-source.ts',
    'libs/backend/vscode-lm-tools/src/lib/code-execution/services/chrome-preferences.ts',
    'libs/backend/bots/project.json',
    'libs/backend/bots/src/assets/a.json',
    '.ptah/project-state.json',
    'scripts/a.mjs',
    '.github/workflows/semgrep.yml',
  ]) {
    assert.equal(decide(['README.md', file]).macos, true, file);
  }
});

test('runs macOS for platform-dependent code under any name', () => {
  const file = 'libs/backend/bots/src/lib/a.ts';
  for (const text of [
    "import { spawn } from 'node:child_process';",
    "if (process.platform === 'darwin') {}",
    'await fs.realpath(root);',
    'mkdtemp(join(os.tmpdir(), "x"));',
    "process.kill(-pid, 'SIGTERM');",
    'await handle.sync();',
    'fs.fsyncSync(fd);',
    'watch(directory, listener);',
    "server.listen('/run/a.sock');",
    'writeFileSync(file, data, { mode: 0o600 });',
  ]) {
    assert.equal(decide([file], { [file]: text }).macos, true, text);
  }
});

test('looks at the old text too, so removed platform code counts', () => {
  const reason = macReason(
    'libs/backend/bots/src/lib/a.ts',
    () => ["if (process.platform === 'win32') {}", 'export {};'],
    new Set(),
  );
  assert.equal(reason, 'operating system code');
});

test('fails safe', () => {
  assert.equal(decide(['new-top-level/a.ts']).macos, true);
  assert.equal(decide(['some-new-root-file']).macos, true);
  assert.equal(decide([]).macos, true);
  assert.equal(decide(['README.md'], {}, 'push').macos, true);
  assert.equal(decide(['README.md'], {}, '').macos, true);
  const broken = () => {
    throw new Error('no parent commit');
  };
  assert.equal(
    decideMac({
      eventName: 'pull_request',
      listFiles: broken,
      readTexts: broken,
      readClosure: () => new Set(),
    }).macos,
    true,
  );
  assert.equal(
    decideMac({
      eventName: 'pull_request',
      listFiles: () => ['libs/backend/bots/src/lib/a.ts'],
      readTexts: broken,
      readClosure: () => new Set(),
    }).macos,
    true,
  );
});

test('runs macOS for every file that the specs import', () => {
  assert.ok(closure.size > 100);
  for (const file of closure) {
    assert.equal(decide([file]).macos, true, file);
  }
});

test('keeps file names from writing workflow commands', () => {
  assert.equal(printable('a\n::error::b'), 'a\\u000a::error::b');
});
