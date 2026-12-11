/**
 * The spawn policy a lane hands the ACP runtime. The runtime spawns through
 * `IProcessSpawner` itself (detached, orphan cleanup, no Windows job); the
 * lane adds what every CLI lane gets:
 * - {@link laneAcpBaseEnv}: the de-leaked lane base environment, the same base
 *   `spawnCli` builds for every other lane;
 * - {@link laneAcpCommandPreparer}: a Windows `.cmd` wrapper resolved to its
 *   target (`resolveDirectSpawn`), then the command-line length check.
 */
import type { AcpCommandPreparer } from '@ptah-extension/acp-runtime';
import {
  assertCommandLineWithinLimit,
  cliLaneBaseEnv,
  resolveDirectSpawn,
} from '../cli-adapter.utils';

/** Bound on one lane prompt: agy's `--print-timeout 3600s`, kept for every ACP lane. */
export const LANE_ACP_PROMPT_TIMEOUT_MS = 3_600_000;

/**
 * The base environment of an ACP lane child.
 *
 * Delegates to {@link cliLaneBaseEnv} rather than composing its own, because
 * the two lane paths diverging is how the ACP lanes came to inherit the whole
 * host environment in the first place (#1715, B9). The vendor profile's `set`
 * is applied over this by `buildAcpSpawnEnv`, and that is where an ACP lane's
 * resolved provider values arrive — the same role `options.env` plays for a
 * `spawnCli` lane.
 */
export function laneAcpBaseEnv(): Record<string, string | undefined> {
  return cliLaneBaseEnv();
}

export const laneAcpCommandPreparer: AcpCommandPreparer = async (
  command,
  args,
) => {
  const descriptor = await resolveDirectSpawn(command);
  assertCommandLineWithinLimit(descriptor.command, [
    ...descriptor.prefixArgs,
    ...args,
  ]);
  return descriptor;
};
