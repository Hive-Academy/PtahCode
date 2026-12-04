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
 * `yolo` supported with no profile-level code needed here.
 *
 * A second live capture (kimi 2.8.1, #1587) confirmed `session/new`
 * `configOptions` advertises a `model` select option (`id: 'model'`, values
 * such as `kimi-code/k3.1-pro`), the same shape `grokAcpProfile` and
 * `antigravityAcpProfile` already drive through `sessionConfig`, so a
 * lane's resolved tier model is now forwarded the same way. It also
 * advertises `id: 'thinking'` (`low`/`high`/`max`) for effort, which this
 * profile does not drive yet — out of scope for #1587 (model tier mapping
 * only); a follow-up can wire it once the 3-level mapping to Ptah's 5 effort
 * levels is decided. No usage/notification `extensions`: Kimi's ACP
 * notification shapes beyond the mode and config-option list are still
 * undocumented, and a wrong guess there is worse than reporting nothing.
 *
 * Kimi manages its own login (`kimi login`, run by the user in a terminal);
 * this profile reads no credential file.
 */
import type { McpServer } from '@agentclientprotocol/sdk';
import { toAcpMcpServer } from '../acp-mcp-servers';
import type {
  AcpSessionConfigEntry,
  AcpSessionConfigInput,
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

  /**
   * Binding: a model Kimi rejects fails the turn instead of silently
   * running the lane on another model (same as grok/antigravity).
   */
  sessionConfig(options: AcpSessionConfigInput): readonly AcpSessionConfigEntry[] {
    return options.model
      ? [{ configId: 'model', value: options.model, binding: true }]
      : [];
  },
};
