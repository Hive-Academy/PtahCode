import type { Duplex } from 'node:stream';
import { STATUS_CODES, type IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';
import { WebSocketServer, type WebSocket, type RawData } from 'ws';
import type { RemoteRendererGateway } from '../ports';
import type { DeviceStore } from '../store/device-store';
import { originKind, type AllowedAuthority } from '../http/origin-policy';
import { securityHeaders } from '../http/security-headers';
import { buildRemoteCapabilitySnapshot } from '../policy/remote-capability-snapshot';
import {
  REMOTE_CLOSE,
  REMOTE_PING,
  WS_LIMITS,
} from '../remote-access.constants';
import { AuthFrameSchema, type AuthOkFrame } from './frames';
import { PreAuthGate } from './pre-auth-gate';
import type { RemoteClient } from './remote-client';
import type { RemoteClientHub } from './remote-client-hub';
import { dispatchRemoteRpc } from './remote-rpc-dispatch';

export function rejectUpgrade(socket: Duplex, status: number) {
  const headers = Object.entries(securityHeaders('error')).map(
    ([key, value]) => key + ': ' + value,
  );
  socket.end(
    [
      'HTTP/1.1 ' + status + ' ' + STATUS_CODES[status],
      ...headers,
      'Connection: close',
      '',
      '',
    ].join('\r\n'),
    () => socket.destroy(),
  );
}

interface WsDeps {
  store: Pick<DeviceStore, 'verify'>;
  hub: RemoteClientHub;
  gateway: RemoteRendererGateway;
  listenerInstanceId: string;
}
function decode(data: RawData): unknown {
  try {
    return JSON.parse(
      (Array.isArray(data)
        ? Buffer.concat(data)
        : data instanceof ArrayBuffer
          ? Buffer.from(data)
          : data
      ).toString('utf8'),
    );
  } catch {
    // degradation-audit: reported - an undecodable frame is null and fails auth or RPC validation.
    return null;
  }
}

export class WsHost {
  private readonly server = new WebSocketServer({
    noServer: true,
    clientTracking: false,
    perMessageDeflate: false,
    maxPayload: WS_LIMITS.maxPayloadBytes,
    handleProtocols: () => false,
  });
  constructor(private readonly deps: WsDeps) {
    this.server.on('wsClientError', (_error, socket) =>
      rejectUpgrade(socket, 400),
    );
    this.server.on('headers', (headers) => {
      for (const [key, value] of Object.entries(securityHeaders('no-store')))
        headers.push(key + ': ' + value);
    });
  }
  /** Called only after the shared HTTP classifier accepts RT-05. */
  upgrade(
    req: IncomingMessage,
    raw: Socket,
    head: Buffer,
    matched: AllowedAuthority,
  ) {
    let client: RemoteClient | undefined;
    const overflow = () => client?.close(REMOTE_CLOSE.MESSAGE_TOO_BIG);
    const gate = new PreAuthGate(raw, overflow);
    gate.on('error', () => gate.destroy());
    gate.feed(head);
    this.server.handleUpgrade(req, gate, Buffer.alloc(0), (ws) => {
      client = this.deps.hub.open(ws);
      ws.on('error', () => {
        if (ws.readyState === ws.OPEN) client?.terminate();
      });
      ws.once('close', () => client?.dispose());
      if (gate.overflowed) return overflow();
      if (!client.closing) this.attach(ws, client, gate, matched);
    });
  }
  private attach(
    ws: WebSocket,
    client: RemoteClient,
    gate: PreAuthGate,
    matched: AllowedAuthority,
  ) {
    const { hub, store, listenerInstanceId, gateway } = this.deps;
    // The gate bounds coalesced RPCs until the confirmation write completes.
    let waiting: unknown[] | undefined;
    const dispatch = (frame: unknown) => {
      void dispatchRemoteRpc(frame, client, hub, gateway).catch(() => {
        // degradation-audit: reported - an unexpected RPC dispatch failure terminates this socket.
        client.terminate();
      });
    };
    ws.on('pong', () => hub.pong(client));
    ws.on('message', (data, binary) => {
      if (gate.overflowed || client.closing || ws.readyState !== ws.OPEN)
        return;
      const frame = binary ? null : decode(data);
      if (waiting) {
        waiting.push(frame);
        return;
      }
      if (client.deviceId) return dispatch(frame);
      const auth = AuthFrameSchema.safeParse(frame);
      if (!auth.success)
        return client.close(REMOTE_CLOSE.UNAUTHORIZED, 'auth-required');
      const verdict = store.verify(auth.data.token, {
        listenerInstanceId,
        authorityClass: originKind(matched.class),
      });
      if (!verdict.ok)
        return client.close(REMOTE_CLOSE.UNAUTHORIZED, verdict.reason);
      const { record } = verdict;
      // Read the startup config before `hub.authenticate`: that call evicts
      // any existing same-device peer (takeover), so a failure here must not
      // run it - otherwise a broken handshake would drop the old, working
      // connection along with this one instead of leaving it live.
      let ok: AuthOkFrame;
      try {
        const {
          workspaceRoot,
          workspaceName,
          platform,
          initialView,
          zoneChangeDetectionFallback,
          isDevInstance,
        } = gateway.readStartupConfig();
        ok = {
          type: 'auth:ok',
          v: 1,
          deviceId: record.deviceId,
          expiresAt: record.absoluteExpiresAt,
          capabilities: buildRemoteCapabilitySnapshot(),
          features: [REMOTE_PING.feature],
          config: {
            workspaceRoot,
            workspaceName,
            platform,
            initialView,
            zoneChangeDetectionFallback,
            isDevInstance,
          },
        };
      } catch {
        // degradation-audit: reported - the failure terminates only this new
        // connection; the existing peer this handshake would have taken
        // over stays live, untouched.
        client.terminate();
        return;
      }
      const pending: unknown[] = [];
      waiting = pending;
      void hub
        .confirmAndAuthenticate(client, record.deviceId)
        .then((accepted) => {
          if (!accepted || !client.send(ok)) return;
          gate.unlimited();
          waiting = undefined;
          for (const rpc of pending) dispatch(rpc);
        })
        .catch(() => {
          // degradation-audit: reported - failed confirmation aborts this handshake.
          if (!client.closing) client.terminate();
        });
    });
  }
}
