import { ComponentFixture, TestBed } from '@angular/core/testing';
import { RpcResult } from '@ptah-extension/core';
import type {
  BotRun,
  BotsRunsResult,
  BotsTranscriptResult,
} from '@ptah-extension/shared';
import { BotRunHistoryComponent } from './bot-run-history.component';
import { BotsClient } from './bots-client';

const BOT_ID = '00000000-0000-4000-8000-000000000001';
const OTHER_ID = '00000000-0000-4000-8000-000000000002';
const run = (sequence: number, changes: Partial<BotRun> = {}): BotRun => ({
  id: `00000000-0000-4000-8000-0000000001${String(sequence).padStart(2, '0')}`,
  sequence,
  kind: 'message',
  source: 'ui',
  state: 'completed',
  prompt: `Prompt ${sequence}`,
  botName: 'Helper',
  revision: 3,
  config: null,
  steersRunId: null,
  sessionId: 'sdk-1',
  error: null,
  queuedAt: 1,
  startedAt: 2,
  endedAt: 3,
  ...changes,
});
const page = (runs: BotRun[], nextCursor: string | null = null) =>
  new RpcResult<BotsRunsResult>(true, { runs, links: [], nextCursor });
const replies = (
  entries: BotsTranscriptResult['entries'],
  incomplete = false,
) =>
  new RpcResult<BotsTranscriptResult>(true, {
    entries,
    nextCursor: null,
    incomplete,
  });

describe('Bot run history', () => {
  let fixture: ComponentFixture<BotRunHistoryComponent>;
  let root: HTMLElement;
  const runs = jest.fn();
  const transcript = jest.fn();

  beforeEach(() => {
    jest.resetAllMocks();
    runs.mockResolvedValue(page([]));
    transcript.mockResolvedValue(replies([]));
    TestBed.configureTestingModule({
      providers: [{ provide: BotsClient, useValue: { runs, transcript } }],
    });
    fixture = TestBed.createComponent(BotRunHistoryComponent);
    fixture.componentRef.setInput('botId', BOT_ID);
    fixture.componentRef.setInput('workspaceRoot', '/work');
    root = fixture.nativeElement;
    fixture.detectChanges();
  });

  async function settle() {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }
  async function click(label: string) {
    const button = Array.from(root.querySelectorAll('button')).find(
      (item) => item.textContent?.trim() === label,
    );
    if (!button) throw new Error('Missing button: ' + label);
    button.click();
    await settle();
  }

  it('reads nothing until it is opened, then shows the empty state', async () => {
    expect(runs).not.toHaveBeenCalled();
    await click('Past runs');
    expect(runs).toHaveBeenCalledWith({
      botId: BOT_ID,
      workspaceRoot: '/work',
      limit: 25,
    });
    expect(root.textContent).toContain('No runs yet.');
  });

  it('shows runs with their replies and a safe error text', async () => {
    runs.mockResolvedValue(
      page([
        run(2, { state: 'failed', error: 'SEND_TIMEOUT: raw detail' }),
        run(1),
      ]),
    );
    transcript.mockResolvedValue(
      replies([
        { runId: run(1).id, role: 'user', text: 'Prompt 1', timestamp: 1 },
        { runId: run(1).id, role: 'assistant', text: 'Part A', timestamp: 2 },
        { runId: run(1).id, role: 'assistant', text: 'Part B', timestamp: 3 },
      ]),
    );
    await click('Past runs');

    const items = root.querySelectorAll('[data-testid="bot-history-run"]');
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain('The request timed out.');
    expect(items[0].textContent).not.toContain('raw detail');
    expect(items[1].textContent).toContain('Part A\n\nPart B');
  });

  it('adds older runs with the same cursor for both reads', async () => {
    runs.mockResolvedValueOnce(page([run(9)], '9'));
    await click('Past runs');
    runs.mockResolvedValueOnce(page([run(8)]));
    await click('Load older runs');

    expect(runs).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: '9' }),
    );
    expect(transcript).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: '9' }),
    );
    expect(root.textContent).toContain('Prompt 9');
    expect(root.textContent).toContain('Prompt 8');
    expect(root.textContent).not.toContain('Load older runs');
  });

  it('shows a failed read and repeats that page on Retry', async () => {
    runs.mockResolvedValueOnce(page([run(9)], '9'));
    await click('Past runs');
    runs.mockResolvedValueOnce(
      new RpcResult(false, undefined, 'raw', 'PERSISTENCE_UNAVAILABLE'),
    );
    await click('Load older runs');
    expect(root.textContent).toContain('Bot storage is unavailable.');
    expect(root.textContent).toContain('Prompt 9');

    runs.mockResolvedValueOnce(page([run(8)]));
    await click('Retry');
    expect(runs).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: '9' }),
    );
    expect(root.textContent).toContain('Prompt 8');
    expect(root.textContent).not.toContain('Bot storage is unavailable.');
  });

  it.each([
    ['failed', () => new RpcResult(false, undefined, 'raw')],
    ['incomplete', () => replies([], true)],
  ])('keeps the runs when the read of the replies is %s', async (_, answer) => {
    runs.mockResolvedValue(page([run(1)]));
    transcript.mockResolvedValue(answer());
    await click('Past runs');
    expect(root.textContent).toContain('Prompt 1');
    expect(root.textContent).toContain('Some replies could not be loaded.');
  });

  it('ignores a late answer for the previous bot', async () => {
    let finish!: () => void;
    runs.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve(page([run(1, { prompt: 'Old bot' })]));
      }),
    );
    await click('Past runs');
    runs.mockResolvedValueOnce(page([run(1, { prompt: 'New bot' })]));
    fixture.componentRef.setInput('botId', OTHER_ID);
    await settle();
    finish();
    await settle();
    expect(root.textContent).toContain('New bot');
    expect(root.textContent).not.toContain('Old bot');
  });
});
