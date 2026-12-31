import 'reflect-metadata';

import { NextTurnReminderQueue } from './next-turn-reminder.queue';
import { PtahUiFeedbackReminder } from './ptah-ui-feedback-reminder';
import type { SdkAdapterTurnEndedEvent } from './sdk-adapter-events.service';

const SESSION = 'session-1';
const INVALID_TONE = '```ptah-ui\ntitle Checks\nnote caution Look here\n```';
const VALID = '```ptah-ui\ntitle Checks\nlist $tests\n```';
const TONE_LINE =
  'A ptah-ui block in your last reply was not shown: note needs a tone (info, ok, warn or error) and text (line 2). ptah-ui is a line format, not JSON. Fix it or use plain text.';

function setup() {
  const queue = new NextTurnReminderQueue({ register: () => () => undefined });
  const listeners = new Set<(event: SdkAdapterTurnEndedEvent) => void>();
  const events = {
    onTurnEnded(listener: (event: SdkAdapterTurnEndedEvent) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  const logger = { warn: jest.fn() };
  const endTurn = (lastAssistantMessage: string | null) => {
    for (const listener of listeners)
      listener({
        sessionId: SESSION,
        cwd: '/workspace',
        lastAssistantMessage,
        backgroundTasks: [],
        sessionCrons: [],
        terminalReason: null,
        timestamp: 1,
      });
  };
  return { queue, events, listeners, logger, endTurn };
}

function start() {
  const context = setup();
  const reminder = new PtahUiFeedbackReminder(
    context.logger,
    context.events,
    context.queue,
  );
  return { ...context, reminder };
}

describe('PtahUiFeedbackReminder', () => {
  it('queues one line with the reason and line of an invalid block, once', () => {
    const { queue, endTurn } = start();
    endTurn(`Done.\n\n${INVALID_TONE}\n`);
    expect(queue.take(SESSION)).toBe(TONE_LINE);
    expect(queue.take(SESSION)).toBeNull();
  });

  it('says "not JSON" once for JSON input', () => {
    const { queue, endTurn } = start();
    endTurn('```ptah-ui\n{"title": "Checks"}\n```');
    expect(queue.take(SESSION)).toBe(
      'A ptah-ui block in your last reply was not shown: ptah-ui is a line format, not JSON (line 1). Fix it or use plain text.',
    );
  });

  it.each([
    ['a valid block', VALID],
    ['no ptah-ui fence', 'note caution\n\n```json\n{}\n```'],
    [
      'a ptah-ui sample inside another fence',
      `\`\`\`\`md\n${INVALID_TONE}\n\`\`\`\``,
    ],
    ['an empty reply', ''],
    ['no reply', null],
  ])('queues nothing for %s', (_name, reply) => {
    const { queue, endTurn, logger } = start();
    endTurn(reply);
    expect(queue.take(SESSION)).toBeNull();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('reports only the first failure of a reply', () => {
    const { queue, endTurn } = start();
    endTurn(`${VALID}\n\n${INVALID_TONE}\n\n\`\`\`ptah-ui\n{"a": 1}\n\`\`\``);
    expect(queue.take(SESSION)).toBe(TONE_LINE);
    expect(queue.take(SESSION)).toBeNull();
  });

  it('names a reserved display id, which has no line', () => {
    const { queue, endTurn } = start();
    endTurn('```ptah-ui display ptah.host\ntitle Checks\nlist $tests\n```');
    expect(queue.take(SESSION)).toContain('not shown: reserved display id. ');
  });

  it.each([
    ['one long word', 'x'.repeat(300)],
    ['a word with a backtick', `a\`${'x'.repeat(300)}`],
  ])('never quotes the source: %s', (_name, word) => {
    const { queue, endTurn } = start();
    endTurn(`\`\`\`ptah-ui\ntitle Checks\n${word}\n\`\`\``);
    const text = queue.take(SESSION);
    expect(text).toContain('not shown: unknown element (line 2). ');
    expect(text).not.toContain('xx');
  });

  it('drops an undrained line when the next reply is valid', () => {
    const { queue, endTurn } = start();
    endTurn(INVALID_TONE);
    endTurn(VALID);
    expect(queue.take(SESSION)).toBeNull();
  });

  it('keeps the entry of another producer', () => {
    const { queue, endTurn } = start();
    queue.put(SESSION, 'Routing: other', 'host-routing');
    endTurn(INVALID_TONE);
    expect(queue.takeEntry(SESSION)).toMatchObject({
      text: 'Routing: other',
      owner: 'host-routing',
    });
  });

  it('logs a queue failure without the reply text and does not throw', () => {
    const { events, logger, endTurn } = setup();
    new PtahUiFeedbackReminder(logger, events, {
      discard: jest.fn(),
      has: () => false,
      put: () => {
        throw new Error('note caution Look here');
      },
    });
    expect(() => endTurn(INVALID_TONE)).not.toThrow();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('Look here');
  });

  it('does nothing without the event bus or the queue', () => {
    const { events, logger, endTurn } = setup();
    expect(() => new PtahUiFeedbackReminder(logger)).not.toThrow();
    new PtahUiFeedbackReminder(logger, events);
    expect(() => endTurn(INVALID_TONE)).not.toThrow();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('unsubscribes on dispose', () => {
    const { reminder, listeners } = start();
    reminder.dispose();
    expect(listeners.size).toBe(0);
  });
});
