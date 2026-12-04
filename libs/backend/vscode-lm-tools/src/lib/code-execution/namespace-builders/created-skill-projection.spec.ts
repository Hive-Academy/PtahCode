import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertCreatedSkillProjection } from './created-skill-projection';

describe('assertCreatedSkillProjection', () => {
  let root: string;
  const skillId = 'authored-proof';
  const relPath = `.claude/skills/${skillId}`;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ptah-authored-projection-'));
    mkdirSync(join(root, relPath), { recursive: true });
    mkdirSync(join(root, '.ptah', 'harness'), { recursive: true });
    writeFileSync(join(root, relPath, 'SKILL.md'), '# Proof');
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function health() {
    return {
      sources: 'ok',
      collisions: [] as { shadowedPluginId?: string; reason: string }[],
      targets: [{
        target: 'claude', detected: true, facets: { skills: 'supported' },
        missing: [] as string[], foreign: [] as string[],
        writeFailed: [] as { relPath: string }[],
      }],
    };
  }

  function manifest(source: string) {
    writeFileSync(join(root, '.ptah', 'harness', 'claude.manifest.json'),
      JSON.stringify({ entries: { [relPath]: { source } } }));
  }

  it('accepts the native copy owned by the new source', () => {
    const source = join(root, '.ptah', 'plugins', 'ptah-harness-authored-proof', 'skills', skillId);
    manifest(source);
    expect(() => assertCreatedSkillProjection(health(), root, skillId, source)).not.toThrow();
  });

  it('rejects a target-wide failure that reconcile reported as health', () => {
    const source = join(root, 'source');
    manifest(source);
    const result = health();
    result.targets[0].writeFailed.push({ relPath: '(target)' });
    expect(() => assertCreatedSkillProjection(result, root, skillId, source))
      .toThrow(/did not receive/);
  });

  it('rejects a same-slug native copy owned by another source', () => {
    const source = join(root, 'new-source');
    manifest(join(root, 'old-source'));
    expect(() => assertCreatedSkillProjection(health(), root, skillId, source))
      .toThrow(/different skill/);
  });

  it('reports a selected-out skill as not projected', () => {
    const source = join(root, 'source');
    manifest(source);
    rmSync(join(root, relPath), { recursive: true });
    expect(() => assertCreatedSkillProjection(health(), root, skillId, source))
      .toThrow(/did not receive/);
  });
});
