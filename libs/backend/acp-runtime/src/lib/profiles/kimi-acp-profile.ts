/**
 * KimiAcpProfile — the vendor data the ACP runner needs to drive Moonshot
 * AI's official Kimi Code CLI in Agent Client Protocol mode (`kimi acp`),
 * TASK_2026_2350.
 *
 * Unlike `grokAcpProfile` and `antigravityAcpProfile`, this profile was
 * written from Kimi Code CLI's public documentation only (no live probe
 * fixtures were available in this phase — see `kimi-acp-profile.spec.ts` and
 * the program task's `context.md` for the verification gap). It is
 * deliberately minimal:
 * - `buildSpawn` passes only `acp` (the CLI's documented ACP entry point).
 *   No permission flag is threaded through: whether `kimi acp` accepts a
 *   native approval-bypass flag at all was never verified, so every
 *   permission mode (including yolo) is left to answer through the ACP
 *   `session/request_permission` round trip instead of a guessed CLI flag.
 * - No `sessionConfig` (model / effort `session/set_config_option` ids) and
 *   no usage/notification `extensions`: Kimi's ACP notification shapes are
 *   undocumented, and a wrong guess here is worse than reporting nothing.
 * - Kimi manages its own login (`kimi login`, run by the user in a
 *   terminal); this profile reads no credential file.
 *
 * A follow-up phase with a live `kimi` binary should replace this comment
 * (and backfill `sessionConfig`/`extensions`/`describeError`) once probed,
 * the same way `grok-acp-profile.ts` documents measured fixtures.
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
