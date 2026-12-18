/**
 * Guards on the core prompt string and its shared substitution section.
 *
 * The core is paid for on every request that assembles it, and a prompt has no
 * compiler: the only thing that stops it growing back is a measurement that
 * fails. See `.ptah/specs/TASK_PROMPT_EFFICIENCY/audit.md`.
 */
import {
  PTAH_CORE_SYSTEM_PROMPT,
  PTAH_CORE_SYSTEM_PROMPT_TOKENS,
  PTAH_MCP_SUBSTITUTION_SECTION,
} from './ptah-core-prompt';

describe('PTAH_CORE_SYSTEM_PROMPT', () => {
  it('requires plan approval for Full-depth work when orchestration is unavailable', () => {
    expect(PTAH_CORE_SYSTEM_PROMPT).toMatch(
      /If the orchestration skill is unavailable, present a plan for Full-depth work \(new features, unclear scope, or 5\+ files\) and wait for user approval before implementing\./,
    );
  });

  it('stays within the measured token budget plus one percent', () => {
    expect(PTAH_CORE_SYSTEM_PROMPT.length).toBeLessThanOrEqual(8800);
    expect(PTAH_CORE_SYSTEM_PROMPT_TOKENS).toBeLessThanOrEqual(2200);
  });

  it('requires all three conditions and filters subagent questions', () => {
    expect(PTAH_CORE_SYSTEM_PROMPT).toContain('Ask only if all three hold');
    expect(PTAH_CORE_SYSTEM_PROMPT).toContain('materially changes the outcome');
    expect(PTAH_CORE_SYSTEM_PROMPT).toContain('cannot resolve it');
    expect(PTAH_CORE_SYSTEM_PROMPT).toContain('costly to undo');
    expect(PTAH_CORE_SYSTEM_PROMPT).toContain(
      'Bundle questions in at most one AskUserQuestion call per task (2–4 structured options, never plain-text lists)',
    );
    expect(PTAH_CORE_SYSTEM_PROMPT).toContain(
      'Subagents cannot call it. They return questions to you for filtering first.',
    );
  });

  it('carries the MCP substitution section exactly once', () => {
    expect(PTAH_CORE_SYSTEM_PROMPT).toContain(PTAH_MCP_SUBSTITUTION_SECTION);
    expect(
      PTAH_CORE_SYSTEM_PROMPT.split('| Instead of... | CALL THIS TOOL | Why |'),
    ).toHaveLength(2);
  });

  it('keeps the efficiency rules that were already in place', () => {
    // Each of these is load-bearing per audit §4 — a trim must not drop them.
    expect(PTAH_CORE_SYSTEM_PROMPT).toContain('ptah_ast_analyze');
    expect(PTAH_CORE_SYSTEM_PROMPT).toContain(
      'call once after edits, not on every step',
    );
    expect(PTAH_CORE_SYSTEM_PROMPT).toContain(
      'at most one AskUserQuestion call per task',
    );
  });

  it('teaches the push signal instead of a polling loop', () => {
    // `agent_wait` also catches `ptah_agent_wait` as a substring.
    expect(PTAH_CORE_SYSTEM_PROMPT).not.toContain('agent_wait');
    expect(PTAH_CORE_SYSTEM_PROMPT).toContain('never use shell sleep/poll loops');
    expect(PTAH_CORE_SYSTEM_PROMPT).toContain('<agent-lane-completed>');
    expect(PTAH_CORE_SYSTEM_PROMPT).toContain('status is `starting`');
    expect(PTAH_CORE_SYSTEM_PROMPT).toContain('`idempotencyKey` replays that lane');
    expect(PTAH_CORE_SYSTEM_PROMPT).not.toContain('poll until complete');
    expect(PTAH_CORE_SYSTEM_PROMPT).toContain('at most 5 status checks');
    expect(PTAH_CORE_SYSTEM_PROMPT).toContain('pending until parent activity');
    expect(PTAH_CORE_SYSTEM_PROMPT).toContain('accepted is not settled');
  });

  it('keeps CLI delegation and routing guidance', () => {
    expect(PTAH_CORE_SYSTEM_PROMPT).toContain(
      'Follow the `orchestration` skill BEFORE writing code',
    );
    expect(PTAH_CORE_SYSTEM_PROMPT).not.toContain('VS Code Extension');
    expect(PTAH_CORE_SYSTEM_PROMPT).toContain(
      'When 2+ independent subtasks exist, prefer running at least one as a CLI lane in parallel.',
    );
    expect(PTAH_CORE_SYSTEM_PROMPT).toContain(
      'When a `Routing:` system reminder is present, follow its taskType, depth and executor suggestions unless the user says otherwise.',
    );
    expect(PTAH_CORE_SYSTEM_PROMPT).toContain(
      'For availability, call `ptah_agent_list` and never rank the results yourself. Use the matching current phase route or call `ptah_route_decide` with real phases. For one-off work omit lane selectors and pass phase context. Supply pinReason for an intentional pin, including an explicit user request.',
    );
  });

  it('states the token-economy rules', () => {
    expect(PTAH_CORE_SYSTEM_PROMPT).toContain('### Token economy');
    expect(PTAH_CORE_SYSTEM_PROMPT).toContain(
      "workspace's CLAUDE.md or project instructions",
    );
    expect(PTAH_CORE_SYSTEM_PROMPT).toContain('Never a wait/status loop');
  });

  it('defers verification and commit authorization without command contradictions', () => {
    expect(PTAH_CORE_SYSTEM_PROMPT).toContain(
      "workspace's CLAUDE.md or project instructions",
    );
    expect(PTAH_CORE_SYSTEM_PROMPT).toContain(
      "workspace's own instructions (CLAUDE.md, project rules)",
    );
    expect(PTAH_CORE_SYSTEM_PROMPT).not.toContain('nx test');
    expect(PTAH_CORE_SYSTEM_PROMPT).not.toContain('nx affected');
    expect(PTAH_CORE_SYSTEM_PROMPT).not.toContain(
      'Only commit when explicitly asked',
    );
  });
});
