import { inject, injectable } from 'tsyringe';
import { type RpcHandler, TOKENS } from '@ptah-extension/vscode-core';
import { currentRpcSource } from '@ptah-extension/rpc-handlers';
import {
  REMOTE_ACCESS_RPC_METHOD_NAMES,
  REMOTE_ACCESS_RPC_PARAMS_SCHEMAS as schemas,
  type RemoteAccessRpcMethodRegistry,
} from '@ptah-extension/shared';
import { remoteDeviceManagementRule } from './policy/remote-param-rules';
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
      ensureCaller('remoteAccess:getStatus', raw);
      schemas['remoteAccess:getStatus'].parse(raw);
      return this.service.getStatus();
    });
    this.rpc.registerMethod<
      unknown,
      RemoteAccessRpcMethodRegistry['remoteAccess:enable']['result']
    >('remoteAccess:enable', async (raw) => {
      ensureCaller('remoteAccess:enable', raw);
      schemas['remoteAccess:enable'].parse(raw);
      return this.service.enable();
    });
    this.rpc.registerMethod<
      unknown,
      RemoteAccessRpcMethodRegistry['remoteAccess:disable']['result']
    >('remoteAccess:disable', async (raw) => {
      ensureCaller('remoteAccess:disable', raw);
      schemas['remoteAccess:disable'].parse(raw);
      return this.service.disable();
    });
    this.rpc.registerMethod<
      unknown,
      RemoteAccessRpcMethodRegistry['remoteAccess:createPairingCode']['result']
    >('remoteAccess:createPairingCode', async (raw) => {
      ensureCaller('remoteAccess:createPairingCode', raw);
      const params = schemas['remoteAccess:createPairingCode'].parse(raw);
      return this.service.createPairingCode(params);
    });
    this.rpc.registerMethod<
      unknown,
      RemoteAccessRpcMethodRegistry['remoteAccess:cancelPairingCode']['result']
    >('remoteAccess:cancelPairingCode', async (raw) => {
      ensureCaller('remoteAccess:cancelPairingCode', raw);
      schemas['remoteAccess:cancelPairingCode'].parse(raw);
      return this.service.cancelPairingCode();
    });
    this.rpc.registerMethod<
      unknown,
      RemoteAccessRpcMethodRegistry['remoteAccess:resumePairing']['result']
    >('remoteAccess:resumePairing', async (raw) => {
      ensureCaller('remoteAccess:resumePairing', raw);
      schemas['remoteAccess:resumePairing'].parse(raw);
      return this.service.resumePairing();
    });
    this.rpc.registerMethod<
      unknown,
      RemoteAccessRpcMethodRegistry['remoteAccess:signOutAllDevices']['result']
    >('remoteAccess:signOutAllDevices', async (raw) => {
      const safeParams = ensureCaller('remoteAccess:signOutAllDevices', raw);
      const params =
        schemas['remoteAccess:signOutAllDevices'].parse(safeParams);
      return this.service.signOutAllDevices(params);
    });
    this.rpc.registerMethod<
      unknown,
      RemoteAccessRpcMethodRegistry['remoteAccess:setManualOrigin']['result']
    >('remoteAccess:setManualOrigin', async (raw) => {
      ensureCaller('remoteAccess:setManualOrigin', raw);
      const params = schemas['remoteAccess:setManualOrigin'].parse(raw);
      return this.service.setManualOrigin(params);
    });
    this.rpc.registerMethod<
      unknown,
      RemoteAccessRpcMethodRegistry['remoteAccess:recheckManualMapping']['result']
    >('remoteAccess:recheckManualMapping', async (raw) => {
      ensureCaller('remoteAccess:recheckManualMapping', raw);
      schemas['remoteAccess:recheckManualMapping'].parse(raw);
      return this.service.recheckManualMapping();
    });
    this.rpc.registerMethod<
      unknown,
      RemoteAccessRpcMethodRegistry['remoteAccess:confirmManualMappingTarget']['result']
    >('remoteAccess:confirmManualMappingTarget', async (raw) => {
      ensureCaller('remoteAccess:confirmManualMappingTarget', raw);
      const params =
        schemas['remoteAccess:confirmManualMappingTarget'].parse(raw);
      return this.service.confirmManualMappingTarget(params);
    });
  }
}
function ensureCaller(method: string, raw: unknown) {
  const source = currentRpcSource();
  if (source.kind === 'desktop') return raw;
  if (
    source.kind === 'remote' &&
    (method === 'remoteAccess:disable' ||
      method === 'remoteAccess:signOutAllDevices') &&
    remoteDeviceManagementRule(raw).allow
  )
    return {};
  throw Error('Desktop access required');
}
