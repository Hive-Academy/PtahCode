import { inject, injectable } from 'tsyringe';
import {
  subagentRunId,
  type SkillTelemetrySeam,
  type SubagentRunTelemetry,
} from '@ptah-extension/lane-outcomes';

import {
  SkillInvocationEventStore,
  type SubagentRunRow,
} from '../skill-invocation-event.store';
import { SessionVerdictStore } from '../archaeology/session-verdict.store';

/** Taken from the one shared helper so this adapter cannot drift from the recorder. */
const SUBAGENT_RUN_PREFIX = subagentRunId('');

const UNMATCHED: SubagentRunTelemetry = {
  match: 'unmatched',
  inputTokens: null,
  outputTokens: null,
  costUsd: null,
  durationMs: null,
  taskId: null,
  isError: null,
  specVerdictSource: null,
};

@injectable()
export class SkillTelemetrySeamAdapter implements SkillTelemetrySeam {
  constructor(
    @inject(SkillInvocationEventStore)
    private readonly events: Pick<
      SkillInvocationEventStore,
      'findSubagentRuns' | 'listSkillsForScopes'
    >,
    @inject(SessionVerdictStore)
    private readonly verdicts: Pick<SessionVerdictStore, 'evidenceClassForSessions'>,
  ) {}

  async subagentRuns(
    runIds: readonly string[],
  ): Promise<ReadonlyMap<string, SubagentRunTelemetry>> {
    const result = new Map<string, SubagentRunTelemetry>();
    if (runIds.length === 0) return result;
    const ids = [...new Set(runIds)];
    // An event stored before TASK_2026_2554 carries the BARE agent id, and one
    // stored after it carries the shared lane form. Old rows are never rewritten,
    // so probe both spellings and map whatever comes back to the id the caller
    // asked for. Probing the bare form alone lost the telemetry of every run
    // recorded after the write site was fixed.
    const canonicalFor = new Map<string, string>();
    const probes: string[] = [];
    for (const id of ids) {
      const bare = id.startsWith(SUBAGENT_RUN_PREFIX)
        ? id.slice(SUBAGENT_RUN_PREFIX.length)
        : id;
      for (const probe of [bare, subagentRunId(bare)]) {
        if (canonicalFor.has(probe)) continue;
        canonicalFor.set(probe, id);
        probes.push(probe);
      }
    }
    const rows = this.events.findSubagentRuns(probes);
    const grouped = new Map<string, SubagentRunRow[]>();
    for (const row of rows) {
      const key = canonicalFor.get(row.run_id) ?? row.run_id;
      grouped.set(key, [...(grouped.get(key) ?? []), row]);
    }
    for (let i = 0; i < ids.length; i++) {
      const matches = grouped.get(ids[i]) ?? [];
      result.set(
        ids[i],
        matches.length === 1
          ? {
              match: 'matched',
              inputTokens: matches[0].input_tokens,
              outputTokens: matches[0].output_tokens,
              costUsd: matches[0].cost_usd,
              durationMs: matches[0].duration_ms,
              taskId: matches[0].task_id,
              isError: matches[0].is_error === 1,
              specVerdictSource: matches[0].verdict_source,
            }
          : {
              ...UNMATCHED,
              match: matches.length > 1 ? 'ambiguous' : 'unmatched',
            },
      );
    }
    return result;
  }

  async skillsLoaded(
    scopes: readonly {
      runId: string;
      sessionId: string;
      fromMs: number;
      toMs: number;
    }[],
  ): Promise<ReadonlyMap<string, readonly string[] | null>> {
    const result = new Map<string, readonly string[] | null>();
    const eligible = scopes.filter(
      (scope) => !scope.runId.startsWith('subagent:'),
    );
    const skills = this.events.listSkillsForScopes(eligible);
    for (const scope of scopes) {
      // Nested subagent Skill hooks do not carry a proven session join (PB-3).
      if (scope.runId.startsWith('subagent:')) {
        result.set(scope.runId, null);
        continue;
      }
      result.set(scope.runId, skills.get(scope.runId) ?? []);
    }
    return result;
  }

  async sessionEvidence(
    sessionIds: readonly string[],
  ): Promise<ReadonlyMap<string, string | null>> {
    const result = new Map<string, string | null>();
    if (sessionIds.length === 0) return result;
    const ids = [...new Set(sessionIds)];
    for (const [
      sessionId,
      evidenceClass,
    ] of this.verdicts.evidenceClassForSessions(ids)) {
      result.set(sessionId, evidenceClass);
    }
    return result;
  }
}
