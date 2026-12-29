import { Injectable, effect, inject, signal } from '@angular/core';
import { ClaudeRpcService } from '@ptah-extension/core';
import { OnboardingWorkspaceStore } from '../shell/onboarding-workspace.store';

export interface FolderRepository {
  readonly path: string;
  /** `owner/name`, when the origin of the folder is on github.com. */
  readonly github: string | null;
  readonly branch: string;
  readonly lastCommit: {
    readonly subject: string;
    readonly time: number;
  } | null;
}

/** `owner/name` of a github.com address in HTTPS or SSH form. */
export function githubNameOf(url: string): string | null {
  const match =
    /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(
      url,
    );
  return match ? `${match[1]}/${match[2]}` : null;
}

/** What Git on this computer knows about the open folder. It starts no request to GitHub. */
@Injectable({ providedIn: 'root' })
export class FolderRepositoryStore {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly workspace = inject(OnboardingWorkspaceStore);
  private readonly loaded = signal<FolderRepository | null>(null);
  private sequence = 0;

  /** Null for a plain folder, and while the folder is not read. */
  public readonly repository = this.loaded.asReadonly();

  public constructor() {
    effect(() => {
      const path = this.workspace.active()?.path;
      const sequence = ++this.sequence;
      this.loaded.set(null);
      if (path) void this.read(path, sequence);
    });
  }

  private async read(path: string, sequence: number): Promise<void> {
    const params = { workspaceRoot: path };
    try {
      const info = await this.rpc.call('git:info', params);
      if (!info.isSuccess() || !info.data?.isGitRepo) return;
      const { branch } = info.data.branch;
      const [remotes, commit] = await Promise.all([
        this.rpc.call('git:remotes', params),
        this.rpc.call('git:lastCommit', params),
      ]);
      if (sequence !== this.sequence) return;
      const origin = remotes.isSuccess()
        ? remotes.data?.remotes.find((remote) => remote.name === 'origin')
        : undefined;
      this.loaded.set({
        path,
        github: origin ? githubNameOf(origin.fetchUrl) : null,
        branch,
        lastCommit:
          commit.isSuccess() && commit.data?.hash
            ? { subject: commit.data.subject, time: commit.data.time }
            : null,
      });
    } catch {
      // degradation-audit: optional-capability - The folder card shows the folder without its Git details.
    }
  }
}
