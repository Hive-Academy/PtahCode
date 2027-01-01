import { TestBed } from '@angular/core/testing';
import {
  TabManagerService,
  VoiceOwnerService,
  type VoiceSurface,
} from '@ptah-extension/chat-state';
import { SPOKEN_BLOCK_FORMAT } from '@ptah-extension/shared';
import {
  CHAT_SPOKEN_FORMAT,
  VoiceNarrationService,
  withoutNarration,
} from './voice-narration.service';

/** Instruction lines that earlier versions of the app appended to a prompt. */
const OLD_FULL = `Start this reply with exactly one invisible spoken block, in the first text segment only, in this format: <!-- spoken: ... -->. Write 1-4 short, natural sentences a person can listen to. Match the language of the user's last message. Give the answer or outcome first, then say what is running, done or failed. Inside the block use no URLs, file paths, commit hashes, IDs, code, inline code, tables or Markdown, and never "--" or "-->". Put the full written reply after the block.`;
const PREVIOUS_FULL = `Write invisible spoken blocks in this format: <!-- spoken: ... -->. If this reply needs tools, first write one short block, before your first tool call: 1-2 natural sentences that say what you understood and what you will do now. Then do the work. After the work, write one closing block that says the result in 1-4 short sentences. If no tools are needed, write one block only, at the start, with the answer. The chat shows only the written reply, so it must answer on its own, once; it must not copy a block word for word. Write sentences a person can listen to, in the language of the user's last message. Inside a block use no URLs, file paths, commit hashes, IDs, code, inline code, tables or Markdown, and never "--" or "-->". Start each block on its own line, with no indentation and no text before it on that line. Put the full written reply outside the blocks.`;
const MAIN_FULL = `Write invisible spoken blocks in this format: <!-- spoken: ... -->. If this reply needs tools, first write one short block, before your first tool call: 1-2 natural sentences that say what you understood and what you will do now. Then do the work. Start the final text with one more block that says the result in 1-4 short sentences. If no tools are needed, write one block only, at the start, with the answer. Write sentences a person can listen to, in the language of the user's last message. Inside a block use no URLs, file paths, commit hashes, IDs, code, inline code, tables or Markdown, and never "--" or "-->". Put the full written reply outside the blocks.`;
const V220_FULL = `Write invisible spoken blocks in this format: <!-- spoken: ... -->. If this reply needs tools, first write one short block, before your first tool call: 1-2 natural sentences that say what you understood and what you will do now. Then do the work. After the work, write one closing block that says the result in 1-4 short sentences. If no tools are needed, write one block only, at the start, with the answer. The chat shows only the written reply, so it must answer on its own, once; it must not copy a block word for word. Write sentences a person can listen to, in the language of the user's last message. Inside a block use no URLs, file paths, commit hashes, IDs, code, inline code, tables or Markdown, and never "--" or "-->". Put the full written reply outside the blocks.`;
const V220_REMINDER =
  'Keep writing the invisible spoken blocks: with tools, a short opening block before the first tool call and a closing block with the result; without tools, one block with the answer.';
const OLD_REMINDER =
  'Keep starting each reply with the one invisible spoken block, in the first text segment only.';
const block = (line: string) =>
  `\n\n<system-reminder>\n${line}\n</system-reminder>`;

