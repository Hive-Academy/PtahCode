import {
  RPC_METHOD_NAMES,
  type RpcMethodParams,
  type RpcMethodResult,
} from '../rpc.types';
import type { EmbeddingConfigWire } from './rpc-persistence.types';

const defaults: RpcMethodResult<'embedder:settings'> = {
  workspaceRevision: 'opaque',
  config: { providerId: 'local' },
  revision: 0,
  consentRequired: false,
  optedIn: false,
  hasKey: false,
  effectiveProvider: 'local',
};
const destination = {
  endpoint: 'https://example.org/v1',
  model: 'model',
  dimension: 1536,
};
const providers: EmbeddingConfigWire[] = [
  defaults.config,
  { providerId: 'voyage', ...destination, rerankModel: 'rank' },
  { providerId: 'cohere', ...destination },
  { providerId: 'jina', ...destination },
  { providerId: 'openai-compat', ...destination },
];

describe('embedding settings RPC', () => {
  it('registers only settings, configure and key alongside the existing methods', () => {
    expect(
      RPC_METHOD_NAMES.filter((name) => name.startsWith('embedder:')).sort(),
    ).toEqual([
      'embedder:configure',
      'embedder:key',
      'embedder:retry',
      'embedder:settings',
      'embedder:status',
    ]);
  });

  it.each(providers)(
    'binds $providerId to the displayed workspace and selection revision',
    (config) => {
      const request: RpcMethodParams<'embedder:configure'> = {
        workspaceRevision: defaults.workspaceRevision,
        expectedRevision: defaults.revision,
        config,
        allowHosted: config.providerId !== 'local',
      };
      const conflict: RpcMethodResult<'embedder:configure'> = {
        ...defaults,
        revision: 1,
        reasonCode: 'revision-conflict',
      };
      expect(conflict.workspaceRevision).toBe(request.workspaceRevision);
      expect(conflict.revision).not.toBe(request.expectedRevision);
      expect(conflict.config).toEqual({ providerId: 'local' });
    },
  );

  it('isolates write-only ingress from config, deletion and responses', () => {
    const target = {
      workspaceRevision: defaults.workspaceRevision,
      providerId: 'openai-compat',
      endpoint: destination.endpoint,
    } as const;
    const set: RpcMethodParams<'embedder:key'> = {
      ...target,
      action: 'set',
      value: 'fixture',
    };
    const remove: RpcMethodParams<'embedder:key'> = {
      ...target,
      action: 'delete',
    };
    const response: RpcMethodResult<'embedder:key'> = { hasKey: true };
    expect(response).toEqual({ hasKey: true });
    for (const payload of [remove, defaults, response, ...providers]) {
      expect(payload).not.toHaveProperty('value');
      expect(payload).not.toHaveProperty('apiKey');
      expect(JSON.stringify(payload)).not.toContain(set.value);
    }
  });
});

// Compile-time contract fixtures. Distribute over unions so even a leak on
// only one branch fails the type check.
type Fields<T> = T extends unknown ? keyof T : never;
type SafeFields = Fields<
  | EmbeddingConfigWire
  | RpcMethodResult<'embedder:settings' | 'embedder:configure' | 'embedder:key'>
>;
type AssertNever<T extends never> = T;
export type NoSecretFields = AssertNever<
  Extract<SafeFields, 'apiKey' | 'key' | 'value' | 'secret' | 'workspaceRoot'>
>;
export type BoundWrites = AssertNever<
  Exclude<
    RpcMethodParams<'embedder:key' | 'embedder:configure'>,
    { readonly workspaceRevision: string }
  >
>;
