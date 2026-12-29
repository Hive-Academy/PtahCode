import 'reflect-metadata';
import { OUTCOME_TASK_KINDS, SYSTEM_CLI_TYPES } from '@ptah-extension/shared';
import {
  AGENT_SPAWN_ACCOUNT_CLI,
  AgentSpawnArgsSchema,
  MAX_EFFORT_LENGTH,
  MAX_ROUTE_ID_LENGTH,
  MAX_ROUTE_PHASE_ID_LENGTH,
  MAX_TASK_LENGTH,
  agentSpawnAccountRefusal,
  agentSpawnConnectionRefusal,
} from './agent-spawn-args.schema';
import { buildAgentSpawnTool } from './tool-description.builder';
import { buildRouteDecideTool } from './route-tools';
import { HELP_DOCS } from '../namespace-builders/system-namespace.builders';

describe('AgentSpawnArgsSchema', () => {
  it('accepts legacy role and resolved skills while rejecting unresolved skills', () => {
    expect(AgentSpawnArgsSchema.safeParse({ task: 't', role: 'reviewer' }).success).toBe(true);
    expect(AgentSpawnArgsSchema.safeParse({ task: 't', skills: [{ name: 'check', text: 'Inspect output' }] }).success).toBe(true);
    expect(AgentSpawnArgsSchema.safeParse({ task: 't', skills: [{ name: 'check' }] }).success).toBe(false);
  });
  it('accepts a matching phase dispatch and refuses mismatched metadata', () => {
    const toolProfile = { disallowedTools: [], permission: 'allow' as const };
    const phase = {
      version: 1, kind: 'batch', text: '## Method\nwork\n\n## Output contract\nfile\n\n## Return value\nreport\n\n## Refusals\nreason\n\n## Escalation protocol\nask', toolProfile,
      definition: {
        version: 1, kind: 'batch', input: ['task'], deliverable: ['file'],
        verdict: ['pass'], acceptanceStep: ['check'], requiredCapabilities: ['files'],
        toolProfile,
        discipline: { method: 'work', outputContract: 'file', returnValue: 'report', refusals: 'reason', escalationProtocol: 'ask' },
      },
    };
    expect(AgentSpawnArgsSchema.safeParse({ task: 't', phase }).success).toBe(true);
    expect(AgentSpawnArgsSchema.safeParse({ task: 't', phase: { ...phase, kind: 'review' } }).success).toBe(false);
  });
  it('keeps the 100 KiB task ceiling', () => {
    expect(MAX_TASK_LENGTH).toBe(100 * 1024);
    expect(
      AgentSpawnArgsSchema.safeParse({ task: 'x'.repeat(MAX_TASK_LENGTH) })
        .success,
    ).toBe(true);
    expect(
      AgentSpawnArgsSchema.safeParse({ task: 'x'.repeat(MAX_TASK_LENGTH + 1) })
        .success,
    ).toBe(false);
  });

  it('requires a non-empty task', () => {
    expect(AgentSpawnArgsSchema.safeParse({}).success).toBe(false);
    expect(AgentSpawnArgsSchema.safeParse({ task: '' }).success).toBe(false);
  });

  it.each([...SYSTEM_CLI_TYPES])('accepts cli: %s', (cli) => {
    expect(AgentSpawnArgsSchema.safeParse({ task: 't', cli }).success).toBe(
      true,
    );
  });

  it('rejects a cli outside SYSTEM_CLI_TYPES', () => {
    expect(
      AgentSpawnArgsSchema.safeParse({ task: 't', cli: 'aider' }).success,
    ).toBe(false);
    expect(
      AgentSpawnArgsSchema.safeParse({ task: 't', cli: 'ptah-cli' }).success,
    ).toBe(false);
  });

  it('accepts a zero or large timeout and rejects a negative one', () => {
    expect(
      AgentSpawnArgsSchema.safeParse({ task: 't', timeout: 0 }).success,
    ).toBe(true);
    expect(
      AgentSpawnArgsSchema.safeParse({ task: 't', timeout: 36_000_000 })
        .success,
    ).toBe(true);
    expect(
      AgentSpawnArgsSchema.safeParse({ task: 't', timeout: -1 }).success,
    ).toBe(false);
  });

  it('accepts a role of 1 to 100 characters', () => {
    expect(
      AgentSpawnArgsSchema.safeParse({ task: 't', role: 'reviewer' }).success,
    ).toBe(true);
    expect(
      AgentSpawnArgsSchema.safeParse({ task: 't', role: 'r'.repeat(100) })
        .success,
    ).toBe(true);
    expect(
      AgentSpawnArgsSchema.safeParse({ task: 't', role: '' }).success,
    ).toBe(false);
    expect(
      AgentSpawnArgsSchema.safeParse({ task: 't', role: 'r'.repeat(101) })
        .success,
    ).toBe(false);
  });

  it('rejects an unknown key instead of dropping it', () => {
    const parsed = AgentSpawnArgsSchema.safeParse({
      task: 't',
      roleDefinition: { name: 'x' },
    });
    expect(parsed.success).toBe(false);
  });

  it('validates optional lane permission and network policy', () => {
    expect(AgentSpawnArgsSchema.safeParse({ task: 't', permission: 'ask', network: 'deny' }).success).toBe(true);
    expect(AgentSpawnArgsSchema.safeParse({ task: 't', permission: 'unrestricted' }).success).toBe(false);
    expect(AgentSpawnArgsSchema.safeParse({ task: 't', network: 'open' }).success).toBe(false);
  });

  it('refuses plan permission combined with declared deliverables', () => {
    const planWithDeliverables = AgentSpawnArgsSchema.safeParse({
      task: 't',
      permission: 'plan',
      deliverables: ['report.md'],
    });
    expect(planWithDeliverables.success).toBe(false);
    // Plan alone, and deliverables under any other permission, both remain fine.
    expect(
      AgentSpawnArgsSchema.safeParse({ task: 't', permission: 'plan' }).success,
    ).toBe(true);
    expect(
      AgentSpawnArgsSchema.safeParse({
        task: 't',
        permission: 'ask',
        deliverables: ['report.md'],
      }).success,
    ).toBe(true);
    expect(
      AgentSpawnArgsSchema.safeParse({
        task: 't',
        permission: 'plan',
        deliverables: [],
      }).success,
    ).toBe(true);
  });

  it('accepts only a boolean force override', () => {
    expect(
      AgentSpawnArgsSchema.safeParse({ task: 't', force: true }).success,
    ).toBe(true);
    expect(
      AgentSpawnArgsSchema.safeParse({ task: 't', force: false }).success,
    ).toBe(true);
    expect(
      AgentSpawnArgsSchema.safeParse({ task: 't', force: 'true' }).success,
    ).toBe(false);
  });

  it('accepts the full documented shape', () => {
    const parsed = AgentSpawnArgsSchema.safeParse({
      task: 't',
      cli: SYSTEM_CLI_TYPES[0],
      ptahCliId: 'p-1',
      workingDirectory: 'sub',
      timeout: 1000,
      files: ['a.ts'],
      taskFolder: '.ptah/specs/X',
      model: 'm',
      modelTier: 'haiku',
      resume_session_id: 's-1',
      role: 'architect',
      effort: 'high',
      taskKind: 'review',
      routingSource: 'ranking',
      route: { routeId: 'route-1', phaseId: 'B9' },
      force: true,
    });
    expect(parsed.success).toBe(true);
  });

  it.each(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'off'])(
    'accepts effort: %s',
    (effort) => {
      const parsed = AgentSpawnArgsSchema.safeParse({ task: 't', effort });
      expect(parsed.success).toBe(true);
      expect(parsed.success && parsed.data.effort).toBe(effort);
    },
  );

  it('keeps an effort no CLI takes, so the lane policy can log it as ignored', () => {
    expect(
      AgentSpawnArgsSchema.safeParse({ task: 't', effort: 'ultra' }).success,
    ).toBe(true);
  });

  it('bounds effort to 1..MAX_EFFORT_LENGTH characters', () => {
    expect(
      AgentSpawnArgsSchema.safeParse({
        task: 't',
        effort: 'e'.repeat(MAX_EFFORT_LENGTH),
      }).success,
    ).toBe(true);
    expect(
      AgentSpawnArgsSchema.safeParse({
        task: 't',
        effort: 'e'.repeat(MAX_EFFORT_LENGTH + 1),
      }).success,
    ).toBe(false);
    expect(
      AgentSpawnArgsSchema.safeParse({ task: 't', effort: '' }).success,
    ).toBe(false);
  });

  it.each([
    ['a number', 3],
    ['a boolean', true],
    ['null', null],
    ['an array', ['high']],
    ['an object', { level: 'high' }],
  ])('rejects effort as %s', (_label, effort) => {
    expect(AgentSpawnArgsSchema.safeParse({ task: 't', effort }).success).toBe(
      false,
    );
  });

  it.each([...OUTCOME_TASK_KINDS])('accepts taskKind: %s', (taskKind) => {
    const parsed = AgentSpawnArgsSchema.safeParse({ task: 't', taskKind });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.taskKind).toBe(taskKind);
  });

  it('rejects a taskKind outside OUTCOME_TASK_KINDS', () => {
    expect(
      AgentSpawnArgsSchema.safeParse({ task: 't', taskKind: 'deploy' }).success,
    ).toBe(false);
  });

  it.each(['model', 'ranking', 'pin'])(
    'accepts routingSource: %s',
    (routingSource) => {
      const parsed = AgentSpawnArgsSchema.safeParse({
        task: 't',
        routingSource,
      });
      expect(parsed.success).toBe(true);
      expect(parsed.success && parsed.data.routingSource).toBe(routingSource);
    },
  );

  it("rejects routingSource: 'not-routed' — that value is recorded at write time", () => {
    expect(
      AgentSpawnArgsSchema.safeParse({ task: 't', routingSource: 'not-routed' })
        .success,
    ).toBe(false);
  });

  it('leaves taskKind and routingSource unset when the caller did not route the lane', () => {
    const parsed = AgentSpawnArgsSchema.safeParse({ task: 't' });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.taskKind).toBeUndefined();
    expect(parsed.success && parsed.data.routingSource).toBeUndefined();
  });
});

