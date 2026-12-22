import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * The release job of `publish-electron.yml` must be safe to run again.
 *
 * Two rules protect a published release (release 2.1.5 readiness audit):
 *  - A re-run of a release that is already public must not upload with
 *    `--clobber`. That replaces live assets, including the `latest*.yml`
 *    update feed, and a failed upload would leave the public release broken.
 *  - A version-bump pull request that was closed without a merge is not a
 *    finished bump. Only an open or a merged pull request skips creation.
 */
const WORKFLOW = readFileSync(
  resolve(
    __dirname,
    '..',
    '..',
    '..',
    '..',
    '.github',
    'workflows',
    'publish-electron.yml',
  ),
  'utf8',
);

function stepBody(name: string): string {
  const start = WORKFLOW.indexOf(`- name: ${name}`);
  if (start < 0) throw new Error(`Step not found: ${name}`);
  const next = WORKFLOW.indexOf('\n      - name:', start + 1);
  return WORKFLOW.slice(start, next < 0 ? undefined : next);
}

describe('publish-electron release job re-run safety', () => {
  const release = stepBody('Create GitHub Release');

  it('reads the draft flag of the release for the tag', () => {
    expect(release).toContain('--json tagName,isDraft');
    expect(release).toContain('"published"');
    expect(release).toContain('"draft"');
  });

  it('treats a public release as published even when a draft shares its tag', () => {
    expect(release).toContain('any(.[]; .isDraft | not)');
  });

  it('leaves a public release unchanged before any upload', () => {
    // The guard must be a live statement (not a comment) whose branch exits.
    const guardMatch =
      /^\s*if \[ "\$STATE" = "published" \]; then\n([\s\S]*?)\n\s*fi$/m.exec(
        release,
      );
    expect(guardMatch).not.toBeNull();
    expect(guardMatch?.[1]).toContain('exit 0');
    const guardEnd = (guardMatch?.index ?? 0) + (guardMatch?.[0].length ?? 0);
    expect(release.indexOf('gh release upload')).toBeGreaterThan(guardEnd);
    expect(release.indexOf('gh release create')).toBeGreaterThan(guardEnd);
  });

  it('replaces assets with --clobber only after the public-release guard', () => {
    const guard = release.indexOf('if [ "$STATE" = "published" ]');
    const clobberUpload = release.indexOf(
      'gh release upload "$TAG" "$f" --clobber',
    );
    expect(clobberUpload).toBeGreaterThan(guard);
  });

  it('ends by publishing the draft', () => {
    expect(release).toContain('gh release edit "$TAG" --draft=false');
  });
});

describe('publish-electron version-bump pull request detection', () => {
  const tagStep = stepBody('Create git tag and version bump PR to main');

  it('does not count a closed pull request as a finished bump', () => {
    expect(tagStep).toContain('select(.state != "CLOSED")');
  });

  it('counts only pull requests from this repository', () => {
    expect(tagStep).toMatch(/--json state,isCrossRepository/);
    expect(tagStep).toContain('select(.isCrossRepository | not)');
    expect(tagStep).toMatch(/--state all --limit \d{3,}/);
  });

  it('still looks at every state so a merged bump is found', () => {
    expect(tagStep).toMatch(
      /gh pr list --head "\$BRANCH" --base main --state all/,
    );
  });
});