describe('CHAT_SPOKEN_FORMAT', () => {
  it('is the one spoken format that Command Center sends too', () => {
    expect(CHAT_SPOKEN_FORMAT.full).toBe(SPOKEN_BLOCK_FORMAT);
  });

  it.each([
    ['full', CHAT_SPOKEN_FORMAT.full],
    ['reminder', CHAT_SPOKEN_FORMAT.reminder],
  ])(
    'tells the model in the %s that each block starts on its own line',
    (_name, line) => {
      expect(line).toContain('Start each block on its own line');
      expect(line).toContain('no text before it');
    },
  );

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

  describe('while the Command Center claim has no tab yet', () => {
    const origin = { workspaceId: '/ws', createdAt: 1, version: 1 };

    async function setup(tab: object, surface: VoiceSurface, muted = false) {
      TestBed.configureTestingModule({
        providers: [
          {
            provide: TabManagerService,
            useValue: { findTabByIdAcrossWorkspaces: () => ({ tab }) },
          },
        ],
      });
      const voice = TestBed.inject(VoiceOwnerService);
      const claim = await voice.claim(surface, '', {
        toggleMute: jest.fn(),
        release: jest.fn(),
      });
      if (!claim.ok) throw new Error('Voice claim failed');
      voice.publishPresence(claim.token, {
        state: 'thinking',
        micOpen: false,
        muted,
      });
      return {
        voice,
        token: claim.token,
        narration: TestBed.inject(VoiceNarrationService),
      };
    }

    it('sends the full format with the first turn and a reminder after the rebind', async () => {
      const tab = {
        id: 'new-center',
        claudeSessionId: null as string | null,
        commandCenterOrigin: origin,
        messages: [] as { id: string }[],
      };
      const { voice, token, narration } = await setup(tab, 'command-center');

      const first = narration.stamp(tab.id, 'Check the tests', undefined);
      expect(first.apply('Check the tests')).toBe(
        'Check the tests' + block(CHAT_SPOKEN_FORMAT.full),
      );

      first.accepted('first');
      tab.messages.push({ id: 'first' });
      voice.rebind(token, tab.id);
      tab.claudeSessionId = 'session-1';
      const next = narration.stamp(tab.id, 'What failed?', undefined);
      expect(next.apply('What failed?')).toBe(
        'What failed?' + block(CHAT_SPOKEN_FORMAT.reminder),
      );
    });

    it('leaves the prompt alone when the claim is bound to another Command Center tab', async () => {
      const { voice, token, narration } = await setup(
        {
          id: 'new-center',
          claudeSessionId: null,
          commandCenterOrigin: origin,
          messages: [],
        },
        'command-center',
      );
      voice.rebind(token, 'other-center');
      const stamp = narration.stamp('new-center', 'Hello', undefined);
      expect(stamp.apply('Hello')).toBe('Hello');
    });

    it('leaves the prompt alone when the unbound claim has no presence', async () => {
      const { voice, token, narration } = await setup(
        {
          id: 'new-center',
          claudeSessionId: null,
          commandCenterOrigin: origin,
          messages: [],
        },
        'command-center',
      );
      voice.publishPresence(token, null);
      const stamp = narration.stamp('new-center', 'Hello', undefined);
      expect(stamp.apply('Hello')).toBe('Hello');
    });

    it.each([
      ['a chat tab', { claudeSessionId: null }, 'command-center', false],
      [
        'a Command Center that already has a session',
        { claudeSessionId: 'old', commandCenterOrigin: origin },
        'command-center',
        false,
      ],
      [
        'muted voice',
        { claudeSessionId: null, commandCenterOrigin: origin },
        'command-center',
        true,
      ],
      [
        'a claim of the chat surface',
        { claudeSessionId: null, commandCenterOrigin: origin },
        'chat',
        false,
      ],
    ] as const)(
      'leaves the prompt alone for %s',
      async (_name, tab, surface, muted) => {
        const { narration } = await setup(
          { id: 'other', messages: [], ...tab },
          surface,
          muted,
        );
        const stamp = narration.stamp('other', 'Hello', undefined);
        expect(stamp.apply('Hello')).toBe('Hello');
      },
    );
  });
});

describe('withoutNarration', () => {
  it.each([
    ['current full', CHAT_SPOKEN_FORMAT.full],
    ['current reminder', CHAT_SPOKEN_FORMAT.reminder],
    ['current stop', CHAT_SPOKEN_FORMAT.stop],
    ['previous full', PREVIOUS_FULL],
    ['full of the last release', MAIN_FULL],
    ['full before the placement rule', V220_FULL],
    ['reminder before the placement rule', V220_REMINDER],
    ['older full', OLD_FULL],
    ['older reminder', OLD_REMINDER],
  ])('removes the %s instruction from a stored prompt', (_name, line) => {
    expect(withoutNarration(`Fix the parser${block(line)}`)).toBe(
      'Fix the parser',
    );
  });

  it('removes the instruction that sits before a status block', () => {
    const status = block('COMMAND_CENTER_STATUS_CONTEXT: 2 running');
    expect(
      withoutNarration(`Status?${block(CHAT_SPOKEN_FORMAT.full)}${status}`),
    ).toBe(`Status?${status}`);
  });

  it('leaves a status block that no instruction precedes', () => {
    const text = `Status?${block('COMMAND_CENTER_STATUS_CONTEXT: 2 running')}`;
    expect(withoutNarration(text)).toBe(text);
  });

  it('keeps a prompt whose last block holds an earlier closing tag', () => {
    const odd = `Status?${block(CHAT_SPOKEN_FORMAT.full)}\n\n<system-reminder>\ntext </system-reminder> more\n</system-reminder>`;
    expect(withoutNarration(odd)).toBe(odd);
  });

  it('leaves text that does not end with an instruction', () => {
    expect(withoutNarration('Fix the parser')).toBe('Fix the parser');
    expect(withoutNarration(`${block(OLD_REMINDER)} and more`)).toContain(
      'and more',
    );
  });
});