/**
 * Optional account selection on spawn (TASK_2026_712 Batch 28b, TASK_2026_719
 * Batch 18). A named value is accepted on a fresh claude spawn and the runtime
 * admits it; a resume never takes one, so a supplied account cannot replace
 * the stored one.
 */
describe('AgentSpawnArgsSchema — accountSelection', () => {
  const NAMED = { kind: 'named', profileId: 'profile-0001' } as const;

  function issueMessages(args: Record<string, unknown>): string[] {
    const parsed = AgentSpawnArgsSchema.safeParse({ task: 't', ...args });
    return parsed.success ? [] : parsed.error.issues.map((i) => i.message);
  }

  it('is optional, so existing callers are unchanged', () => {
    expect(AgentSpawnArgsSchema.safeParse({ task: 't' }).success).toBe(true);
    expect(
      AgentSpawnArgsSchema.safeParse({ task: 't', cli: 'claude' }).success,
    ).toBe(true);
  });

  it('names claude as the only account-taking lane, from the tuple', () => {
    expect(SYSTEM_CLI_TYPES).toContain(AGENT_SPAWN_ACCOUNT_CLI);
  });

  it.each([{ kind: 'ambient' }, { kind: 'omitted' }])(
    'accepts %o for a claude lane and carries it through parsing',
    (accountSelection) => {
      const parsed = AgentSpawnArgsSchema.safeParse({
        task: 't',
        cli: 'claude',
        accountSelection,
      });
      expect(parsed.success).toBe(true);
      expect(parsed.success && parsed.data.accountSelection).toEqual(
        accountSelection,
      );
      // Survives the JSON hop the stdio transport makes.
      expect(
        AgentSpawnArgsSchema.parse(JSON.parse(JSON.stringify(parsed.data)))
          .accountSelection,
      ).toEqual(accountSelection);
    },
  );

  it('accepts an ambient selection on a claude resume', () => {
    expect(
      issueMessages({
        cli: 'claude',
        resume_session_id: 'sdk-session-1',
        accountSelection: { kind: 'ambient' },
      }),
    ).toEqual([]);
  });

  it('accepts a named account on a fresh claude spawn and carries it through', () => {
    const parsed = AgentSpawnArgsSchema.safeParse({
      task: 't',
      cli: 'claude',
      accountSelection: NAMED,
    });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.accountSelection).toEqual(NAMED);
    expect(
      AgentSpawnArgsSchema.parse(JSON.parse(JSON.stringify(parsed.data)))
        .accountSelection,
    ).toEqual(NAMED);
  });

  it.each(SYSTEM_CLI_TYPES.filter((cli) => cli !== AGENT_SPAWN_ACCOUNT_CLI))(
    'refuses a named account for cli %s',
    (cli) => {
      expect(issueMessages({ cli, accountSelection: NAMED })).toEqual([
        expect.stringMatching(/applies only to cli "claude"/),
      ]);
    },
  );

  it('refuses a named account on a Ptah CLI agent or an auto-detected lane', () => {
    expect(
      issueMessages({
        cli: 'claude',
        ptahCliId: 'agent-a',
        accountSelection: NAMED,
      }),
    ).toEqual([expect.stringMatching(/applies only to cli "claude"/)]);
    expect(issueMessages({ accountSelection: NAMED })).toEqual([
      expect.stringMatching(/applies only to cli "claude"/),
    ]);
  });

  it('refuses a named account on resume rather than override the stored one', () => {
    expect(
      issueMessages({
        cli: 'claude',
        resume_session_id: 'sdk-session-1',
        accountSelection: NAMED,
      }),
    ).toEqual([expect.stringMatching(/keeps the account stored/)]);
  });

  it.each(SYSTEM_CLI_TYPES.filter((cli) => cli !== AGENT_SPAWN_ACCOUNT_CLI))(
    'refuses a selection for cli %s',
    (cli) => {
      expect(
        issueMessages({ cli, accountSelection: { kind: 'ambient' } }),
      ).toEqual([expect.stringMatching(/applies only to cli "claude"/)]);
    },
  );

  it('refuses a selection without cli or with ptahCliId', () => {
    expect(
      issueMessages({ accountSelection: { kind: 'ambient' } }),
    ).toHaveLength(1);
    expect(
      issueMessages({
        cli: 'claude',
        ptahCliId: 'agent-a',
        accountSelection: { kind: 'ambient' },
      }),
    ).toHaveLength(1);
  });

  it.each([
    ['null', null],
    ['an unknown kind', { kind: 'default' }],
    ['a path', { kind: 'ambient', configDir: '/home/u/.claude' }],
    ['an env bag', { ...NAMED, env: { CLAUDE_CONFIG_DIR: '/x' } }],
    ['a token', { kind: 'ambient', token: 'secret' }],
    ['an owner', { ...NAMED, owner: 'verified' }],
    ['a malformed profile id', { kind: 'named', profileId: '../x' }],
    ['a named value without an id', { kind: 'named' }],
  ])('rejects %s', (_label, accountSelection) => {
    expect(
      AgentSpawnArgsSchema.safeParse({
        task: 't',
        cli: 'claude',
        accountSelection,
      }).success,
    ).toBe(false);
  });

  it('shares its refusal rule with the execute_code boundary', () => {
    expect(
      agentSpawnAccountRefusal({ cli: 'claude', accountSelection: NAMED }),
    ).toBeUndefined();
    // An empty resume id resumes nothing, so it is a fresh spawn.
    expect(
      agentSpawnAccountRefusal({
        cli: 'claude',
        resumeSessionId: '',
        accountSelection: NAMED,
      }),
    ).toBeUndefined();
    expect(
      agentSpawnAccountRefusal({
        cli: 'claude',
        resumeSessionId: 'sdk-session-1',
        accountSelection: NAMED,
      }),
    ).toMatch(/keeps the account stored/);
    expect(
      agentSpawnAccountRefusal({ cli: 'codex', accountSelection: NAMED }),
    ).toMatch(/applies only to cli "claude"/);
    expect(agentSpawnAccountRefusal({ cli: 'codex' })).toBeUndefined();
  });
});

