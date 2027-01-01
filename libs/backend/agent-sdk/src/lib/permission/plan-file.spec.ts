import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { PostToolUseHookInput } from '../types/sdk-types/claude-sdk.types';
import {
  createPlanFileBook,
  type PlanFileBook,
  type PlanFileClaims,
} from './plan-file';

describe('createPlanFileBook', () => {
  let configDir: string;
  beforeEach(() => {
    configDir = realpathSync(mkdtempSync(join(tmpdir(), 'ptah-book-')));
    mkdirSync(join(configDir, 'plans'));
  });
  afterEach(() => rmSync(configDir, { recursive: true, force: true }));

  const call = (session_id: string, name: string) => ({
    session_id,
    transcript_path: join(configDir, 'projects', '-app', 's.jsonl'),
    tool_name: 'Write',
    tool_input: { file_path: join(configDir, 'plans', name) },
    tool_use_id: `${session_id}-${name}`,
  });
  const admit = (book: PlanFileBook, session: string, name: string) =>
    book.of(session).admit(
      {
        ...call(session, name),
        hook_event_name: 'PreToolUse',
      } as Parameters<PlanFileClaims['admit']>[0],
      { allowNew: true },
    );
  async function create(book: PlanFileBook, session: string, name: string) {
    expect(await admit(book, session, name)).toBe(true);
    writeFileSync(join(configDir, 'plans', name), 'plan');
    await book.settle({
      ...call(session, name),
      hook_event_name: 'PostToolUse',
      tool_response: { type: 'create' },
    } as PostToolUseHookInput);
  }

  it('keeps the own file of a session on every turn', async () => {
    const book = createPlanFileBook();
    await create(book, 's1', 'a.md');
    expect(await admit(book, 's1', 'a.md')).toBe(true);
    expect(await admit(book, 's2', 'a.md')).toBe(false);
  });

  it('keeps the newest sessions only', async () => {
    const book = createPlanFileBook(2);
    await create(book, 's1', 'a.md');
    await create(book, 's2', 'b.md');
    book.of('s1'); // s2 is now the oldest
    book.of('s3');
    expect(await admit(book, 's1', 'a.md')).toBe(true);
    expect(await admit(book, 's2', 'b.md')).toBe(false);
  });

  it('keeps the newest files of a session only', async () => {
    const book = createPlanFileBook();
    for (let i = 0; i <= 64; i++) await create(book, 's1', `${i}.md`);
    expect(await admit(book, 's1', '0.md')).toBe(false);
    expect(await admit(book, 's1', '1.md')).toBe(true);
    expect(await admit(book, 's1', '64.md')).toBe(true);
  });
});
