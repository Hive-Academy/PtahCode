import { TestBed } from '@angular/core/testing';
import {
  TabManagerService,
  VoiceOwnerService,
} from '@ptah-extension/chat-state';
import {
  CHAT_SPOKEN_FORMAT,
  VoiceNarrationService,
  withoutNarration,
} from './voice-narration.service';

/** Instruction lines that earlier versions of the app appended to a prompt. */
const OLD_FULL = `Start this reply with exactly one invisible spoken block, in the first text segment only, in this format: <!-- spoken: ... -->. Write 1-4 short, natural sentences a person can listen to. Match the language of the user's last message. Give the answer or outcome first, then say what is running, done or failed. Inside the block use no URLs, file paths, commit hashes, IDs, code, inline code, tables or Markdown, and never "--" or "-->". Put the full written reply after the block.`;
const OLD_REMINDER =
  'Keep starting each reply with the one invisible spoken block, in the first text segment only.';
const block = (line: string) =>
  `\n\n<system-reminder>\n${line}\n</system-reminder>`;

describe('CHAT_SPOKEN_FORMAT', () => {
  it('asks for an opening block before the first tool call and a closing block with the result', () => {
    expect(CHAT_SPOKEN_FORMAT.full).toContain('<!-- spoken: ... -->');
    expect(CHAT_SPOKEN_FORMAT.full).toContain('before your first tool call');
    expect(CHAT_SPOKEN_FORMAT.full).toContain('one closing block');
    expect(CHAT_SPOKEN_FORMAT.full).toContain(
      'must not copy a block word for word',
    );
    expect(CHAT_SPOKEN_FORMAT.full).toContain(
      'If no tools are needed, write one block only',
    );
    expect(CHAT_SPOKEN_FORMAT.full).not.toContain('first text segment only');
  });

  it('keeps the safety rules for what a block may hold', () => {
    expect(CHAT_SPOKEN_FORMAT.full).toContain(
      'no URLs, file paths, commit hashes',
    );
    expect(CHAT_SPOKEN_FORMAT.full).toContain('never "--" or "-->"');
  });
});

describe('VoiceNarrationService', () => {
  it.each([true, false])(
    'sends the full format then a reminder for live Command Center voice (Hands-on %s)',
    async (commandCenterHandsOn) => {
      const tab = {
        id: 'center',
        commandCenterOrigin: { workspaceId: '/ws', createdAt: 1, version: 1 },
        commandCenterHandsOn,
        messages: [] as { id: string }[],
      };
      TestBed.configureTestingModule({
        providers: [
          {
            provide: TabManagerService,
            useValue: { findTabByIdAcrossWorkspaces: () => ({ tab }) },
          },
        ],
      });
      const voice = TestBed.inject(VoiceOwnerService);
      const narration = TestBed.inject(VoiceNarrationService);
      const claim = await voice.claim('command-center', tab.id, {
        toggleMute: jest.fn(),
        release: jest.fn(),
      });
      if (!claim.ok) throw new Error('Voice claim failed');
      voice.publishPresence(claim.token, {
        state: 'listening',
        micOpen: true,
        muted: false,
      });

      const first = narration.stamp(tab.id, 'Check the tests', undefined);
      expect(first.apply('Check the tests')).toBe(
        'Check the tests' + block(CHAT_SPOKEN_FORMAT.full),
      );
      first.accepted('first');
      tab.messages.push({ id: 'first' });
      const next = narration.stamp(tab.id, 'What failed?', undefined);
      expect(next.apply('What failed?')).toBe(
        'What failed?' + block(CHAT_SPOKEN_FORMAT.reminder),
      );
    },
  );
});

describe('withoutNarration', () => {
  it.each([
    ['current full', CHAT_SPOKEN_FORMAT.full],
    ['current reminder', CHAT_SPOKEN_FORMAT.reminder],
    ['current stop', CHAT_SPOKEN_FORMAT.stop],
    ['older full', OLD_FULL],
    ['older reminder', OLD_REMINDER],
  ])('removes the %s instruction from a stored prompt', (_name, line) => {
    expect(withoutNarration(`Fix the parser${block(line)}`)).toBe(
      'Fix the parser',
    );
  });

  it('leaves text that does not end with an instruction', () => {
    expect(withoutNarration('Fix the parser')).toBe('Fix the parser');
    expect(withoutNarration(`${block(OLD_REMINDER)} and more`)).toContain(
      'and more',
    );
  });
});