describe('spawn descriptions stay truthful about the claude lane', () => {
  const spawn = buildAgentSpawnTool();
  const properties = spawn.inputSchema.properties as Record<
    string,
    { description?: string }
  >;

  it('describes accountSelection concisely, with no id, email or path', () => {
    const text = properties['accountSelection'].description ?? '';
    expect(text).toContain('Claude CLI only');
    expect(text).toContain('named profile');
    expect(text).not.toMatch(/profile-\d|@|\\/);
    expect(text).not.toMatch(/release/i);
  });

  it('describes the model tier and CLI-specific model ID', () => {
    expect(properties['modelTier'].description).toContain('Capability tier');
    expect(properties['modelTier'].description).toContain(
      'other system CLIs ignore it',
    );
    const cli = properties['cli'].description ?? '';
    expect(cli).toContain('Installed system CLI');
  });

  it('documents the derived roster and the account field for ptah.agent', () => {
    for (const cli of SYSTEM_CLI_TYPES) {
      expect(HELP_DOCS['agent']).toContain(`'${cli}'`);
      expect(HELP_DOCS['orchestration']).toContain(cli);
    }
    expect(HELP_DOCS['agent']).toContain('accountSelection?');
    expect(HELP_DOCS['orchestration']).not.toContain('Available CLI agents:');
  });

  it('documents route: { routeId, phaseId } on spawn and route_decide without exposing routeFacts', () => {
    const routeProp = properties['route'] as
      | {
          type?: string;
          description?: string;
          required?: string[];
          additionalProperties?: boolean;
          properties?: Record<string, { type?: string; minLength?: number; maxLength?: number }>;
        }
      | undefined;
    expect(routeProp?.type).toBe('object');
    expect(routeProp?.additionalProperties).toBe(false);
    expect(routeProp?.required).toEqual(['routeId', 'phaseId']);
    expect(routeProp?.properties?.['routeId']).toMatchObject({
      type: 'string',
      minLength: 1,
      maxLength: MAX_ROUTE_ID_LENGTH,
    });
    expect(routeProp?.properties?.['phaseId']).toMatchObject({
      type: 'string',
      minLength: 1,
      maxLength: MAX_ROUTE_PHASE_ID_LENGTH,
    });
    expect(routeProp?.description).toContain('Route identity');
    expect(routeProp?.description).toContain('ptah_route_decide');
    expect(properties['routeFacts']).toBeUndefined();

    const routeDecideDescription = buildRouteDecideTool().description;
    expect(routeDecideDescription).toContain('route: { routeId, phaseId }');
    expect(routeDecideDescription).toContain('ptah_agent_spawn');
  });
});

