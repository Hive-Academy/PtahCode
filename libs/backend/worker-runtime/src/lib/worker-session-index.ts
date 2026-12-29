import type { Session, WorkerGrant } from '@ptah-extension/worker-protocol';

/** Only scan granted workspaces. A remembered live binding can precede disk discovery. */
export class WorkerSessionIndex {
  private readonly remembered = new Map<string, Set<string>>();
  private readonly listed = new Map<string, Set<string>>();

  constructor(
    private readonly list: (workspaceId: string) => Promise<readonly string[]>,
  ) {}

  async workspaceOf(
    sessionId: string,
    grant: WorkerGrant,
  ): Promise<string | undefined> {
    await this.refresh(grant);
    const matches = [...new Set(grant.workspaceIds)].filter((workspaceId) =>
      this.contains(workspaceId, sessionId),
    );
    return matches.length === 1 ? matches[0] : undefined;
  }

  async includes(session: Session, grant: WorkerGrant): Promise<boolean> {
    if (!grant.workspaceIds.includes(session.workspaceId)) return false;
    await this.refresh({ ...grant, workspaceIds: [session.workspaceId] });
    return this.contains(session.workspaceId, session.sessionId);
  }

  private contains(workspaceId: string, sessionId: string): boolean {
    return !!(
      this.remembered.get(workspaceId)?.has(sessionId) ||
      this.listed.get(workspaceId)?.has(sessionId)
    );
  }

  async refresh(grant: WorkerGrant): Promise<void> {
    for (const workspaceId of new Set(grant.workspaceIds)) {
      this.listed.set(workspaceId, new Set(await this.list(workspaceId)));
    }
  }

  remember(sessionId: string, workspaceId: string): void {
    const ids = this.remembered.get(workspaceId) ?? new Set<string>();
    ids.add(sessionId);
    this.remembered.set(workspaceId, ids);
  }
}
