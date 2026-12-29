# Skill mirror gate for TASK_2026_2576

The real check passed for 20 pairs, including 17 identical trees and three known differences. Six plugin-only skills and eight local-only skills were informational.

I added scripts/validate-skill-mirrors.mjs and the validate-skill-mirrors npm command. A standalone Node script lets the content-manifest workflow compare every mirrored file without installing TypeScript or other dependencies. The existing validate-skill command and orchestration validator are unchanged. The workflow watches local skills and the new validator alongside plugins. The mirror step runs even if the manifest check fails, unless the job is cancelled.

## Baseline

These byte differences predate TASK_2026_2576. Reconciliation is a separate task.

- plugins/ptah-core/skills/agent-lanes/SKILL.md
- plugins/ptah-core/skills/session-handoff/SKILL.md
- plugins/ptah-core/skills/ptah-surface-authoring/references/ptah-ui.md

Missing or extra files still fail within paired trees. A matching allowlisted file fails with a deletion instruction.

## Verification

No TypeScript changed. Node syntax checking passed. ESLint passed with two warnings because JSON and YAML lack matching configuration. Both parsed separately. No matching CLI skill for this Node and CI task was listed.

To honor the no-write rule I made the agent-lanes copy identical in memory only, restored the original read function in finally and confirmed the real bytes still differ. The validator failed as expected with exit 1. Git status showed no changes under either skills tree. The unrelated library edits were already present.

An additional synthetic test initially failed in its own mock because Node's module loader passed a URL. I corrected the mock to forward those reads. The rerun correctly failed on all three planted differences. No unexpected check failure remains. The hosted workflow was not run.

## Commands and captured output

### Syntax

```bash
node --check scripts/validate-skill-mirrors.mjs
```

Exit 0

No output.

### Real repository

```bash
npm run validate-skill-mirrors
```

Exit 0

```text

> @ptah-extension/source@0.0.0 validate-skill-mirrors
> node scripts/validate-skill-mirrors.mjs

Known drift: plugins/ptah-core/skills/agent-lanes/SKILL.md
Known drift: plugins/ptah-core/skills/ptah-surface-authoring/references/ptah-ui.md
Known drift: plugins/ptah-core/skills/session-handoff/SKILL.md
Plugin only: plugins/ptah-dotnet/skills/dotnet-solution-architect
Plugin only: plugins/ptah-dotnet/skills/dotnet-solution-initializer
Plugin only: plugins/ptah-dotnet/skills/nx-dotnet-workspace
Plugin only: plugins/ptah-react/skills/composition-patterns
Plugin only: plugins/ptah-react/skills/react-best-practices
Plugin only: plugins/ptah-react/skills/react-nx-patterns
Local only: .claude/skills/angular-component
Local only: .claude/skills/angular-developer
Local only: .claude/skills/execute-phase-gated-task
Local only: .claude/skills/frontend-design
Local only: .claude/skills/nx-workspace
Local only: .claude/skills/playwright-cli
Local only: .claude/skills/tailwind-css-patterns
Local only: .claude/skills/typescript-advanced-types
Checked 20 skill mirrors.
```

### ESLint

```bash
npx eslint scripts/validate-skill-mirrors.mjs package.json .github/workflows/content-manifest.yml
```

Exit 0

```text

.github/workflows/content-manifest.yml
  0:0  warning  File ignored because no matching configuration was supplied

package.json
  0:0  warning  File ignored because no matching configuration was supplied

✖ 2 problems (0 errors, 2 warnings)

```

### Baseline removal guard (expected failure)

```bash
node --input-type=module <<'NODE'
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import assert from 'node:assert/strict';
const read = fs.readFileSync;
const fixture = new Map();
const local = '.claude/skills/agent-lanes/SKILL.md';
const source = 'plugins/ptah-core/skills/agent-lanes/SKILL.md';
fixture.set(local, read(local));
fs.readFileSync = (path, ...args) => fixture.get(path) ?? read(path, ...args);
try {
  fixture.set(local, read(source));
  syncBuiltinESMExports();
  await import('./scripts/validate-skill-mirrors.mjs');
} finally {
  fs.readFileSync = read;
  syncBuiltinESMExports();
  assert(!read(local).equals(read(source)));
  console.log('Restored original reads and confirmed the real files still differ.');
}
NODE
```

Exit 1

```text
Files now match. Delete the allowlist entry for plugins/ptah-core/skills/agent-lanes/SKILL.md
Known drift: plugins/ptah-core/skills/ptah-surface-authoring/references/ptah-ui.md
Known drift: plugins/ptah-core/skills/session-handoff/SKILL.md
Plugin only: plugins/ptah-dotnet/skills/dotnet-solution-architect
Plugin only: plugins/ptah-dotnet/skills/dotnet-solution-initializer
Plugin only: plugins/ptah-dotnet/skills/nx-dotnet-workspace
Plugin only: plugins/ptah-react/skills/composition-patterns
Plugin only: plugins/ptah-react/skills/react-best-practices
Plugin only: plugins/ptah-react/skills/react-nx-patterns
Local only: .claude/skills/angular-component
Local only: .claude/skills/angular-developer
Local only: .claude/skills/execute-phase-gated-task
Local only: .claude/skills/frontend-design
Local only: .claude/skills/nx-workspace
Local only: .claude/skills/playwright-cli
Local only: .claude/skills/tailwind-css-patterns
Local only: .claude/skills/typescript-advanced-types
Checked 20 skill mirrors.
Restored original reads and confirmed the real files still differ.
```