describe('AgentSpawnArgsSchema — route', () => {
  it('accepts route with routeId and phaseId and carries it through JSON', () => {
    const route = {
      routeId: '11111111-1111-4111-8111-111111111111',
      phaseId: 'B9',
    };
    const parsed = AgentSpawnArgsSchema.safeParse({ task: 't', route });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.route).toEqual(route);
    expect(
      AgentSpawnArgsSchema.parse(
        JSON.parse(JSON.stringify(parsed.success ? parsed.data : {})),
      ).route,
    ).toEqual(route);
  });

  it('leaves route undefined when omitted', () => {
    const parsed = AgentSpawnArgsSchema.safeParse({ task: 't' });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.route).toBeUndefined();
  });

  it('bounds routeId to 1..MAX_ROUTE_ID_LENGTH and phaseId to 1..MAX_ROUTE_PHASE_ID_LENGTH', () => {
    expect(MAX_ROUTE_ID_LENGTH).toBe(64);
    expect(MAX_ROUTE_PHASE_ID_LENGTH).toBe(64);
    expect(
      AgentSpawnArgsSchema.safeParse({
        task: 't',
        route: {
          routeId: 'r'.repeat(MAX_ROUTE_ID_LENGTH),
          phaseId: 'p'.repeat(MAX_ROUTE_PHASE_ID_LENGTH),
        },
      }).success,
    ).toBe(true);
    expect(
      AgentSpawnArgsSchema.safeParse({
        task: 't',
        route: {
          routeId: 'r'.repeat(MAX_ROUTE_ID_LENGTH + 1),
          phaseId: 'p1',
        },
      }).success,
    ).toBe(false);
    expect(
      AgentSpawnArgsSchema.safeParse({
        task: 't',
        route: {
          routeId: 'r1',
          phaseId: 'p'.repeat(MAX_ROUTE_PHASE_ID_LENGTH + 1),
        },
      }).success,
    ).toBe(false);
    expect(
      AgentSpawnArgsSchema.safeParse({
        task: 't',
        route: { routeId: '', phaseId: 'p1' },
      }).success,
    ).toBe(false);
    expect(
      AgentSpawnArgsSchema.safeParse({
        task: 't',
        route: { routeId: 'r1', phaseId: '' },
      }).success,
    ).toBe(false);
  });

  it('rejects missing fields or an extra key inside route', () => {
    expect(
      AgentSpawnArgsSchema.safeParse({
        task: 't',
        route: { routeId: 'r1' },
      }).success,
    ).toBe(false);
    expect(
      AgentSpawnArgsSchema.safeParse({
        task: 't',
        route: { phaseId: 'p1' },
      }).success,
    ).toBe(false);
    expect(
      AgentSpawnArgsSchema.safeParse({
        task: 't',
        route: { routeId: 'r1', phaseId: 'p1', laneId: 'codex' },
      }).success,
    ).toBe(false);
  });

  it('rejects caller-set routeFacts', () => {
    expect(
      AgentSpawnArgsSchema.safeParse({
        task: 't',
        route: { routeId: 'r1', phaseId: 'p1' },
        routeFacts: {
          routeId: 'r1',
          phaseId: 'p1',
          laneId: 'codex',
          model: 'gpt-5',
          effort: 'high',
          source: 'ranking',
          decisionModel: null,
          proposalConfidence: null,
        },
      }).success,
    ).toBe(false);
  });
});

