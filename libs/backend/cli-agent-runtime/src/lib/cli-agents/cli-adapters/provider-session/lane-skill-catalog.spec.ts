import 'reflect-metadata';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LANE_SKILL_CATALOG_MAX_BYTES, renderLaneSkillCatalog } from './lane-skill-catalog';

describe('renderLaneSkillCatalog', () => {
  let main: string;
  let worktree: string;

  const addSkill = (parent: string, id: string, description: string): void => {
    mkdirSync(join(parent, 'skills', id), { recursive: true });
    writeFileSync(
      join(parent, 'skills', id, 'SKILL.md'),
      `---\nname: ${id}\ndescription: ${description}\n---\n\n# ${id}\n`,
    );
  };

  beforeEach(() => {
    main = realpathSync(mkdtempSync(join(tmpdir(), 'ptah-skill-catalog-')));
    worktree = join(main, '.claude-worktrees', 'wt');
    const gitDir = join(main, '.git', 'worktrees', 'wt');
    mkdirSync(gitDir, { recursive: true });
    mkdirSync(worktree, { recursive: true });
    writeFileSync(join(worktree, '.git'), `gitdir: ${gitDir}\n`);
    writeFileSync(join(gitDir, 'gitdir'), `${join(worktree, '.git')}\n`);
    writeFileSync(join(gitDir, 'commondir'), '../..\n');
  });

  afterEach(() => rmSync(main, { recursive: true, force: true }));

  it('gives a worktree lane its own skills first, then those only the main checkout has', () => {
    addSkill(join(worktree, '.claude'), 'shared', 'branch copy');
    addSkill(join(main, '.claude'), 'shared', 'main copy');
    addSkill(join(main, '.agents'), 'synced', 'from the sync');

    const catalog = renderLaneSkillCatalog(worktree);

    expect(catalog).toContain(`In ${join(worktree, '.claude', 'skills')}`);
    expect(catalog).toContain('- shared: branch copy');
    expect(catalog).not.toContain('main copy');
    expect(catalog).toContain(`In ${join(main, '.agents', 'skills')}`);
    expect(catalog).toContain('- synced: from the sync');
  });

  it('reads the worktree, not the main checkout, when only the main checkout has .ptah', () => {
    mkdirSync(join(main, '.ptah'));
    addSkill(join(worktree, '.claude'), 'shared', 'branch copy');
    addSkill(join(main, '.agents'), 'synced', 'from the sync');
    mkdirSync(join(worktree, 'libs', 'a'), { recursive: true });

    const catalog = renderLaneSkillCatalog(join(worktree, 'libs', 'a'));

    expect(catalog).toContain('- shared: branch copy');
    expect(catalog).toContain('- synced: from the sync');
  });

  it('leaves out the skills agy finds itself, and returns nothing when none remain', () => {
    addSkill(join(main, '.agents'), 'synced', 'native');
    addSkill(join(main, '.claude'), 'synced', 'native');
    expect(renderLaneSkillCatalog(main)).toBeUndefined();
  });

  it('keeps one short sentence per skill and drops a block-scalar marker', () => {
    addSkill(join(main, '.claude'), 'first', 'Reviews code. Use for pull requests.');
    addSkill(join(main, '.claude'), 'long', 'word '.repeat(80));
    addSkill(join(main, '.claude'), 'block', '>-');
    const catalog = renderLaneSkillCatalog(main) ?? '';
    expect(catalog).toMatch(/^- first: Reviews code\.$/m);
    const long = /^- long: (.*)$/m.exec(catalog)?.[1] ?? '';
    expect(long.length).toBeLessThanOrEqual(80);
    expect(long).toMatch(/word…$/);
    expect(catalog).toMatch(/^- block$/m);
  });

  it('stays within its byte budget and says how many skills it left out', () => {
    for (let i = 0; i < 80; i++) {
      addSkill(join(main, '.claude'), `skill-${i}`, 'y'.repeat(80));
    }
    const catalog = renderLaneSkillCatalog(main) ?? '';
    const rows = catalog.match(/^- skill-/gm)?.length ?? 0;
    expect(rows).toBeGreaterThan(20);
    expect(catalog).toContain(`${80 - rows} more skills are in these folders`);
    expect(Buffer.byteLength(catalog)).toBeLessThan(LANE_SKILL_CATALOG_MAX_BYTES + 100);
  });
});
