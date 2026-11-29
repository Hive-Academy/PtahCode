/**
 * KimiAcpProfile — the vendor data the ACP runner needs to drive Moonshot
 * AI's official Kimi Code CLI in Agent Client Protocol mode (`kimi acp`),
 * TASK_2026_2350.
 *
 * Unlike `grokAcpProfile` and `antigravityAcpProfile`, this profile was
 * mostly written from Kimi Code CLI's public documentation (no recorded
 * fixtures the way `grok-acp-profile.ts` has). One live `kimi acp` capture
 * during TASK_2026_2350_e21a did confirm `kimi acp --help` takes no
 * approval-bypass flag, and that `session/new` advertises
 * `modes.availableModes` (`default`, `plan`, `auto`, `yolo`) — the standard
 * ACP mode mechanism the runtime drives generically through `session/
 * set_mode`, so `KimiCliAdapter.capabilities()` marks `plan`/`auto-edit`/
 * `yolo` supported with no profile-level code needed here. It stays
 * deliberately minimal everywhere else:
 * - `buildSpawn` passes only `acp` (the CLI's documented ACP entry point).
 * - No `sessionConfig` (model / effort `session/set_config_option` ids) and
 *   no usage/notification `extensions`: Kimi's ACP notification shapes
 *   beyond the mode list are undocumented, and a wrong guess here is worse
 *   than reporting nothing.
 * - Kimi manages its own login (`kimi login`, run by the user in a
 *   terminal); this profile reads no credential file.
 *
 * A follow-up phase with a live `kimi` binary should replace this comment
 * (and backfill `sessionConfig`/`extensions`/`describeError`) once probed
 * further, the same way `grok-acp-profile.ts` documents measured fixtures.
 */
import type { McpServer } from '@agentclientprotocol/sdk';
import { toAcpMcpServer } from '../acp-mcp-servers';
import type {
  AcpSessionOptions,
  AcpSpawnSpec,
  AcpVendorProfile,
} from '../acp-vendor-profile';

const KIMI_ARGS: readonly string[] = ['acp'];
const SIGN_IN_HINT = 'run `kimi login`';

export const kimiAcpProfile: AcpVendorProfile = {
  vendor: 'kimi',
  displayName: 'Kimi Code',
  signInHint: SIGN_IN_HINT,

  buildSpawn(_options: AcpSessionOptions): AcpSpawnSpec {
    return { args: KIMI_ARGS };
  },

  /**
   * The caller builds the attachments (Ptah's scoped URL plus the lane's
   * bearer, and any user server); Kimi takes each as the matching ACP
   * entry, names kept, same as every other ACP profile in this runtime.
   */
  buildMcpServers(options: AcpSessionOptions): readonly McpServer[] {
    return (options.mcp ?? []).map((attachment) => toAcpMcpServer(attachment));
  },
};
