import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { resolvePtahHomeDir } from '@ptah-extension/platform-core';
import { ORIGIN_SIDECAR_FILENAME, parseOriginSidecar } from '@ptah-extension/shared';
import { transformSkillMarkdown } from '@ptah-extension/harness-sync';

const Manifest = z.object({
  entries: z.record(z.string(), z.object({ source: z.string() })),
});

interface ProjectionHealth {
  /** Root reconcile actually wrote to (normalized from the caller's cwd). */
  readonly workspaceRoot: string;
  readonly sources: string;
  readonly collisions: readonly { readonly shadowedPluginId?: string; readonly reason: string }[];
  readonly targets: readonly {
    readonly target: string;
    readonly detected: boolean;
    readonly facets: { readonly skills: string };
    readonly missing: readonly string[];
    readonly foreign: readonly string[];
    readonly keptLocalEdit: readonly string[];
    readonly writeFailed: readonly { readonly relPath: string }[];
  }[];
}

function isAuthoredUserClone(source: string, sourceDir: string, skillId: string): boolean {
  const home = resolvePtahHomeDir();
  const pluginId = `ptah-harness-${skillId}`;
  const authoredDir = join(home, 'plugins', pluginId, 'skills', skillId);
  const cloneDir = join(home, 'user', 'skills', skillId);
  if (resolve(sourceDir) !== resolve(authoredDir) || resolve(source) !== resolve(cloneDir)) {
    return false;
  }
  try {
    const sidecar = parseOriginSidecar(JSON.parse(
      readFileSync(join(cloneDir, ORIGIN_SIDECAR_FILENAME), 'utf8'),
    ));
    return sidecar?.kind === 'skill' && sidecar.slug === skillId &&
      sidecar.pluginId === pluginId && !sidecar.diverged &&
      readFileSync(join(sourceDir, 'SKILL.md')).equals(readFileSync(join(cloneDir, 'SKILL.md')));
  } catch (error) {
    throw new Error('Cannot verify authored skill clone ownership', { cause: error });
  }
}

/** A completed reconcile is not proof that the newly authored source won its native path. */
export function assertCreatedSkillProjection(
  health: ProjectionHealth,
  skillId: string,
  sourceDir: string,
): void {
  // Verify where reconcile wrote, not the caller's (possibly nested) cwd.
  const workspaceRoot = health.workspaceRoot;
  if (health.sources === 'policy-unknown') {
    throw new Error('Skill projection is waiting for a readable capability policy');
  }
  if (health.sources !== 'ok') {
    throw new Error(`Skill projection sources are not ready: ${health.sources}`);
  }
  const collision = health.collisions.find(
    (entry) => entry.shadowedPluginId === `ptah-harness-${skillId}`,
  );
  if (collision) {
    throw new Error(`Authored skill ${skillId} lost a ${collision.reason} collision to an existing skill`);
  }
  let supportedTargets = 0;
  for (const target of health.targets) {
    if (!target.detected || target.facets.skills !== 'supported') continue;
    const skillsDir = target.target === 'claude'
      ? '.claude'
      : target.target === 'codex' || target.target === 'antigravity'
        ? '.agents'
        : null;
    if (skillsDir === null) continue;
    supportedTargets += 1;
    const relativePath = `${skillsDir}/skills/${skillId}`;
    const nativeSkillPath = join(workspaceRoot, relativePath, 'SKILL.md');
    if (
      target.missing.includes(relativePath) ||
      target.foreign.includes(relativePath) ||
      target.keptLocalEdit.includes(relativePath) ||
      target.writeFailed.some((failure) =>
        failure.relPath === '(target)' || failure.relPath === relativePath ||
        failure.relPath === `.ptah/harness/${target.target}.manifest.json`
      ) ||
      !existsSync(nativeSkillPath)
    ) {
      throw new Error(`${target.target} did not receive ${relativePath}; check workspace skill selection and harness health`);
    }
    const manifestPath = join(workspaceRoot, '.ptah', 'harness', `${target.target}.manifest.json`);
    const manifest = Manifest.safeParse(JSON.parse(readFileSync(manifestPath, 'utf8')));
    const managedSource = manifest.success ? manifest.data.entries[relativePath]?.source : undefined;
    if (
      !managedSource ||
      (resolve(managedSource) !== resolve(sourceDir) &&
        !isAuthoredUserClone(managedSource, sourceDir, skillId))
    ) {
      throw new Error(`${target.target} has a different skill at ${relativePath}`);
    }
    const sourceContent = readFileSync(join(sourceDir, 'SKILL.md'), 'utf8');
    const expectedContent = target.target === 'claude'
      ? sourceContent
      : transformSkillMarkdown(sourceContent, {
          isSkillManifest: true,
          folderName: skillId,
        });
    if (readFileSync(nativeSkillPath, 'utf8') !== expectedContent) {
      throw new Error(`${target.target} did not receive the authored skill at ${relativePath}`);
    }
  }
  if (supportedTargets === 0) {
    throw new Error('No detected native skill target supports authored skill projection');
  }
}
