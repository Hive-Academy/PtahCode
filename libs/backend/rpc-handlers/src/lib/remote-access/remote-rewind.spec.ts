import 'reflect-metadata';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import {
  REMOTE_REWIND_REFUSAL_MESSAGE,
  remoteRewindRefusal,
} from './remote-rewind';

describe('remoteRewindRefusal in a folder that is open through a link', () => {
  let base: string;
  let project: string;
  let link: string;

  beforeEach(async () => {
    base = await fs.realpath(
      await fs.mkdtemp(path.join(tmpdir(), 'remote-rewind-')),
    );
    project = path.join(base, 'project');
    link = path.join(base, 'link');
    await fs.mkdir(project);
    await fs.writeFile(path.join(project, 'a.ts'), 'example');
    await fs.writeFile(path.join(project, '.env'), 'EXAMPLE=1');
    await fs.writeFile(path.join(base, 'outside.ts'), 'example');
    await fs.symlink(project, link, 'junction');
  });
  afterEach(() => fs.rm(base, { recursive: true, force: true }));

  const refusal = (file: string) =>
    remoteRewindRefusal({ canRewind: true, filesChanged: [file] }, [link]);
  const refused = { canRewind: false, error: REMOTE_REWIND_REFUSAL_MESSAGE };

  it('accepts an ordinary file under both names of the folder', async () => {
    expect(await refusal(path.join(link, 'a.ts'))).toBeUndefined();
    expect(await refusal(path.join(project, 'a.ts'))).toBeUndefined();
    expect(await refusal(path.join(project, 'deleted.ts'))).toBeUndefined();
  });

  it('refuses a restricted file and a file outside the folder', async () => {
    expect(await refusal(path.join(link, '.env'))).toEqual(refused);
    expect(await refusal(path.join(project, '.env'))).toEqual(refused);
    expect(await refusal(path.join(base, 'outside.ts'))).toEqual(refused);
  });
});
