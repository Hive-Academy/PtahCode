import { resolveCodexNativeBinaryPath } from '@ptah-extension/agent-sdk';
import {
  CodexSelectionSnapshot,
  createNodeCodexExecutableProbes,
  type CodexExecutableSelection,
  type CodexSelection,
  type CodexSelectionSnapshotPort,
} from '@ptah-extension/codex-runtime';

export type CodexLaneBinary = CodexExecutableSelection & {
  /** Selection captured for this lane open, including its one-shot bundled fallback. */
  readonly selection?: CodexSelection;
};

export interface CodexLaneBinaryProbe {
  /**
   * The executable to run now. It takes no path from an earlier detection: a
   * Codex self-update moves the binary while the app is open.
   */
  resolve(): Promise<CodexLaneBinary | undefined>;
}

/** Select a supported native executable afresh for each detection or lane open. */
export class NativeCodexLaneBinaryProbe implements CodexLaneBinaryProbe {
  constructor(
    private readonly snapshot: CodexSelectionSnapshotPort = new CodexSelectionSnapshot(
      createNodeCodexExecutableProbes(async () =>
        resolveCodexNativeBinaryPath(),
      ),
    ),
  ) {}

  async resolve(): Promise<CodexLaneBinary> {
    const selection = await this.snapshot.selectForOpen();
    return { ...selection.selected, selection };
  }
}
