import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';

const Manifest = z.object({
  entries: z.record(z.string(), z.object({ source: z.string() })),
});

interface ProjectionHealth {
  readonly sources: string;
  readonly collisions: readonly { readonly shadowedPluginId?: string; readonly reason: string }[];
  readonly targets: readonly {
    readonly target: string;
    readonly detected: boolean;
    readonly facets: { readonly skills: string };
    readonly missing: readonly string[];
    readonly foreign: readonly string[];
    readonly writeFailed: readonly { readonly relPath: string }[];
  }[];
}

/** A completed reconcile is not proof that the newly authored source won its native path. */
export function assertCreatedSkillProjection(
  health: ProjectionHealth,
  workspaceRoot: string,
  skillId: string,
  sourceDir: string,
): void {
  if (health.sources === 'policy-unknown') {
    throw new Error('Skill projection is waiting for a readable capability policy');
  }
  const collision = health.collisions.find(
    (entry) => entry.shadowedPluginId === `ptah-harness-${skillId}`,
  );
  if (collision) {
    throw new Error(`Authored skill ${skillId} lost a ${collision.reason} collision to an existing skill`);
  }
  for (const target of health.targets) {
    if (!target.detected || target.facets.skills !== 'supported') continue;
    const skillsDir = target.target === 'claude'
      ? '.claude'
      : target.target === 'codex' || target.target === 'antigravity'
        ? '.agents'
        : null;
    if (skillsDir === null) continue;
    const relativePath = `${skillsDir}/skills/${skillId}`;
    if (
      target.missing.includes(relativePath) ||
      target.foreign.includes(relativePath) ||
      target.writeFailed.some((failure) =>
        failure.relPath === '(target)' || failure.relPath === relativePath
      ) ||
      !existsSync(join(workspaceRoot, relativePath, 'SKILL.md'))
    ) {
      throw new Error(`${target.target} did not receive ${relativePath}; check workspace skill selection and harness health`);
    }
    const manifestPath = join(workspaceRoot, '.ptah', 'harness', `${target.target}.manifest.json`);
    const manifest = Manifest.safeParse(JSON.parse(readFileSync(manifestPath, 'utf8')));
    if (
      !manifest.success ||
      resolve(manifest.data.entries[relativePath]?.source ?? '') !== resolve(sourceDir)
    ) {
      throw new Error(`${target.target} has a different skill at ${relativePath}`);
    }
  }
}
