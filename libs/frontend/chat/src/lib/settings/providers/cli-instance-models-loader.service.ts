import { Injectable, inject } from '@angular/core';
import { ClaudeRpcService } from '@ptah-extension/core';
import type { PtahCliListModelsResult } from '@ptah-extension/shared';

/**
 * Lists the models of one Ptah CLI instance (`ptahCli:listModels {id}`). The host resolves the
 * instance's own key (`ptahCli.<id>` or the shared credential); `provider:listModels` reads only the
 * provider-wide key slot, which an instance never writes, so it fails with "no key" for an instance.
 */
@Injectable({ providedIn: 'root' })
export class CliInstanceModelsLoader {
  private readonly rpc = inject(ClaudeRpcService);

  async listModels(instanceId: string): Promise<PtahCliListModelsResult> {
    const result = await this.rpc.call('ptahCli:listModels', {
      id: instanceId,
    });
    if (!result.isSuccess())
      throw new Error('Could not load the instance models. Retry.');
    return result.data;
  }
}