### Configuration parsing

```bash
node -e "JSON.parse(require('node:fs').readFileSync('package.json','utf8')); require('yaml').parse(require('node:fs').readFileSync('.github/workflows/content-manifest.yml','utf8')); console.log('JSON and YAML parsed.')"
```

Exit 0

```text
JSON and YAML parsed.
```

### Synthetic test (fixture error)

```bash
node --input-type=module <<'NODE'
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const tree = {
  plugins: ['demo/'],
  'plugins/demo/skills': ['example/'],
  '.claude/skills': ['example/'],
  'plugins/demo/skills/example': ['refs/'],
  '.claude/skills/example': ['refs/'],
  'plugins/demo/skills/example/refs': ['missing.md', 'binary'],
  '.claude/skills/example/refs': ['extra.md', 'binary'],
};
fs.existsSync = path => path in tree;
fs.readdirSync = path => tree[path].map(item => ({
  name: item.replace(/\/$/, ''), isDirectory: () => item.endsWith('/')
}));
fs.readFileSync = path => Buffer.from([path.startsWith('plugins/') ? 255 : 254]);
syncBuiltinESMExports();
await import('./scripts/validate-skill-mirrors.mjs');
NODE
```

Exit 1

```text
file://[eval1]:16
fs.readFileSync = path => Buffer.from([path.startsWith('plugins/') ? 255 : 254]);
                                            ^

TypeError: path.startsWith is not a function
    at fs.readFileSync (file://[eval1]:16:45)
    at readFileSync (node:internal/modules/helpers:76:43)
    at Object.loaderMethodWrapper [as readFileSync] (node:internal/modules/helpers:125:12)
    at getSourceSync (node:internal/modules/esm/load:38:28)
    at defaultLoadSync (node:internal/modules/esm/load:154:34)
    at #loadAndMaybeBlockOnLoaderThread (node:internal/modules/esm/loader:857:12)
    at #loadSync (node:internal/modules/esm/loader:889:53)
    at ModuleLoader.load (node:internal/modules/esm/loader:838:26)
    at ModuleLoader.loadAndTranslate (node:internal/modules/esm/loader:540:31)
    at #getOrCreateModuleJobAfterResolve (node:internal/modules/esm/loader:606:36)

Node.js v26.15.0
```

### Corrected synthetic test (expected failure)

```bash
node --input-type=module <<'NODE'
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const tree = {
  plugins: ['demo/'],
  'plugins/demo/skills': ['example/'],
  '.claude/skills': ['example/'],
  'plugins/demo/skills/example': ['refs/'],
  '.claude/skills/example': ['refs/'],
  'plugins/demo/skills/example/refs': ['missing.md', 'binary'],
  '.claude/skills/example/refs': ['extra.md', 'binary'],
};
fs.existsSync = path => path in tree;
fs.readdirSync = path => tree[path].map(item => ({
  name: item.replace(/\/$/, ''), isDirectory: () => item.endsWith('/')
}));
const read = fs.readFileSync;
fs.readFileSync = (path, ...args) => typeof path !== "string" ? read(path, ...args) : Buffer.from([path.startsWith('plugins/') ? 255 : 254]);
syncBuiltinESMExports();
await import('./scripts/validate-skill-mirrors.mjs');
NODE
```

Exit 1

```text
Bytes differ: plugins/demo/skills/example/refs/binary
Extra mirror file: .claude/skills/example/refs/extra.md
Missing mirror file: .claude/skills/example/refs/missing.md
Checked 1 skill mirrors.
```

## Worktree after the baseline test

Ptah inspection used git status and diff_stat against the worktree root.

```text
ptah_inspect root=<worktree> ops=2 ok=2 failed=0
## 1 git status
## feat/new-project-guided-setup
 M .github/workflows/content-manifest.yml
 M libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.spec.ts
 M libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.ts
 M libs/backend/rpc-handlers/src/lib/harness/harness-constants.spec.ts
 M libs/backend/rpc-handlers/src/lib/harness/harness-constants.ts
 M libs/shared/src/lib/constants/stack-profiles.ts
 M libs/shared/src/lib/types/stack-profile.types.ts
 M package.json
?? .ptah/specs/TASK_2026_2576_66a5/
?? scripts/validate-skill-mirrors.mjs

## 2 git diff_stat
 .github/workflows/content-manifest.yml             |   8 +-
 .../src/lib/handlers/harness-rpc.handlers.spec.ts  |  21 +++-
 .../src/lib/handlers/harness-rpc.handlers.ts       |  11 ++
 .../src/lib/harness/harness-constants.spec.ts      |  60 +++++++--
 .../src/lib/harness/harness-constants.ts           | 134 +++++++++++++++++++--
 libs/shared/src/lib/constants/stack-profiles.ts    |   6 +
 libs/shared/src/lib/types/stack-profile.types.ts   |  17 ++-
 package.json                                       |   1 +
 8 files changed, 234 insertions(+), 24 deletions(-)
```

