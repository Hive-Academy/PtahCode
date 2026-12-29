import {
  isCronWriteDenied,
  isDesktopControlDenied,
  isSpaceToolDenied,
  isToolPermitted,
  MCP_LEGACY_UNTOKENED_READ_ONLY,
  nativeToolKind,
  toolClass,
} from './mcp-caller-policy';
import { DESKTOP_TOOL_NAMES } from './desktop-tools';
import { BOT_DRAFT_TOOL_NAMES } from './bot-draft-tools';

describe('mcp caller policy', () => {
  it.each(['ptah_space_get_state', 'ptah_space_navigate'])(
    'limits %s to the authenticated chat routing identity',
    (name) => {
      const session = {
        kind: 'session',
        sessionId: 'routing',
        capability: 'privileged',
      } as const;
      expect(isSpaceToolDenied(name, session, 'routing')).toBe(false);
      expect(isSpaceToolDenied(name, session, 'other')).toBe(true);
      expect(isSpaceToolDenied(name, session, undefined)).toBe(true);
      const callers = [
        undefined,
        { ...session, capability: 'read-only' },
        { kind: 'agent', agentId: 'lane', capability: 'privileged' },
        { kind: 'internal-query', capability: 'privileged' },
        { kind: 'workspace', capability: 'privileged' },
      ] as const;
      for (const caller of callers)
        expect(isSpaceToolDenied(name, caller, 'routing')).toBe(true);
    },
  );
  // TASK_2026_2498: the grace period for untokened HTTP callers is over.
  it('requires a token from every HTTP caller', () => {
    expect(MCP_LEGACY_UNTOKENED_READ_ONLY).toBe(false);
  });

  // TASK_2026_2498: `ptah_json_validate` overwrites the file it is given
  // (`json-namespace.builder.ts`), so a read-only caller must not reach it.
  it('classifies ptah_json_validate as a file mutation, not a read', () => {
    expect(toolClass('ptah_json_validate')).toBe('file-mutation');
    expect(isToolPermitted('ptah_json_validate', 'read-only')).toBe(false);
    expect(isToolPermitted('ptah_json_validate', 'lane-report')).toBe(false);
    expect(isToolPermitted('ptah_json_validate', 'privileged')).toBe(true);
  });

  // TASK_2026_2498: both search tools send an outbound request carrying a
  // string the caller chose, the reach that already made ptah_web_search
  // `network`.
  it('classifies the harness search tools as network', () => {
    for (const name of [
      'ptah_web_search',
      'ptah_harness_search_skills',
      'ptah_harness_search_mcp_registry',
    ]) {
      expect(toolClass(name)).toBe('network');
      expect(isToolPermitted(name, 'read-only')).toBe(false);
      expect(isToolPermitted(name, 'lane-report')).toBe(false);
      expect(isToolPermitted(name, 'privileged')).toBe(true);
    }
    // The local listing stays a read.
    expect(toolClass('ptah_harness_list_installed_mcp')).toBe('read');
  });

  it('classifies read tools, execute_code, browsers, and unknown names', () => {
    expect(toolClass('ptah_workspace_analyze')).toBe('read');
    expect(toolClass('ptah_task_check')).toBe('read');
    expect(toolClass('ptah_surface_get_state')).toBe('read');
    expect(toolClass('execute_code')).toBe('execute-code');
    expect(toolClass('approval_prompt')).toBe('approval');
    expect(toolClass('ptah_task_create')).toBe('task-git-mutation');
    expect(toolClass('ptah_web_search')).toBe('network');
    expect(toolClass('ptah_browser_status')).toBe('browser-control');
    expect(toolClass('ptah_browser_navigate')).toBe('browser-control');
    expect(toolClass('ptah_not_a_real_tool')).toBe('agent-control');
    expect(toolClass('ptah_agent_message_control')).toBe('agent-control');
    expect(toolClass('ptah_agent_message_ack')).toBe('agent-control');
    expect(toolClass('ptah_session_close')).toBe('agent-control');
    expect(toolClass('ptah_session_clear_finished')).toBe('agent-control');
  });

  it('keeps ptah_lane_usage privileged only (TASK_2026_2405 U12)', () => {
    expect(toolClass('ptah_lane_usage')).toBe('agent-control');
    expect(isToolPermitted('ptah_lane_usage', 'read-only')).toBe(false);
    expect(isToolPermitted('ptah_lane_usage', 'lane-report')).toBe(false);
    expect(isToolPermitted('ptah_lane_usage', 'privileged')).toBe(true);
  });

  it('permits only the read class for read-only callers', () => {
    expect(isToolPermitted('ptah_task_get', 'read-only')).toBe(true);
    expect(isToolPermitted('execute_code', 'read-only')).toBe(false);
    expect(isToolPermitted('ptah_task_create', 'read-only')).toBe(false);
    expect(isToolPermitted('ptah_browser_status', 'read-only')).toBe(false);
    expect(isToolPermitted('ptah_not_a_real_tool', 'read-only')).toBe(false);
  });

  it('permits lane reports and read tools without privileged access', () => {
    expect(isToolPermitted('ptah_workspace_analyze', 'lane-report')).toBe(true);
    expect(isToolPermitted('ptah_agent_report', 'lane-report')).toBe(true);
    expect(isToolPermitted('ptah_agent_message_status', 'lane-report')).toBe(
      true,
    );
    expect(isToolPermitted('ptah_agent_message_ack', 'lane-report')).toBe(true);
    for (const name of [
      'ptah_agent_spawn',
      'ptah_agent_message',
      'ptah_agent_message_control',
      'ptah_agent_stop',
      'ptah_task_create',
      'ptah_browser_status',
      'approval_prompt',
      'execute_code',
    ]) {
      expect(isToolPermitted(name, 'lane-report')).toBe(false);
    }
  });

  it('permits every class for a privileged caller', () => {
    expect(isToolPermitted('execute_code', 'privileged')).toBe(true);
    expect(isToolPermitted('ptah_task_create', 'privileged')).toBe(true);
    expect(isToolPermitted('ptah_not_a_real_tool', 'privileged')).toBe(true);
    expect(isToolPermitted('ptah_agent_message_ack', 'privileged')).toBe(true);
    expect(isToolPermitted('ptah_agent_message_control', 'privileged')).toBe(
      true,
    );
  });

  it('keeps the message write tools away from read-only callers', () => {
    for (const name of [
      'ptah_agent_message',
      'ptah_agent_message_control',
      'ptah_agent_message_ack',
    ])
      expect(isToolPermitted(name, 'read-only')).toBe(false);
  });
  describe('cron write tools', () => {
    const writes = [
      'ptah_cron_create',
      'ptah_cron_update',
      'ptah_cron_toggle',
      'ptah_cron_delete',
      'ptah_cron_run_now',
    ];

    it('allows them only for a credential that proves user approval', () => {
      for (const name of writes) {
        expect(
          isCronWriteDenied(name, {
            kind: 'session',
            sessionId: 's',
            capability: 'privileged',
            cronWriteApproval: true,
          }),
        ).toBe(false);
      }
    });

    it('denies them for every other caller, whatever its capability', () => {
      const callers = [
        undefined,
        { kind: 'session', sessionId: 's', capability: 'privileged' },
        { kind: 'agent', agentId: 'a', capability: 'privileged' },
        { kind: 'internal-query', capability: 'privileged' },
        { kind: 'workspace', capability: 'privileged' },
      ] as const;
      for (const name of writes) {
        for (const binding of callers) {
          expect(isCronWriteDenied(name, binding)).toBe(true);
        }
      }
    });

    it('does not gate the cron read tools or other tools', () => {
      for (const name of [
        'ptah_cron_list',
        'ptah_cron_get',
        'ptah_cron_runs',
        'ptah_cron_next_fire',
        'ptah_task_create',
      ]) {
        expect(isCronWriteDenied(name, undefined)).toBe(false);
      }
    });
  });

  it('puts every gateway name in class gateway, privileged only', () => {
    expect(toolClass('zernio__create_post', 'gateway')).toBe('gateway');
    // A host-origin name keeps its own class even when the shape matches.
    expect(toolClass('ptah_workspace_analyze', 'host')).toBe('read');
    expect(
      isToolPermitted('zernio__create_post', 'privileged', 'gateway'),
    ).toBe(true);
    for (const capability of ['read-only', 'lane-report'] as const) {
      expect(
        isToolPermitted('zernio__create_post', capability, 'gateway'),
      ).toBe(false);
      // A read-class name served by the gateway is still a gateway tool.
      expect(
        isToolPermitted('ptah_workspace_analyze', capability, 'gateway'),
      ).toBe(false);
    }
  });

  describe('desktop control tools', () => {
    it('classifies all ten desktop tools as desktop-control and leaves nativeToolKind undefined', () => {
      for (const name of DESKTOP_TOOL_NAMES) {
        expect(toolClass(name)).toBe('desktop-control');
        expect(nativeToolKind(name)).toBeUndefined();
        expect(isToolPermitted(name, 'read-only')).toBe(false);
        expect(isToolPermitted(name, 'lane-report')).toBe(false);
        expect(isToolPermitted(name, 'privileged')).toBe(true);
      }
    });

    it('permits desktop tools only for a privileged session binding with non-blank sessionId and desktopControl=true', () => {
      const authorized = {
        kind: 'session',
        sessionId: 'tab-1',
        capability: 'privileged',
        desktopControl: true,
      } as const;
      const denied = [
        undefined,
        { kind: 'session', sessionId: 'tab-1', capability: 'privileged' },
        {
          kind: 'session',
          sessionId: 'tab-1',
          capability: 'privileged',
          desktopControl: false,
        },
        {
          kind: 'session',
          sessionId: '   ',
          capability: 'privileged',
          desktopControl: true,
        },
        {
          kind: 'session',
          sessionId: 'tab-1',
          capability: 'read-only',
          desktopControl: true,
        },
        {
          kind: 'session',
          sessionId: 'tab-1',
          capability: 'lane-report',
          desktopControl: true,
        },
        {
          kind: 'agent',
          agentId: 'lane-1',
          capability: 'privileged',
          desktopControl: true,
        },
        {
          kind: 'internal-query',
          capability: 'privileged',
          desktopControl: true,
        },
        { kind: 'workspace', capability: 'privileged', desktopControl: true },
      ] as const;

      for (const name of DESKTOP_TOOL_NAMES) {
        expect(isDesktopControlDenied(name, authorized)).toBe(false);
        for (const binding of denied) {
          expect(isDesktopControlDenied(name, binding)).toBe(true);
        }
      }
      expect(isDesktopControlDenied('ptah_workspace_analyze', undefined)).toBe(
        false,
      );
    });
  });

  describe('bot draft tools', () => {
    it('classifies all five ptah_bot_* tools as BOT_DRAFT_TOOLS and permits only privileged callers', () => {
      for (const name of BOT_DRAFT_TOOL_NAMES) {
        expect(toolClass(name)).toBe('BOT_DRAFT_TOOLS');
        expect(nativeToolKind(name)).toBeUndefined();
        expect(isToolPermitted(name, 'read-only')).toBe(false);
        expect(isToolPermitted(name, 'lane-report')).toBe(false);
        expect(isToolPermitted(name, 'privileged')).toBe(true);
      }
    });
  });
});
