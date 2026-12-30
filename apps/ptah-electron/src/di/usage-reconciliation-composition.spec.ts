import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ELECTRON_CONTAINER = join(__dirname, 'container.ts');
const CLI_CONTAINER = join(
  __dirname,
  '../../../../libs/backend/cli-engine/src/lib/container.ts',
);
const ACTIVATION = join(__dirname, '../activation');

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

// Keep this lifecycle guard independent of the full DI graph and native modules.
it('never starts transcript reconciliation in either production host', () => {
  for (const path of [ELECTRON_CONTAINER, CLI_CONTAINER]) {
    const composition = read(path);
    expect(composition).not.toMatch(/usageReconciliationService\.start\(/);
    expect(composition).not.toContain('setAfterPass');
    expect(composition).toContain(
      'resolve(RepositoryIdentityBackfillService).start()',
    );
    if (path === ELECTRON_CONTAINER) {
      expect(composition).toContain(
        'resolve(RepositoryIdentityBackfillService).stop()',
      );
    }
    expect(composition).toContain('TASK_2026_2254_b94b');
  }
});

it('stops CLI backfill through the common shutdown helper', () => {
  const shutdown = readFileSync(
    join(
      __dirname,
      '../../../../libs/backend/cli-engine/src/lib/bootstrap/shutdown-host-runtime.ts',
    ),
    'utf8',
  );
  // Whitespace and a trailing comma depend on the formatter, not on the behaviour.
  expect(shutdown).toMatch(
    /disposeSubsystem\(\s*container,\s*RepositoryIdentityBackfillService,\s*'repository identity backfill',\s*'stop',?\s*\)/,
  );
});

describe('Electron runs the usage import only in its worker (TASK_2026_2422)', () => {
  it('starts the worker client, never the in-process service', () => {
    const start = read(join(ACTIVATION, 'usage-import-start.ts'));
    expect(start).not.toContain('UsageReconciliationService');
    expect(start).toContain('USAGE_IMPORT_WORKER_CLIENT');
    expect(start).toContain('UsageImportWorkerClient');
  });

  it('never resolves the in-process service at quit or binds its collectors', () => {
    const composition = read(ELECTRON_CONTAINER);
    expect(composition).not.toContain('UsageReconciliationService');
    const phase2 = read(join(__dirname, 'phase-2-libraries.ts'));
    expect(phase2).not.toContain(
      'USAGE_RECONCILIATION_TOKENS.CLAUDE_COLLECTOR',
    );
    expect(phase2).not.toContain('USAGE_RECONCILIATION_TOKENS.CODEX_COLLECTOR');
    expect(phase2).not.toContain('USAGE_RECONCILIATION_TOKENS.CURSOR_STORE');
    expect(phase2).toContain('USAGE_RECONCILIATION_TOKENS.SOURCES');
  });

  it('starts the import from the heavy boot', () => {
    const boot = read(join(ACTIVATION, 'boot-heavy-services.ts'));
    // Prettier decides where the arguments wrap.
    expect(boot).toMatch(
      /startUsageImportAfterMigrations\(\s*container,\s*signal,?\s*\)/,
    );
  });

  it('disposes the import worker before SQLite close', () => {
    const shutdown = read(join(ACTIVATION, 'shutdown.ts'));
    const dispose = shutdown.indexOf('usageImportWorker?.dispose()');
    const close = shutdown.indexOf("nonFatal('SQLite close'");
    expect(dispose).toBeGreaterThan(-1);
    expect(close).toBeGreaterThan(dispose);
  });

  it('leaves the CLI benchmark on its in-process service, without a worker start', () => {
    const cli = read(CLI_CONTAINER);
    expect(cli).not.toContain('startUsageImportAfterMigrations');
    expect(cli).not.toContain('UsageImportWorkerClient');
  });
});
