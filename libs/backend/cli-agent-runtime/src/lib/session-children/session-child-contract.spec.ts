import { renderLaneCompletionContract } from '../cli-agents/lane-reporting-contract';
import {
  composeSessionChildPrompt,
  renderSessionChildContract,
  type SessionChildContractInput,
} from './session-child-contract';

const BASE: SessionChildContractInput = {
  parentLabel: 'orchestrator (11111111-2222-4333-8444-555555555555)',
  label: 'parser fix',
  branch: 'feat/parser-fix',
  worktreePath: '/repo/.claude-worktrees/feat-parser-fix-0123456789ab',
  bashAllowlist: ['git status', 'npx nx'],
  denyWindowMs: 60_000,
  taskFolder:
    '/repo/.claude-worktrees/feat-parser-fix-0123456789ab/.ptah/specs/TASK_2026_001',
  deliverables: [
    '/repo/.claude-worktrees/feat-parser-fix-0123456789ab/.ptah/specs/TASK_2026_001/report.md',
  ],
};

describe('renderSessionChildContract', () => {
  it('renders the full contract (snapshot)', () => {
    expect(renderSessionChildContract(BASE)).toMatchInlineSnapshot(`
      "<ptah-session-contract>
      You are child session "parser fix", started by the parent session orchestrator (11111111-2222-4333-8444-555555555555) with ptah_session_start.
      You work on branch feat/parser-fix in the git worktree /repo/.claude-worktrees/feat-parser-fix-0123456789ab. Stay inside that worktree.
      You run unattended in your tab but users may type there. You can enter plan mode. AskUserQuestion and plan approval (ExitPlanMode) await user replies under your name in the parent tab. With no live parent, AskUserQuestion is refused. Decide, note your assumption and continue.
      MCP server \`ptah\` provides ptah_agent_report, ptah_agent_list, ptah_agent_spawn and ptah_agent_message. At ask or auto-edit, ptah_agent_message needs approval: give each lane a complete brief at the start. Use exact listed names (bare or prefixed). For deferred tools, search \`ptah\` and call there with the returned identifier. Never guess prefixes.
      Send progress, decisions and blockers to the parent via ptah_agent_report. Use \`final: true\` for a closing report so it joins the settle signal; blockers and questions without it go at once. If \`ptah\` is missing or an offline parent causes refusal, include the full report in this turn’s final message and continue the task.
      Child sessions cannot start sessions (ptah_session_start is refused).
      For initial and later parent fixes, delegate edits to a permitted lane with write paths, read ranges and a focused verify command unless one bounded edit is allowed.
      Runtime and usage budget warnings are advice. Finish your current task or milestone. If the whole task is complete, report the result and stay idle. If substantial work remains after the milestone, write HANDOFF.md and call ptah_session_handoff at that boundary. A successor session then continues the task in the same worktree.
      Bash commands that start with one of \`git status\`, \`npx nx\` run without asking. Any other command waits for approval in your tab and is denied after 1 minute; prefer the allowed commands.
      Commit your work on this branch only. Never merge, rebase onto, or push another branch, and never remove the worktree: the user owns merge, PR and worktree cleanup.
      Your permission mode limits file and command rights, but it is not a sandbox. An allowed command such as \`npm run\`, \`npx nx\`, \`npm test\`, \`npx jest\` or a git hook runs project code, and you can write that code. Do not use it to go beyond your limits. Lanes you start are limited the same way.
      Task folder: /repo/.claude-worktrees/feat-parser-fix-0123456789ab/.ptah/specs/TASK_2026_001
      Write every one of these deliverables before you go idle; the parent is told which are missing, empty, or not written by you:
      - /repo/.claude-worktrees/feat-parser-fix-0123456789ab/.ptah/specs/TASK_2026_001/report.md
      </ptah-session-contract>"
    `);
  });

  it('states that a limited level is not a sandbox', () => {
    for (const permissionLevel of [undefined, 'ask', 'auto-edit', 'plan']) {
      const text = renderSessionChildContract({
        ...BASE,
        ...(permissionLevel ? { permissionLevel } : {}),
      });
      expect(text).toContain('it is not a sandbox');
      expect(text).toContain('runs project code, and you can write that code');
      expect(text).toContain('At ask or auto-edit, ptah_agent_message');
    }
  });

  it('gives a yolo child no limit wording', () => {
    const text = renderSessionChildContract({
      ...BASE,
      permissionLevel: 'yolo',
    });
    expect(text).not.toContain('not a sandbox');
    expect(text).not.toContain('At ask or auto-edit');
  });

  it('tells the child to use final: true for a closing report and leave it off for blockers/questions', () => {
    const text = renderSessionChildContract(BASE);
    expect(text).toContain(
      'Use `final: true` for a closing report so it joins the settle signal; blockers and questions without it go at once.',
    );
  });

  it('tells the child to repeat refused-report content in its final message', () => {
    expect(renderSessionChildContract(BASE)).toMatch(
      /offline parent causes refusal, include the full report in this turn’s final message/,
    );
  });

  it('requires a handoff after a runtime or usage warning', () => {
    const text = renderSessionChildContract(BASE);
    expect(text).toContain('write HANDOFF.md and call ptah_session_handoff');
    expect(text).toContain('Finish your current task or milestone.');
    expect(text).toContain('If substantial work remains after the milestone');
  });

  it('renders an empty allowlist, a zero window and no deliverables honestly', () => {
    const text = renderSessionChildContract({
      ...BASE,
      bashAllowlist: [],
      denyWindowMs: 0,
      taskFolder: undefined,
      deliverables: [],
    });
    expect(text).toContain('(none: every Bash command needs approval)');
    expect(text).toContain('denied after no wait (denied at once)');
    expect(text).toContain('No deliverables were declared');
    expect(text).not.toContain('Task folder:');
  });

  it('renders a sub-minute window in seconds', () => {
    expect(
      renderSessionChildContract({ ...BASE, denyWindowMs: 45_500 }),
    ).toContain('denied after 46 seconds');
  });

  it('is a separate text from the lane completion contract (no process-exit wording)', () => {
    const lane = renderLaneCompletionContract({
      deliverables: ['report.md'],
    });
    const session = renderSessionChildContract(BASE);
    expect(lane).toContain('## Before you exit');
    expect(session).not.toContain('Before you exit');
  });
});

describe('composeSessionChildPrompt', () => {
  it('puts the contract before a plain task', () => {
    expect(composeSessionChildPrompt('CONTRACT', '  Fix the parser ')).toBe(
      'CONTRACT\n\nFix the parser',
    );
  });

  it('keeps a slash-command task first so the SDK expands it', () => {
    expect(
      composeSessionChildPrompt('CONTRACT', '/orchestrate TASK_2026_001'),
    ).toBe('/orchestrate TASK_2026_001\n\nCONTRACT');
  });
});
