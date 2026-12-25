/**
 * The skill list an Antigravity lane carries in its first prompt.
 *
 * agy discovers skills only in `.agents/skills` between its working directory
 * and the repository root. Ptah syncs that directory in the main checkout and
 * git ignores it, so a lane in a linked worktree finds none, and no lane finds
 * the project's own `.claude/skills`. The list names those skills and where to
 * read them. It writes no file: neither the worktree nor `~/.gemini` changes.
 */
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { discoverPluginSkills } from '@ptah-extension/agent-sdk';
import { resolveHarnessWorkspaceRoot } from '@ptah-extension/harness-sync';
import { worktreeMainRoot } from '../../git-main-checkout-root';

/** Longest description a list row keeps; the skill file has the full text. */
const DESCRIPTION_MAX_CHARS = 80;

/**
 * Upper bound of the whole list, in bytes. Every request of the lane resends
 * its first prompt, so a row only has to say when to open the skill.
 */
export const LANE_SKILL_CATALOG_MAX_BYTES = 4_096;

const HEADER = `## Skills

When a skill below matches your task, read its SKILL.md first and resolve its paths from its folder. Load skills that coordinate agents, lanes or sessions only if your task asks for that.`;

/**
 * A folder name the list may print. The name is repository content and goes
 * into the prompt as is, so one with a line break or prose is left out.
 */
const SKILL_FOLDER_NAME = /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,63}$/u;

/** The first sentence of a description, cut at a word when it is still long. */
function shortDescription(description: string): string {
  const sentence = /^.*?[.!?](?=\s|$)/.exec(description)?.[0] ?? description;
  if (sentence.length <= DESCRIPTION_MAX_CHARS) return sentence;
  const cut = sentence.slice(0, DESCRIPTION_MAX_CHARS - 1);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > 0 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

/**
 * The checkout that holds `workingDirectory`, which is also where agy stops its
 * search. The harness resolver alone is wrong here: it prefers any ancestor's
 * `.ptah`, so a worktree without one resolves to the main checkout around it.
 */
function laneCheckoutRoot(workingDirectory: string): string {
  for (let dir = resolve(workingDirectory); ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return dir;
    if (dirname(dir) === dir) return resolveHarnessWorkspaceRoot(workingDirectory);
  }
}

/** The list for a lane in `workingDirectory`, or undefined when it has no skill to add. */
export function renderLaneSkillCatalog(workingDirectory: string): string | undefined {
  const root = laneCheckoutRoot(workingDirectory);
  const main = worktreeMainRoot(root);
  // agy lists the skills of the lane's own `.agents/skills` itself.
  const listed = new Set(
    discoverPluginSkills([join(root, '.agents')]).map((skill) => skill.skillId),
  );
  // Nearest first: the branch's copy of a skill wins over the main checkout's.
  const parents = [
    join(root, '.claude'),
    ...(main && main !== root ? [join(main, '.agents'), join(main, '.claude')] : []),
  ];

  let text = HEADER;
  let omitted = 0;
  const omittedFrom = new Set<string>();
  for (const parent of parents) {
    const folder = join(parent, 'skills');
    let heading = `\n\nIn ${folder} (read <name>/SKILL.md):`;
    for (const skill of discoverPluginSkills([parent])) {
      if (listed.has(skill.skillId) || !SKILL_FOLDER_NAME.test(skill.skillId)) continue;
      listed.add(skill.skillId);
      const description = shortDescription(skill.description);
      const row = `${heading}\n- ${skill.skillId}${description ? `: ${description}` : ''}`;
      if (Buffer.byteLength(text + row) > LANE_SKILL_CATALOG_MAX_BYTES) {
        omitted++;
        omittedFrom.add(folder);
        continue;
      }
      text += row;
      heading = '';
    }
  }
  if (text === HEADER) return undefined;
  return omitted > 0
    ? `${text}\n\n${omitted} more skills are not listed here. Also list the folder names in ${[...omittedFrom].join(' and ')} once and load those that match your task.`
    : text;
}
