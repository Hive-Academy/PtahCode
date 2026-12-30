import assert from 'node:assert/strict';
import { test } from 'node:test';

import { decideMac, macReason } from './macos-decision.mjs';

const decide = (files, texts = {}, eventName = 'pull_request') =>
  decideMac({
    eventName,
    listFiles: () => files,
    readTexts: (file) => [texts[file] ?? 'export const a = 1;'],
  });

test('leaves macOS out for docs, frontend and plain backend changes', () => {
  const files = [
    'README.md',
    '.ptah/specs/TASK_1/task.md',
    'libs/frontend/chat/src/lib/a.component.ts',
    'libs/web/ui/src/index.ts',
    'apps/ptah-landing-page/src/main.ts',
    'libs/backend/bots/src/lib/a.ts',
    'libs/backend/bots/src/lib/a.spec.ts',
    'libs/shared/src/lib/types/a.ts',
    'libs/frontend/chat/src/lib/electron-shell.component.ts',
    'apps/ptah-electron-e2e/scripts/run.sh',
    'libs/backend/agent-sdk/src/lib/shell-write-classifier.spec.ts',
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
  ]) {
    assert.equal(decide([file], { [file]: text }).macos, true, text);
  }
});

test('looks at the old text too, so removed platform code counts', () => {
  const reason = macReason('libs/backend/bots/src/lib/a.ts', () => [
    "if (process.platform === 'win32') {}",
    'export {};',
  ]);
  assert.equal(reason, 'platform-dependent code');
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
    }).macos,
    true,
  );
  assert.equal(
    decideMac({
      eventName: 'pull_request',
      listFiles: () => ['libs/backend/bots/src/lib/a.ts'],
      readTexts: broken,
    }).macos,
    true,
  );
});
