import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type BotDiagnostic,
  type BotDraftInput,
  BotDraftInputSchema,
  BotDraftSavedValuesSchema,
  type BotRecord,
} from '@ptah-extension/shared';
import { BotDraftError } from './bot-draft-errors';
import {
  mapCreateConfirmations,
  fromBotRecordToDraftInput,
  toBotEditable,
  collectBotCatalogDiagnostics,
  verifyAcceptCatalog,
} from './bot-draft-mapping';

const catalogCases: {
  label: string;
  saved: string[];
  definition: Pick<BotDraftInput, 'skills' | 'toolRequirements' | 'runtime'>;
  diagnostics: BotDiagnostic[];
  block: boolean;
}[] = JSON.parse(
  readFileSync(
    join(
      __dirname,
      '../../../../../shared/src/lib/types/__fixtures__/bot-draft-catalog.json',
    ),
    'utf8',
  ),
);

it.each(catalogCases)(
  'aligns catalog view and accept for $label',
  async ({ definition, saved, diagnostics, block, label }) => {
    const input = BotDraftInputSchema.parse({
      name: 'Reviewer',
      whyBot: 'Review',
      instructions: 'Check',
      ...definition,
    });
    const bots = {
      isHostDeniedTool: (id: string) => id === 'mcp__ptah__execute_code',
      catalog: async () => ({
        status: 'available' as const,
        skillIds: [],
        toolIds: ['Read', 'Grep', 'Glob', 'Bash'],
        runtimeAvailable: () => label !== 'missing runtime',
        diagnostics: label === 'unknown capabilities' ? diagnostics : [],
      }),
    };
    const scope = { kind: 'user' } as const;
    expect(
      await collectBotCatalogDiagnostics(
        bots,
        scope,
        input.skills,
        input.runtime,
        'error',
        input.toolRequirements,
        saved,
      ),
    ).toEqual(diagnostics);
    const accept = verifyAcceptCatalog(bots, scope, input, saved);
    if (block) await expect(accept).rejects.toBeInstanceOf(BotDraftError);
    else await expect(accept).resolves.toBeUndefined();
  },
);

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

it.each(['Bash', 'Write', 'Edit', 'NotebookEdit', 'Read', 'Grep'])(
  'requires explicit create approval for dangerous grant %s',
  (tool) => {
    const definition = BotDraftInputSchema.parse({
      name: 'Reviewer',
      whyBot: 'Review',
      instructions: 'Check',
      toolRequirements: { allow: [tool], deny: [] },
    });
    expect(mapCreateConfirmations(definition).includes('toolWidening')).toBe(
      !['Read', 'Grep'].includes(tool),
    );
  },
);

it.each([
  'MODEL_UNRESOLVED',
  'EFFORT_UNSUPPORTED',
  'RUNTIME_UNRESOLVED',
  'MODEL_TIER_UNSUPPORTED',
  'CAPABILITIES_UNKNOWN',
])('checks real runtime diagnostic %s on accept', async (code) => {
  const input = BotDraftInputSchema.parse({
    name: 'Reviewer',
    whyBot: 'Review',
    instructions: 'Check',
    runtime: { kind: 'main', providerId: 'provider', model: 'missing' },
  });
  const bots = {
    isHostDeniedTool: () => false,
    catalog: async () => ({
      status: 'available' as const,
      skillIds: [],
      toolIds: [],
      runtimeAvailable: () => true,
      diagnostics: [
        {
          code,
          field:
            code === 'MODEL_UNRESOLVED'
              ? 'runtime.model'
              : code === 'EFFORT_UNSUPPORTED'
                ? 'runtime.effort'
                : code === 'MODEL_TIER_UNSUPPORTED'
                  ? 'runtime.modelTier'
                  : 'runtime',
          severity: 'warning' as const,
          message: 'Selected runtime option is unavailable.',
        },
      ],
    }),
  };
  const accept = verifyAcceptCatalog(bots, { kind: 'user' }, input);
  if (
    ['MODEL_UNRESOLVED', 'EFFORT_UNSUPPORTED', 'RUNTIME_UNRESOLVED'].includes(
      code,
    )
  )
    await expect(accept).rejects.toMatchObject({
      code: 'INVALID_PARAMS',
      field: 'runtime',
    });
  else await expect(accept).resolves.toBeUndefined();
  await expect(
    verifyAcceptCatalog(bots, { kind: 'user' }, input, [], input.runtime),
  ).resolves.toBeUndefined();
});

it.each(['Agent', 'Task', 'CronCreate'])(
  'accepts a host-enforced deny of %s without warnings but rejects allow',
  async (id) => {
    const bots = {
      isHostDeniedTool: (tool: string) => tool === id,
      catalog: async () => ({
        status: 'available' as const,
        skillIds: [],
        toolIds: [],
        runtimeAvailable: () => true,
        diagnostics: [],
      }),
    };
    const input = BotDraftInputSchema.parse({
      name: 'Reviewer',
      whyBot: 'Review',
      instructions: 'Check',
      toolRequirements: { allow: [], deny: [id] },
    });
    expect(
      await collectBotCatalogDiagnostics(
        bots,
        { kind: 'user' },
        [],
        input.runtime,
        'error',
        input.toolRequirements,
      ),
    ).toEqual([]);
    await expect(
      verifyAcceptCatalog(bots, { kind: 'user' }, input),
    ).resolves.toBeUndefined();
    await expect(
      verifyAcceptCatalog(
        bots,
        { kind: 'user' },
        { ...input, toolRequirements: { allow: [id], deny: [] } },
      ),
    ).rejects.toBeInstanceOf(BotDraftError);
  },
);