describe('pinReason', () => {
  it('trims the reason and accepts 1–500 characters', () => {
    expect(AgentSpawnArgsSchema.parse({ task: 'work', pinReason: '  x  ' }).pinReason).toBe('x');
    expect(AgentSpawnArgsSchema.safeParse({ task: 'work', pinReason: 'x'.repeat(500) }).success).toBe(true);
  });

  it.each(['', '   ', 'x'.repeat(501)])('rejects a reason outside the trimmed bounds', (pinReason) => {
    expect(AgentSpawnArgsSchema.safeParse({ task: 'work', pinReason }).success).toBe(false);
  });

  it.each(['routeFacts', 'pinOverride'])('rejects the host-only %s field', (key) => {
    expect(AgentSpawnArgsSchema.safeParse({ task: 'work', [key]: true }).success).toBe(false);
  });
});

/** Native Gemini connection on spawn (#1732 G5c, D-12: one credential per id, no fallback). */
describe('AgentSpawnArgsSchema — nativeConnectionId', () => {
  const SENTINEL = 'sentinel-not-a-key-0000';

  function issueMessages(args: Record<string, unknown>): string[] {
    const parsed = AgentSpawnArgsSchema.safeParse({ task: 't', ...args });
    return parsed.success ? [] : parsed.error.issues.map((i) => i.message);
  }

  it('is optional, so existing callers are unchanged', () => {
    expect(issueMessages({ cli: 'antigravity' })).toEqual([]);
    expect(issueMessages({ cli: 'codex' })).toEqual([]);
  });

  it.each(['antigravity-cli', 'gemini-api'])('accepts %s on an explicit antigravity lane', (id) => {
    expect(issueMessages({ cli: 'antigravity', nativeConnectionId: id })).toEqual([]);
  });

  it.each([
    ['a codex lane', { cli: 'codex' }],
    ['an auto-detected lane', {}],
    ['a Ptah CLI lane', { cli: 'antigravity', ptahCliId: 'agent-1' }],
  ])('refuses gemini-api on %s', (_label, args) => {
    expect(issueMessages({ ...args, nativeConnectionId: 'gemini-api' }).length).toBeGreaterThan(0);
  });

  it.each(['codex-api', 'openai-codex', 'anthropic', SENTINEL])('refuses the id %s and never echoes it', (id) => {
    const messages = issueMessages({ cli: 'antigravity', nativeConnectionId: id });
    expect(messages.length).toBeGreaterThan(0);
    expect(agentSpawnConnectionRefusal({ cli: 'antigravity', nativeConnectionId: SENTINEL })).not.toContain(SENTINEL);
    for (const message of messages) expect(message).not.toContain(SENTINEL);
  });

  it.each(['env', 'apiKey', 'GEMINI_API_KEY'])('rejects the credential override %s', (key) => {
    const value = key === 'env' ? { GEMINI_API_KEY: SENTINEL } : SENTINEL;
    expect(
      AgentSpawnArgsSchema.safeParse({ task: 't', cli: 'antigravity', nativeConnectionId: 'gemini-api', [key]: value }).success,
    ).toBe(false);
  });

  it('advertises the field in the spawn tool with the same ids', () => {
    const properties = buildAgentSpawnTool().inputSchema.properties as Record<string, { type?: string; description?: string }>;
    const property = properties['nativeConnectionId'];
    expect(property?.type).toBe('string');
    expect(property?.description).toContain('antigravity-cli');
    expect(property?.description).toContain('gemini-api');
    expect(property?.description).toContain('Antigravity (subscription)');
    expect(property?.description).toContain('Antigravity (API)');
  });
});

