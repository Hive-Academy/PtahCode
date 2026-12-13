import { inject, injectable } from 'tsyringe';
import { type RpcHandler, TOKENS } from '@ptah-extension/vscode-core';
import { currentRpcSource } from '@ptah-extension/rpc-handlers';
import {
  REMOTE_ACCESS_RPC_METHOD_NAMES,
  REMOTE_ACCESS_RPC_PARAMS_SCHEMAS as schemas,
  type RemoteAccessRpcMethodRegistry,
} from '@ptah-extension/shared';
import type { RemoteAccessService } from './service/remote-access.service';
import { REMOTE_ACCESS_SERVICE } from './remote-access.tokens';

@injectable()
export class RemoteAccessRpcHandlers {
  static readonly METHODS = REMOTE_ACCESS_RPC_METHOD_NAMES;
  constructor(
    @inject(TOKENS.RPC_HANDLER)
    private readonly rpc: Pick<RpcHandler, 'registerMethod'>,
    @inject(REMOTE_ACCESS_SERVICE)
    private readonly service: RemoteAccessService,
  ) {}
  register() {
    this.rpc.registerMethod<
      unknown,
      RemoteAccessRpcMethodRegistry['remoteAccess:getStatus']['result']
    >('remoteAccess:getStatus', async (raw) => {
      ensureDesktop();
      schemas['remoteAccess:getStatus'].parse(raw);
      return this.service.getStatus();
    });
    this.rpc.registerMethod<
      unknown,
      RemoteAccessRpcMethodRegistry['remoteAccess:enable']['result']
    >('remoteAccess:enable', async (raw) => {
      ensureDesktop();
      schemas['remoteAccess:enable'].parse(raw);
      return this.service.enable();
    });
    this.rpc.registerMethod<
      unknown,
      RemoteAccessRpcMethodRegistry['remoteAccess:disable']['result']
    >('remoteAccess:disable', async (raw) => {
      ensureDesktop();
      schemas['remoteAccess:disable'].parse(raw);
      return this.service.disable();
    });
    this.rpc.registerMethod<
      unknown,
      RemoteAccessRpcMethodRegistry['remoteAccess:createPairingCode']['result']
    >('remoteAccess:createPairingCode', async (raw) => {
      ensureDesktop();
      const params = schemas['remoteAccess:createPairingCode'].parse(raw);
      return this.service.createPairingCode(params);
    });
    this.rpc.registerMethod<
      unknown,
      RemoteAccessRpcMethodRegistry['remoteAccess:cancelPairingCode']['result']
    >('remoteAccess:cancelPairingCode', async (raw) => {
      ensureDesktop();
      schemas['remoteAccess:cancelPairingCode'].parse(raw);
      return this.service.cancelPairingCode();
    });
    this.rpc.registerMethod<
      unknown,
      RemoteAccessRpcMethodRegistry['remoteAccess:resumePairing']['result']
    >('remoteAccess:resumePairing', async (raw) => {
      ensureDesktop();
      schemas['remoteAccess:resumePairing'].parse(raw);
      return this.service.resumePairing();
    });
    this.rpc.registerMethod<
      unknown,
      RemoteAccessRpcMethodRegistry['remoteAccess:signOutAllDevices']['result']
    >('remoteAccess:signOutAllDevices', async (raw) => {
      ensureDesktop();
      const params = schemas['remoteAccess:signOutAllDevices'].parse(raw);
      return this.service.signOutAllDevices(params);
    });
    this.rpc.registerMethod<
      unknown,
      RemoteAccessRpcMethodRegistry['remoteAccess:setManualOrigin']['result']
    >('remoteAccess:setManualOrigin', async (raw) => {
      ensureDesktop();
      const params = schemas['remoteAccess:setManualOrigin'].parse(raw);
      return this.service.setManualOrigin(params);
    });
    this.rpc.registerMethod<
      unknown,
      RemoteAccessRpcMethodRegistry['remoteAccess:recheckManualMapping']['result']
    >('remoteAccess:recheckManualMapping', async (raw) => {
      ensureDesktop();
      schemas['remoteAccess:recheckManualMapping'].parse(raw);
      return this.service.recheckManualMapping();
    });
    this.rpc.registerMethod<
      unknown,
      RemoteAccessRpcMethodRegistry['remoteAccess:confirmManualMappingTarget']['result']
    >('remoteAccess:confirmManualMappingTarget', async (raw) => {
      ensureDesktop();
      const params =
        schemas['remoteAccess:confirmManualMappingTarget'].parse(raw);
      return this.service.confirmManualMappingTarget(params);
    });
  }
}
function ensureDesktop() {
  if (currentRpcSource().kind !== 'desktop')
    throw Error('Desktop access required');
}
