import 'reflect-metadata';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ORIGIN_SIDECAR_FILENAME } from '@ptah-extension/shared';
import { assertCreatedSkillProjection } from './created-skill-projection';

jest.mock('@ptah-extension/platform-core', () => ({
  ...jest.requireActual('@ptah-extension/platform-core'),
  resolvePtahHomeDir: jest.fn(),
}));
const { resolvePtahHomeDir } = require('@ptah-extension/platform-core') as {
  resolvePtahHomeDir: jest.Mock;
};

describe('assertCreatedSkillProjection', () => {
  let root: string;
  const skillId = 'authored-proof';
  const relPath = `.claude/skills/${skillId}`;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ptah-authored-projection-'));
    mkdirSync(join(root, relPath), { recursive: true });
    mkdirSync(join(root, '.ptah', 'harness'), { recursive: true });
    writeFileSync(join(root, relPath, 'SKILL.md'), '# Proof');
    resolvePtahHomeDir.mockReturnValue(join(root, 'home', '.ptah'));
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function health() {
    return {
      workspaceRoot: root,
      sources: 'ok',
      collisions: [] as { shadowedPluginId?: string; reason: string }[],
      targets: [{
        target: 'claude', detected: true, facets: { skills: 'supported' },
        missing: [] as string[], foreign: [] as string[], keptLocalEdit: [] as string[],
        writeFailed: [] as { relPath: string }[],
      }],
    };
  }

  function manifest(source: string) {
    writeFileSync(join(root, '.ptah', 'harness', 'claude.manifest.json'),
      JSON.stringify({ entries: { [relPath]: { source } } }));
  }

  function userClone(pluginId = `ptah-harness-${skillId}`, cloneBody = '# Proof') {
    const home = join(root, 'home', '.ptah');
    const source = join(home, 'plugins', `ptah-harness-${skillId}`, 'skills', skillId);
    const clone = join(home, 'user', 'skills', skillId);
    mkdirSync(source, { recursive: true });
    mkdirSync(clone, { recursive: true });
    writeFileSync(join(source, 'SKILL.md'), '# Proof');
    writeFileSync(join(clone, 'SKILL.md'), cloneBody);
    writeFileSync(join(clone, ORIGIN_SIDECAR_FILENAME), JSON.stringify({
      kind: 'skill', slug: skillId, pluginId, version: null, sourceHash: 'sha256:proof',
      clonedAt: 0, diverged: false, lastEnhancedAt: null, historyDir: '',
    }));
    manifest(clone);
    return source;
  }

  it('accepts the native copy owned by the new source', () => {
    const source = join(root, '.ptah', 'plugins', 'ptah-harness-authored-proof', 'skills', skillId);
    mkdirSync(source, { recursive: true });
    writeFileSync(join(source, 'SKILL.md'), '# Proof');
    manifest(source);
    expect(() => assertCreatedSkillProjection(health(), skillId, source)).not.toThrow();
  });

  it('rejects a stale native body despite a valid ownership manifest', () => {
    const source = join(root, 'source');
    mkdirSync(source, { recursive: true });
    writeFileSync(join(source, 'SKILL.md'), '# Updated proof');
    manifest(source);
    expect(() => assertCreatedSkillProjection(health(), skillId, source))
      .toThrow(/did not receive the authored skill/);
  });

  it('accepts the canonical Codex copy of a quoted authored skill name', () => {
    const source = join(root, 'source');
    const codexRelPath = `.agents/skills/${skillId}`;
    const sourceContent = '---\nname: "authored-proof"\ndescription: "Proof"\n---\n\n# Body\n';
    const codexContent = '---\nname: authored-proof\ndescription: "Proof"\n---\n\n# Body\n';
    mkdirSync(source, { recursive: true });
    mkdirSync(join(root, codexRelPath), { recursive: true });
    writeFileSync(join(source, 'SKILL.md'), sourceContent);
    writeFileSync(join(root, codexRelPath, 'SKILL.md'), codexContent);
    writeFileSync(join(root, '.ptah', 'harness', 'codex.manifest.json'),
      JSON.stringify({ entries: { [codexRelPath]: { source } } }));
    const result = health();
    result.targets[0].target = 'codex';
    expect(() => assertCreatedSkillProjection(result, skillId, source)).not.toThrow();
  });

  it('rejects pending sources even when an old native copy and manifest remain', () => {
    const source = join(root, '.ptah', 'plugins', 'ptah-harness-authored-proof', 'skills', skillId);
    manifest(source);
    const result = health();
    result.sources = 'pending-download';
    expect(() => assertCreatedSkillProjection(result, skillId, source))
      .toThrow(/sources are not ready/);
  });

  it.each(['none', 'undetected', 'unsupported'])(
    'rejects %s supported native targets instead of reporting source-only success',
    (caseName) => {
      const source = join(root, 'source');
      manifest(source);
      const result = health();
      if (caseName === 'none') result.targets.splice(0);
      if (caseName === 'undetected') result.targets[0].detected = false;
      if (caseName === 'unsupported') result.targets[0].facets.skills = 'unsupported';
      expect(() => assertCreatedSkillProjection(result, skillId, source))
        .toThrow(/No detected native skill target/);
    },
  );

  it('rejects a target-wide failure that reconcile reported as health', () => {
    const source = join(root, 'source');
    manifest(source);
    const result = health();
    result.targets[0].writeFailed.push({ relPath: '(target)' });
    expect(() => assertCreatedSkillProjection(result, skillId, source))
      .toThrow(/did not receive/);
  });

  it('rejects a retained local edit instead of reporting a fresh projection', () => {
    const source = join(root, 'source');
    manifest(source);
    const result = health();
    result.targets[0].keptLocalEdit.push(relPath);
    expect(() => assertCreatedSkillProjection(result, skillId, source))
      .toThrow(/did not receive/);
  });

  it('ignores a write failure on an unrelated path of the same target', () => {
    const source = join(root, 'source');
    mkdirSync(source, { recursive: true });
    writeFileSync(join(source, 'SKILL.md'), '# Proof');
    manifest(source);
    const result = health();
    result.targets[0].writeFailed.push({ relPath: '.claude/skills/retired-other' });
    expect(() => assertCreatedSkillProjection(result, skillId, source)).not.toThrow();
  });

  it('rejects a failed ownership manifest write for the target', () => {
    const source = join(root, 'source');
    mkdirSync(source, { recursive: true });
    writeFileSync(join(source, 'SKILL.md'), '# Proof');
    manifest(source);
    const result = health();
    result.targets[0].writeFailed.push({ relPath: '.ptah/harness/claude.manifest.json' });
    expect(() => assertCreatedSkillProjection(result, skillId, source))
      .toThrow(/did not receive/);
  });

  it('verifies the normalized root that reconcile reported, not a nested cwd', () => {
    const source = join(root, 'source');
    mkdirSync(source, { recursive: true });
    writeFileSync(join(source, 'SKILL.md'), '# Proof');
    manifest(source);
    // A nested package dir holds no native copy; the reported root does.
    mkdirSync(join(root, 'packages', 'app'), { recursive: true });
    expect(() => assertCreatedSkillProjection(health(), skillId, source)).not.toThrow();
    const nested = { ...health(), workspaceRoot: join(root, 'packages', 'app') };
    expect(() => assertCreatedSkillProjection(nested, skillId, source))
      .toThrow(/did not receive/);
  });

  it('accepts the matching user-layer clone of an authored user skill', () => {
    const source = userClone();
    expect(() => assertCreatedSkillProjection(health(), skillId, source)).not.toThrow();
  });

  it('rejects a user-layer clone owned by another plugin', () => {
    const source = userClone('ptah-harness-other-skill');
    expect(() => assertCreatedSkillProjection(health(), skillId, source))
      .toThrow(/different skill/);
  });

  it('reports an unreadable clone ownership record as a projection failure', () => {
    const source = userClone();
    writeFileSync(join(root, 'home', '.ptah', 'user', 'skills', skillId, ORIGIN_SIDECAR_FILENAME), '{');
    expect(() => assertCreatedSkillProjection(health(), skillId, source))
      .toThrow(/Cannot verify authored skill clone ownership/);
  });

  it('rejects a stale user-layer clone with different instructions', () => {
    const source = userClone(`ptah-harness-${skillId}`, '# Older proof');
    expect(() => assertCreatedSkillProjection(health(), skillId, source))
      .toThrow(/different skill/);
  });

  it('rejects a same-slug native copy owned by another source', () => {
    const source = join(root, 'new-source');
    manifest(join(root, 'old-source'));
    expect(() => assertCreatedSkillProjection(health(), skillId, source))
      .toThrow(/different skill/);
  });

  it('reports a selected-out skill as not projected', () => {
    const source = join(root, 'source');
    manifest(source);
    rmSync(join(root, relPath), { recursive: true });
    expect(() => assertCreatedSkillProjection(health(), skillId, source))
      .toThrow(/did not receive/);
  });
});
