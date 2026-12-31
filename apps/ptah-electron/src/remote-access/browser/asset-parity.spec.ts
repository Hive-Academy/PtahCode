/**
 * Parity guard for the plain-JS remote access browser assets.
 *
 * `bridge.js` and `pair.js` run in the browser without a bundler, so they
 * repeat the close codes, unauthorized reasons, payload limit, storage keys,
 * frame types and protocol version of the host as literals (implementation
 * plan 4.1). This spec fails when a literal drifts from the TypeScript source.
 *
 * Lives outside `src/assets` because the Electron build ships every file there.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MESSAGE_TYPES } from '@ptah-extension/shared';
import {
  BROWSER_STORAGE_KEYS,
  PAIRING,
  PAIR_WRONG_ADDRESS_REASON,
  REMOTE_CLOSE,
  REMOTE_PANEL_ID,
  REMOTE_PING,
  WS_LIMITS,
} from '@ptah-extension/remote-access';

const REPO = join(__dirname, '..', '..', '..', '..', '..');
const ASSETS = join(__dirname, '..', '..', 'assets', 'remote-access');
const LIB = join(REPO, 'libs', 'backend', 'remote-access', 'src', 'lib');

const read = (path: string): string => readFileSync(path, 'utf8');
const bridgeJs = read(join(ASSETS, 'bridge.js'));
const pairJs = read(join(ASSETS, 'pair.js'));
const pairHtml = read(join(ASSETS, 'pair.html'));
const constantsTs = read(join(LIB, 'remote-access.constants.ts'));
const framesTs = read(join(LIB, 'ws', 'frames.ts'));
const portsTs = read(join(LIB, 'ports.ts'));
const draftStorageTs = read(
  join(REPO, 'libs/frontend/chat/src/lib/services', 'remote-draft-storage.ts'),
);

/** Evaluates `const NAME = <literal>;` from an asset (test fixture only). */
function readLiteral(source: string, name: string): unknown {
  const match = new RegExp(`const ${name} = ([\\s\\S]*?);\\n`).exec(source);
  if (!match) {
    throw new Error(
      `Could not find "const ${name} = ...;" in the asset. The asset was ` +
        `restructured; update this spec with it.`,
    );
  }
  return new Function(`return (${match[1]});`)();
}

function unauthorizedReasonsFromSource(): string[] {
  const match = /export type UnauthorizedReason\s*=([^;]+);/.exec(constantsTs);
  if (!match) throw new Error('UnauthorizedReason not found in constants');
  return (match[1].match(/'([^']+)'/g) ?? []).map((s) => s.slice(1, -1));
}

describe('remote access browser asset parity', () => {
  describe('bridge.js', () => {
    it('repeats REMOTE_CLOSE exactly', () => {
      expect(readLiteral(bridgeJs, 'REMOTE_CLOSE')).toEqual(REMOTE_CLOSE);
    });

    it('repeats the UnauthorizedReason union in order', () => {
      expect(readLiteral(bridgeJs, 'UNAUTHORIZED_REASONS')).toEqual(
        unauthorizedReasonsFromSource(),
      );
    });

    it('repeats WS_LIMITS.maxPayloadBytes', () => {
      expect(readLiteral(bridgeJs, 'MAX_PAYLOAD_BYTES')).toBe(
        WS_LIMITS.maxPayloadBytes,
      );
    });

    it('repeats BROWSER_STORAGE_KEYS', () => {
      expect(readLiteral(bridgeJs, 'STORAGE_KEYS')).toEqual(
        BROWSER_STORAGE_KEYS,
      );
    });

    it('repeats REMOTE_PANEL_ID', () => {
      expect(readLiteral(bridgeJs, 'PANEL_ID')).toBe(REMOTE_PANEL_ID);
    });

    it('uses the frame types and protocol version of ws/frames.ts and ports.ts', () => {
      const types = readLiteral(bridgeJs, 'FRAME_TYPES') as Record<
        string,
        string
      >;
      expect(framesTs).toContain(`type: z.literal('${types['auth']}')`);
      expect(framesTs).toContain(`type: z.literal('${types['rpcCall']}')`);
      expect(framesTs).toContain(`type: z.literal('${types['ping']}')`);
      expect(framesTs).toContain(`type: '${types['authOk']}';`);
      expect(framesTs).toContain(`type: '${types['pong']}';`);
      expect(portsTs).toContain(`type: '${types['rpcResponse']}';`);

      const version = readLiteral(bridgeJs, 'PROTOCOL_VERSION');
      expect(framesTs).toContain(`v: z.literal(${String(version)}).optional()`);
      expect(framesTs).toContain(`v: ${String(version)};`);
    });

    it('repeats the draft key prefix of the renderer', () => {
      expect(readLiteral(bridgeJs, 'DRAFTS_KEY_PREFIX')).toBe(
        readLiteral(draftStorageTs, 'REMOTE_DRAFTS_KEY_PREFIX'),
      );
    });

    it('shares the token key with the draft storage of the renderer', () => {
      expect(
        readLiteral(draftStorageTs, 'REMOTE_DEVICE_TOKEN_STORAGE_KEY'),
      ).toBe(BROWSER_STORAGE_KEYS.token);
    });

    it('repeats MESSAGE_TYPES.REMOTE_RECONNECTED', () => {
      expect(readLiteral(bridgeJs, 'RECONNECT_MESSAGE_TYPE')).toBe(
        MESSAGE_TYPES.REMOTE_RECONNECTED,
      );
    });

    it('repeats REMOTE_PING limits and feature name', () => {
      const { hostRateLimitMs: _hostOnly, ...expected } = REMOTE_PING;
      expect(readLiteral(bridgeJs, 'REMOTE_PING')).toEqual(expected);
    });
  });

  it.each([
    ['bridge.js', bridgeJs],
    ['pair.js', pairJs],
  ])('%s repeats the pairing id key of the renderer', (_name, source) => {
    expect(readLiteral(source, 'PAIRING_ID_KEY')).toBe(
      readLiteral(draftStorageTs, 'REMOTE_PAIRING_ID_STORAGE_KEY'),
    );
  });

  describe('pair.js and pair.html', () => {
    it('repeats the draft key prefix of the renderer', () => {
      expect(readLiteral(pairJs, 'DRAFTS_KEY_PREFIX')).toBe(
        readLiteral(draftStorageTs, 'REMOTE_DRAFTS_KEY_PREFIX'),
      );
    });

    it('repeats the token storage key', () => {
      expect(readLiteral(pairJs, 'STORAGE_KEYS')).toEqual({
        token: BROWSER_STORAGE_KEYS.token,
      });
    });

    it('repeats the UnauthorizedReason union in order', () => {
      expect(readLiteral(pairJs, 'UNAUTHORIZED_REASONS')).toEqual(
        unauthorizedReasonsFromSource(),
      );
    });

    it('repeats the wrong-address refusal reason', () => {
      // The page branches on this exact body reason to tell the user the code is
      // right but the address is wrong. A silent drift would send it back to the
      // misleading "code not accepted" message this fix removed.
      expect(pairJs).toContain(`'${PAIR_WRONG_ADDRESS_REASON}'`);
    });

    it('caps the device name at or below PAIRING.labelMaxChars', () => {
      const match = /id="pair-label"[\s\S]*?maxlength="(\d+)"/.exec(pairHtml);
      expect(match).not.toBeNull();
      expect(Number(match?.[1])).toBeLessThanOrEqual(PAIRING.labelMaxChars);
    });
  });
});
