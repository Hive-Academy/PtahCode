import { z } from 'zod';
import {
  BOT_DRAFT_LIMITS,
  BOT_DRAFT_PROPOSAL_TOOL_NAMES,
  BOT_DRAFT_RPC_ERROR_CODES,
  BOT_DRAFT_RPC_METHODS,
  BOT_DRAFT_TOOL_NAMES,
  BotDraftAcceptParamsSchema,
  BotDraftChangesSchema,
  BotDraftClientKeySchema,
  BotDraftInputSchema,
  BotDraftSavedValuesSchema,
  newBotToolGrants,
  BotDraftViewSchema,
  BotDraftsRpcSchemas,
  BotListToolArgsSchema,
  BotProposeToolArgsSchema,
  BotProposeUpdateToolArgsSchema,
  canonicalBotDraftJson,
  isBotDraftProposalTool,
  type BotDraftApprovalMode,
  type BotDraftMemory,
  type BotDraftOperation,
  type BotDraftScopeKind,
  type BotDraftSessionKind,
  type BotDraftStatus,
  type BotDraftSurface,
} from './rpc-bot-drafts.schemas';
import { RPC_USER_ERROR_CODES } from './rpc/rpc-error-codes.types';

const BOT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const baseDraftInput = {
  name: 'PR Reviewer',
  whyBot: 'Remembers review preferences across days.',
  instructions: 'Review pull requests carefully.',
};

