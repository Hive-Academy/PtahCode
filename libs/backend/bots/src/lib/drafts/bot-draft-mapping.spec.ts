import {
  BotDraftInputSchema,
  BotDraftSavedValuesSchema,
  type BotRecord,
} from '@ptah-extension/shared';
import { BotDraftError } from './bot-draft-errors';
import { fromBotRecordToDraftInput, toBotEditable } from './bot-draft-mapping';

const BOT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

describe('bot-draft-mapping', () => {
  it('maps workspace draft with workspace memory and skills to BotEditable', () => {
    const draft = BotDraftInputSchema.parse({
      name: 'Reviewer',
      description: 'Reviews PRs',
      whyBot: 'Remembers team rules',
      instructions: 'Inspect diffs.',
      scope: 'workspace',
      memory: 'workspace',
      approvalMode: 'auto',
      skills: ['pr-checklist', 'ts-review'],
      toolRequirements: { allow: ['read_file'], deny: ['bash'] },
      triggerNotes: ['On PR open'],
    });

    const editable = toBotEditable(draft, '/repo/acme', {
      kind: 'icon',
      name: 'code',
    });

    expect(editable).toEqual({
      name: 'Reviewer',
      description: 'Reviews PRs',
      instructions: 'Inspect diffs.',
      scope: { kind: 'workspace', workspaceRoot: '/repo/acme' },
      skills: [{ id: 'pr-checklist' }, { id: 'ts-review' }],
      runtime: { kind: 'default' },
      memoryScope: { kind: 'workspace', workspaceRoot: '/repo/acme' },
      toolRequirements: { allow: ['read_file'], deny: ['bash'] },
      triggers: [],
      approvalRules: { mode: 'auto' },
      avatar: { kind: 'icon', name: 'code' },
    });
  });

  it('maps user draft with private memory and refuses workspace memory on a user bot', () => {
    const userPrivate = BotDraftInputSchema.parse({
      name: 'Personal',
      whyBot: 'Personal assistant',
      instructions: 'Help me.',
      scope: 'user',
      memory: 'private',
    });
    expect(toBotEditable(userPrivate, null)).toMatchObject({
      scope: { kind: 'user' },
      memoryScope: { kind: 'private' },
      triggers: [],
    });

    const userWorkspaceMem = BotDraftInputSchema.parse({
      ...userPrivate,
      memory: 'workspace',
    });
    expect(() => toBotEditable(userWorkspaceMem, '/repo/acme')).toThrow(
      BotDraftError,
    );
    try {
      toBotEditable(userWorkspaceMem, '/repo/acme');
    } catch (error) {
      expect((error as BotDraftError).code).toBe('INVALID_PARAMS');
    }
  });

  it('refuses workspace scope when bound root is null', () => {
    const wsDraft = BotDraftInputSchema.parse({
      name: 'WS Bot',
      whyBot: 'Workspace helper',
      instructions: 'Help here.',
      scope: 'workspace',
    });
    expect(() => toBotEditable(wsDraft, null)).toThrow(
      new BotDraftError(
        'WORKSPACE_CHANGED',
        'Workspace scope requires an open workspace root.',
      ),
    );
  });

  it('maps saved BotRecord to BotDraftInput with empty whyBot and legacy trigger notes', () => {
    const record: BotRecord = {
      schemaVersion: 2,
      id: BOT_ID,
      revision: 3,
      enabled: true,
      createdAt: 100,
      updatedAt: 200,
      archivedAt: null,
      name: 'Legacy Helper',
      description: 'Migrated bot',
      instructions: 'Do the thing.',
      scope: { kind: 'workspace', workspaceRoot: '/repo/acme' },
      skills: [{ id: 'skill-a' }],
      runtime: { kind: 'default' },
      memoryScope: { kind: 'workspace', workspaceRoot: '/repo/acme' },
      toolRequirements: { allow: ['read'], deny: ['write'] },
      triggers: [],
      approvalRules: { mode: 'ask' },
      origin: {
        kind: 'legacy',
        source: {
          kind: 'preset',
          presetId: 'p1',
          sourceLocationId: 's1',
          itemId: 'i1',
        },
        fingerprint: 'fp',
        originalRole: 'Helper',
        originalInstructions: 'Do the thing.',
        inactiveTriggers: ['Every Monday 09:00'],
        inactiveModes: [],
      },
    };

    const mapped = fromBotRecordToDraftInput(record);
    expect(BotDraftSavedValuesSchema.parse(mapped)).toEqual(mapped);
    expect(mapped).toEqual({
      name: 'Legacy Helper',
      description: 'Migrated bot',
      whyBot: '',
      instructions: 'Do the thing.',
      scope: 'workspace',
      runtime: { kind: 'default' },
      skills: ['skill-a'],
      toolRequirements: { allow: ['read'], deny: ['write'] },
      memory: 'workspace',
      approvalMode: 'ask',
      triggerNotes: ['Every Monday 09:00'],
    });

    const wizardMapped = fromBotRecordToDraftInput({
      ...record,
      origin: { kind: 'wizard-generated', generationId: BOT_ID },
    });
    expect(wizardMapped.triggerNotes).toEqual([]);
  });
});