describe('AgentSpawnArgsSchema pinReason and routingContext (PR4 A1/A4)', () => {
  it('accepts trimmed pinReason up to 500 chars and rejects whitespace-only or 501 chars', () => {
    const ok = AgentSpawnArgsSchema.safeParse({
      task: 'work',
      cli: 'codex',
      pinReason: '  user: explicitly requested this lane  ',
    });
    expect(ok.success).toBe(true);
    if (ok.success) expect(ok.data.pinReason).toBe('user: explicitly requested this lane');
    expect(AgentSpawnArgsSchema.safeParse({ task: 'work', cli: 'codex', pinReason: 'a'.repeat(500) }).success).toBe(true);
    expect(AgentSpawnArgsSchema.safeParse({ task: 'work', cli: 'codex', pinReason: '   ' }).success).toBe(false);
    expect(AgentSpawnArgsSchema.safeParse({ task: 'work', cli: 'codex', pinReason: 'a'.repeat(501) }).success).toBe(false);
  });

  it('validates routingContext strictly without a competing kind field or forged facts', () => {
    const ok = AgentSpawnArgsSchema.safeParse({
      task: 'work',
      taskKind: 'review',
      routingContext: { taskType: 'BUGFIX', depth: 'Full', phaseId: 'rev-1', shape: 'review' },
    });
    expect(ok.success).toBe(true);
    expect(AgentSpawnArgsSchema.safeParse({
      task: 'work',
      routingContext: { kind: 'implement' },
    }).success).toBe(false);
    expect(AgentSpawnArgsSchema.safeParse({
      task: 'work',
      routeFacts: { routeId: 'forged' },
    }).success).toBe(false);
  });
});
