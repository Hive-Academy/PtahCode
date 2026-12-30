import {
  resolveCliLaneDefaultPair,
  type CliLaneDefaults,
  type CliType,
  type RpcMethodResult,
} from '@ptah-extension/shared';
import type {
  ProvidersSettingsPatch,
  SaveOperation,
} from './providers-settings.types';
import type { ProvidersLaneRpc } from './providers-system-lane-test';

export interface LaneDefaultRemoteGuard {
  readonly isRemoteClient: boolean;
  readonly fullAutoAvailable?: boolean;
  readonly detectedClis?: RpcMethodResult<'agent:getConfig'>['detectedClis'];
}

/** Preserve the lane-default write and read-back comparison as one operation per CLI. */
export function laneDefaultOperations(
  rows: NonNullable<
    NonNullable<ProvidersSettingsPatch['orchestration']>['cliLaneDefaults']
  >,
  require: ProvidersLaneRpc,
  remoteGuard?: LaneDefaultRemoteGuard,
): SaveOperation[] {
  return Object.entries(rows).map(([cli, choice]) => {
    let expected: CliLaneDefaults[CliType] | undefined;
    return {
      fields: [`agentOrchestration.cliLaneDefaults.${cli}`],
      write: async () => {
        const config = await require('agent:getConfig', undefined);
        const before = config.cliLaneDefaults;
        const previous = Object.entries(before ?? {}).find(
          ([name]) => name === cli,
        )?.[1];
        expected =
          choice === null
            ? undefined
            : {
                ...previous,
                ...(choice.permission === null
                  ? { permission: undefined }
                  : choice.permission === undefined
                    ? {}
                    : { permission: choice.permission }),
                ...(choice.network === null
                  ? { network: undefined }
                  : choice.network === undefined
                    ? {}
                    : { network: choice.network }),
              };
        if (
          (cli === 'codex' || cli === 'codex-api') &&
          expected?.permission === undefined &&
          expected?.network === undefined
        )
          expected = undefined;
        if (
          remoteGuard?.isRemoteClient &&
          remoteGuard.fullAutoAvailable !== true
        ) {
          const detected = config.detectedClis ?? remoteGuard.detectedClis;
          const manifest = detected?.find((item) =>
            cli === 'ptah-cli'
              ? !!item.ptahCliId
              : !item.ptahCliId &&
                item.cli === (cli === 'codex-api' ? 'codex' : cli),
          )?.manifest;
          const permissionOf = (
            row: CliLaneDefaults[CliType] | undefined,
          ): string | undefined => {
            if (row?.permission) return row.permission;
            if (!manifest) return undefined;
            const pair = resolveCliLaneDefaultPair(manifest, row ?? {});
            return 'permission' in pair ? pair.permission : undefined;
          };
          const target = permissionOf(expected);
          const codexEscalation = (): boolean => {
            if (cli !== 'codex') return false;
            const previousRowSandbox =
              previous === undefined
                ? config.codexSandboxMode === undefined ||
                  config.codexSandboxMode === 'danger-full-access'
                  ? 'yolo'
                  : 'auto-edit'
                : (previous.permission ?? 'auto-edit');
            const previousSandbox =
              config.codexSandboxMode !== undefined
                ? config.codexSandboxMode === 'danger-full-access'
                  ? 'yolo'
                  : 'auto-edit'
                : previous !== undefined
                  ? previous.permission === 'yolo'
                    ? 'yolo'
                    : 'auto-edit'
                  : 'yolo';
            const targetRowSandbox =
              expected === undefined
                ? 'yolo'
                : (expected.permission ?? 'auto-edit');
            const targetSandbox =
              expected === undefined
                ? 'yolo'
                : expected.permission === 'yolo'
                  ? 'yolo'
                  : 'auto-edit';
            return (
              (targetRowSandbox === 'yolo' && previousRowSandbox !== 'yolo') ||
              (targetSandbox === 'yolo' && previousSandbox !== 'yolo')
            );
          };
          if (
            target === undefined ||
            (target === 'yolo' && permissionOf(previous) !== 'yolo') ||
            codexEscalation()
          ) {
            return false;
          }
        }
        return (
          await require('agent:setConfig', {
            cliLaneDefaults: { [cli]: choice },
          })
        ).success;
      },
      readBack: async () => {
        const saved = (await require('agent:getConfig', undefined))
          .cliLaneDefaults;
        const row = Object.entries(saved ?? {}).find(
          ([name]) => name === cli,
        )?.[1];
        return (
          (row === undefined) === (expected === undefined) &&
          row?.permission === expected?.permission &&
          row?.network === expected?.network
        );
      },
    };
  });
}