describe('rpc-bot-drafts schemas', () => {
  describe('BotDraftInputSchema defaults, trimming, and validation', () => {
    it('applies safe creation defaults and trims single-line fields while preserving multi-line whitespace', () => {
      const parsed = BotDraftInputSchema.parse({
        name: '  PR Reviewer  ',
        description: '  Reviews PRs\n',
        whyBot: '  Remembers team conventions\n',
        instructions: '  Keep original indentation.\n  Line 2\n',
        skills: ['  pr-checklist  '],
        toolRequirements: {
          allow: ['  read_file  '],
          deny: ['  run_command  '],
        },
        triggerNotes: ['  Run on PR open  '],
      });

      expect(parsed).toEqual({
        name: 'PR Reviewer',
        description: '  Reviews PRs\n',
        whyBot: '  Remembers team conventions\n',
        instructions: '  Keep original indentation.\n  Line 2\n',
        scope: 'workspace',
        runtime: { kind: 'default' },
        skills: ['pr-checklist'],
        toolRequirements: {
          allow: ['read_file'],
          deny: ['run_command'],
        },
        memory: 'private',
        approvalMode: 'ask',
        triggerNotes: ['Run on PR open'],
      });
    });

    it('rejects unknown properties on strict draft objects', () => {
      expect(
        BotDraftInputSchema.safeParse({
          ...baseDraftInput,
          extraField: 'nope',
        }).success,
      ).toBe(false);
    });

    it.each(['name', 'whyBot', 'instructions'] as const)(
      'rejects blank %s',
      (field) => {
        expect(
          BotDraftInputSchema.safeParse({
            ...baseDraftInput,
            [field]: '   \n\t  ',
          }).success,
        ).toBe(false);
      },
    );

    it('rejects control characters in single-line fields including newline and tab', () => {
      for (const bad of ['a\nb', 'a\rb', 'a\tb', 'a\u0000b', 'a\u007fb']) {
        expect(
          BotDraftInputSchema.safeParse({ ...baseDraftInput, name: bad })
            .success,
        ).toBe(false);
        expect(
          BotDraftInputSchema.safeParse({ ...baseDraftInput, skills: [bad] })
            .success,
        ).toBe(false);
        expect(
          BotDraftInputSchema.safeParse({
            ...baseDraftInput,
            triggerNotes: [bad],
          }).success,
        ).toBe(false);
      }
      expect(
        BotListToolArgsSchema.safeParse({ search: 'bad\nsearch' }).success,
      ).toBe(false);
    });

    it('allows tab and LF in multi-line fields but rejects other C0/C1 control characters', () => {
      expect(
        BotDraftInputSchema.safeParse({
          ...baseDraftInput,
          instructions: 'Line 1\n\tIndented line 2',
          description: 'Desc\twith\nnewline',
        }).success,
      ).toBe(true);

      for (const bad of [
        'a\u0000b',
        'a\u0008b',
        'a\rb',
        'a\u001fb',
        'a\u0085b',
      ]) {
        expect(
          BotDraftInputSchema.safeParse({
            ...baseDraftInput,
            instructions: bad,
          }).success,
        ).toBe(false);
        expect(
          BotDraftInputSchema.safeParse({
            ...baseDraftInput,
            whyBot: bad,
          }).success,
        ).toBe(false);
      }
    });

    it('enforces field length and array count limits', () => {
      expect(
        BotDraftInputSchema.safeParse({
          ...baseDraftInput,
          name: 'a'.repeat(BOT_DRAFT_LIMITS.nameMaxLength + 1),
        }).success,
      ).toBe(false);

      expect(
        BotDraftInputSchema.safeParse({
          ...baseDraftInput,
          description: 'a'.repeat(BOT_DRAFT_LIMITS.descriptionMaxLength + 1),
        }).success,
      ).toBe(false);

      expect(
        BotDraftInputSchema.safeParse({
          ...baseDraftInput,
          whyBot: 'a'.repeat(BOT_DRAFT_LIMITS.whyBotMaxLength + 1),
        }).success,
      ).toBe(false);

      expect(
        BotDraftInputSchema.safeParse({
          ...baseDraftInput,
          instructions: 'a'.repeat(BOT_DRAFT_LIMITS.instructionsMaxLength + 1),
        }).success,
      ).toBe(false);

      expect(
        BotDraftInputSchema.safeParse({
          ...baseDraftInput,
          skills: Array.from(
            { length: BOT_DRAFT_LIMITS.skillsMax + 1 },
            (_, i) => `skill-${i}`,
          ),
        }).success,
      ).toBe(false);

      expect(
        BotDraftInputSchema.safeParse({
          ...baseDraftInput,
          toolRequirements: {
            allow: Array.from(
              { length: BOT_DRAFT_LIMITS.toolIdsMax + 1 },
              (_, i) => `tool-${i}`,
            ),
            deny: [],
          },
        }).success,
      ).toBe(false);

      expect(
        BotDraftInputSchema.safeParse({
          ...baseDraftInput,
          triggerNotes: Array.from(
            { length: BOT_DRAFT_LIMITS.triggerNotesMax + 1 },
            (_, i) => `note-${i}`,
          ),
        }).success,
      ).toBe(false);

      expect(
        BotDraftInputSchema.safeParse({
          ...baseDraftInput,
          triggerNotes: ['a'.repeat(BOT_DRAFT_LIMITS.triggerNoteMaxLength + 1)],
        }).success,
      ).toBe(false);
    });
  });

  describe('BotDraftChangesSchema patch semantics', () => {
    it('parses partial patches without injecting creation defaults', () => {
      const parsed = BotDraftChangesSchema.parse({ name: '  Renamed Bot  ' });
      expect(parsed).toEqual({ name: 'Renamed Bot' });
      expect(Object.keys(parsed)).toEqual(['name']);
      expect(parsed.scope).toBeUndefined();
      expect(parsed.memory).toBeUndefined();
      expect(parsed.approvalMode).toBeUndefined();
      expect(parsed.runtime).toBeUndefined();
    });

    it('rejects empty patches', () => {
      expect(BotDraftChangesSchema.safeParse({}).success).toBe(false);
    });
  });

  describe('Tool and RPC schemas', () => {
    it('validates clientKey format and length', () => {
      expect(BotDraftClientKeySchema.safeParse('key-1_a.b:c').success).toBe(
        true,
      );
      expect(BotDraftClientKeySchema.safeParse('').success).toBe(false);
      expect(BotDraftClientKeySchema.safeParse('bad key').success).toBe(false);
      expect(BotDraftClientKeySchema.safeParse('a'.repeat(65)).success).toBe(
        false,
      );
    });

    it('enforces rationale limit on BotProposeUpdateToolArgsSchema', () => {
      expect(
        BotProposeUpdateToolArgsSchema.safeParse({
          botId: BOT_ID,
          expectedRevision: 1,
          changes: { description: 'Updated' },
          rationale: 'a'.repeat(BOT_DRAFT_LIMITS.rationaleMaxLength + 1),
        }).success,
      ).toBe(false);

      expect(
        BotProposeToolArgsSchema.safeParse({
          draft: baseDraftInput,
          clientKey: 'draft-1',
        }).success,
      ).toBe(true);
    });

    it('requires explicit enableAfterCreate on create accept and instructionsShown: true on both', () => {
      const validHash = 'a'.repeat(64);
      const parsedDraft = BotDraftInputSchema.parse(baseDraftInput);

      expect(
        BotDraftAcceptParamsSchema.safeParse({
          operation: 'create',
          draftId: BOT_ID,
          draftRevision: 1,
          proposedHash: validHash,
          instructionsShown: true,
          definition: parsedDraft,
        }).success,
      ).toBe(false);

      expect(
        BotDraftAcceptParamsSchema.safeParse({
          operation: 'create',
          draftId: BOT_ID,
          draftRevision: 1,
          proposedHash: validHash,
          instructionsShown: false,
          definition: parsedDraft,
          enableAfterCreate: false,
        }).success,
      ).toBe(false);

      const acceptedCreate = BotDraftAcceptParamsSchema.parse({
        operation: 'create',
        draftId: BOT_ID,
        draftRevision: 1,
        proposedHash: validHash,
        instructionsShown: true,
        definition: parsedDraft,
        enableAfterCreate: false,
      });
      expect(acceptedCreate.confirmations).toEqual({});

      expect(
        BotDraftAcceptParamsSchema.safeParse({
          operation: 'update',
          draftId: BOT_ID,
          draftRevision: 1,
          proposedHash: validHash,
          instructionsShown: true,
          definition: parsedDraft,
          enableAfterCreate: true,
        }).success,
      ).toBe(false);
    });

    it('defines all six RPC method schemas strictly', () => {
      expect(Object.keys(BotDraftsRpcSchemas).sort()).toEqual(
        [...BOT_DRAFT_RPC_METHODS].sort(),
      );
      for (const entry of Object.values(BotDraftsRpcSchemas)) {
        expect(entry.params).toBeInstanceOf(z.ZodType);
        expect(entry.result).toBeInstanceOf(z.ZodType);
        expect(entry.params.safeParse({ injected: true }).success).toBe(false);
        expect(entry.result.safeParse({ injected: true }).success).toBe(false);
      }
    });

    it('keeps every draft error code in the user error code list', () => {
      for (const code of BOT_DRAFT_RPC_ERROR_CODES) {
        expect(RPC_USER_ERROR_CODES as readonly string[]).toContain(code);
      }
    });

    it('accepts only the enabled result of bots:draft-enable', () => {
      const { result } = BotDraftsRpcSchemas['bots:draft-enable'];
      expect(
        result.safeParse({ botId: BOT_ID, revision: 2, enabled: true }).success,
      ).toBe(true);
      expect(
        result.safeParse({ botId: BOT_ID, revision: 2, enabled: false })
          .success,
      ).toBe(false);
    });
  });

  describe('isBotDraftProposalTool', () => {
    it('matches bare and MCP-prefixed proposal tools only', () => {
      expect(BOT_DRAFT_TOOL_NAMES).toHaveLength(5);
      expect(BOT_DRAFT_PROPOSAL_TOOL_NAMES).toEqual([
        'ptah_bot_propose',
        'ptah_bot_propose_update',
      ]);

      expect(isBotDraftProposalTool('ptah_bot_propose')).toBe(true);
      expect(isBotDraftProposalTool('ptah_bot_propose_update')).toBe(true);
      expect(isBotDraftProposalTool('mcp__ptah__ptah_bot_propose')).toBe(true);
      expect(
        isBotDraftProposalTool('mcp__custom_host__ptah_bot_propose_update'),
      ).toBe(true);

      expect(isBotDraftProposalTool(undefined)).toBe(false);
      expect(isBotDraftProposalTool('')).toBe(false);
      expect(isBotDraftProposalTool('ptah_bot_list')).toBe(false);
      expect(isBotDraftProposalTool('ptah_bot_get')).toBe(false);
      expect(isBotDraftProposalTool('ptah_bot_draft_status')).toBe(false);
      expect(isBotDraftProposalTool('mcp__ptah__ptah_bot_list')).toBe(false);
      expect(isBotDraftProposalTool('other_ptah_bot_propose')).toBe(false);
    });
  });

  describe('canonicalBotDraftJson', () => {
    it('sorts keys recursively, preserves array order, omits undefined values, and removes whitespace', () => {
      const first = canonicalBotDraftJson({
        z: 1,
        a: { d: true, b: undefined, c: ['second', 'first'] },
        m: null,
      });
      const second = canonicalBotDraftJson({
        m: null,
        a: { c: ['second', 'first'], d: true },
        z: 1,
      });

      expect(first).toBe(
        '{"a":{"c":["second","first"],"d":true},"m":null,"z":1}',
      );
      expect(second).toBe(first);
    });
  });

  describe('BotDraftSavedValuesSchema, BotDraftViewSchema, and exported union types', () => {
    it('allows empty whyBot in BotDraftSavedValuesSchema and target.current of BotDraftViewSchema', () => {
      const saved = BotDraftSavedValuesSchema.parse({
        ...baseDraftInput,
        whyBot: '',
      });
      expect(saved.whyBot).toBe('');
      expect(
        BotDraftSavedValuesSchema.safeParse({
          ...baseDraftInput,
          name: '   ',
          whyBot: '',
        }).success,
      ).toBe(false);

      const status: BotDraftStatus = 'pending-review';
      const operation: BotDraftOperation = 'update';
      const surface: BotDraftSurface = 'chat';
      const scope: BotDraftScopeKind = 'workspace';
      const memory: BotDraftMemory = 'private';
      const approvalMode: BotDraftApprovalMode = 'ask';
      const sessionKind: BotDraftSessionKind = 'child';

      const view = BotDraftViewSchema.parse({
        draftId: BOT_ID,
        draftRevision: 1,
        proposedHash: 'a'.repeat(64),
        status,
        operation,
        surface,
        workspaceLabel: 'acme',
        proposer: {
          sessionKind,
          sessionTitle: 'Sub-tab',
        },
        proposed: BotDraftInputSchema.parse({
          ...baseDraftInput,
          scope,
          memory,
          approvalMode,
        }),
        target: {
          botId: BOT_ID,
          baseRevision: 2,
          current: saved,
          enabled: false,
        },
        rationale: 'Tighten checks',
        changedFields: ['instructions'],
        hints: [],
        hiddenCharacters: [],
        diagnostics: [
          {
            code: 'SKILL_UNRESOLVED',
            field: 'skills',
            skillId: 'review-helper',
            message: 'Skill review-helper is not installed.',
            severity: 'error',
          },
        ],
        suggested: {},
        createdAt: 100,
        updatedAt: 100,
        expiresAt: 200,
      });
      expect(view.target?.current.whyBot).toBe('');
      expect(view.proposer.sessionKind).toBe('child');
    });
  });
});

it('accepts unrestricted saved values while keeping agent changes and creates bounded', () => {
  const saved = {
    ...BotDraftInputSchema.parse(baseDraftInput),
    name: 'N'.repeat(61),
    description: 'D'.repeat(301),
    instructions: 'Line one\r\n' + 'I'.repeat(16001),
    skills: Array.from({ length: 13 }, (_, i) => `skill-${i}`),
    triggerNotes: Array.from({ length: 4 }, () => 'T'.repeat(201)),
  };
  expect(BotDraftSavedValuesSchema.parse(saved)).toEqual(saved);
  const key = {
    draftId: BOT_ID,
    draftRevision: 1,
    proposedHash: 'a'.repeat(64),
    instructionsShown: true,
  };
  expect(
    BotDraftAcceptParamsSchema.safeParse({
      ...key,
      operation: 'update',
      definition: saved,
    }).success,
  ).toBe(true);
  expect(
    BotDraftAcceptParamsSchema.safeParse({
      ...key,
      operation: 'create',
      definition: saved,
      enableAfterCreate: false,
    }).success,
  ).toBe(false);
  expect(
    BotDraftChangesSchema.safeParse({ description: saved.description }).success,
  ).toBe(false);
});

it.each([
  ['a new tool', { allow: ['A'], deny: [] }, ['A', 'B'], [], ['B']],
  ['a kept deny', { allow: ['A'], deny: ['A'] }, ['A'], ['A'], []],
  ['a removed deny', { allow: ['A'], deny: ['A'] }, ['A'], [], ['A']],
  ['an added deny', { allow: ['A'], deny: [] }, ['A'], ['A'], []],
  [
    'a removed deny under its short name',
    { allow: ['mcp__ptah__ptah_grep'], deny: ['ptah_grep'] },
    ['mcp__ptah__ptah_grep'],
    [],
    ['mcp__ptah__ptah_grep'],
  ],
  [
    'a deny kept under its full name',
    { allow: ['ptah_grep'], deny: ['ptah_grep'] },
    ['ptah_grep'],
    ['mcp__ptah__ptah_grep'],
    [],
  ],
  [
    'Task and Agent',
    { allow: ['Task'], deny: ['Agent'] },
    ['Task'],
    [],
    ['Task'],
  ],
  ['no saved bot', null, ['A'], ['A'], ['A']],
])(
  'finds the new tool grants for %s',
  (_name, saved, allow, deny, expected) => {
    expect(newBotToolGrants(saved, { allow, deny })).toEqual(expected);
  },
);
