/**
 * LocalModelRoleDescriptorSchema — unit specs (TASK_2026_2496_6e9f PR 1).
 */

import { LocalModelRoleDescriptorSchema } from './local-model-role.schema';
import type { LocalModelRoleDescriptor } from './local-model-role.types';

function validDescriptor(overrides: Partial<LocalModelRoleDescriptor> = {}): LocalModelRoleDescriptor {
  return {
    roleId: 'intern',
    providerId: 'unsloth-local',
    model: 'unsloth/Qwen4-35B-A3B-GGUF',
    enabled: false,
    budget: {
      timeoutMs: 30_000,
      maxTurns: 8,
      maxToolEvents: 40,
    },
    adapter: null,
    device: 'gpu',
    exclusive: true,
    concurrency: 1,
    trainingInterlock: 'block',
    ...overrides,
  };
}

describe('LocalModelRoleDescriptorSchema', () => {
  it('accepts a valid descriptor', () => {
    const result = LocalModelRoleDescriptorSchema.safeParse(validDescriptor());
    expect(result.success).toBe(true);
  });

  it('accepts every BackgroundRole id, including the two new local-model roles', () => {
    for (const roleId of ['setup', 'memory-curator', 'enhancement', 'intern', 'voice-refiner']) {
      const result = LocalModelRoleDescriptorSchema.safeParse(validDescriptor({ roleId: roleId as never }));
      expect(result.success).toBe(true);
    }
  });

  it('rejects an unknown role id', () => {
    const result = LocalModelRoleDescriptorSchema.safeParse(validDescriptor({ roleId: 'not-a-role' as never }));
    expect(result.success).toBe(false);
  });

  it('rejects a provider id with an uppercase or invalid character', () => {
    const result = LocalModelRoleDescriptorSchema.safeParse(validDescriptor({ providerId: 'Unsloth_Local' }));
    expect(result.success).toBe(false);
  });

  it('accepts a null adapter and an adapter reference', () => {
    expect(LocalModelRoleDescriptorSchema.safeParse(validDescriptor({ adapter: null })).success).toBe(true);
    expect(
      LocalModelRoleDescriptorSchema.safeParse(
        validDescriptor({
          adapter: { adapterId: 'a1', adapterVersion: '1', adapterPath: '/tmp/a1.gguf' },
        }),
      ).success,
    ).toBe(true);
  });

  it('rejects a non-positive budget field', () => {
    const result = LocalModelRoleDescriptorSchema.safeParse(
      validDescriptor({ budget: { timeoutMs: 0, maxTurns: 8, maxToolEvents: 40 } }),
    );
    expect(result.success).toBe(false);
  });

  it('rejects an unknown device or trainingInterlock value', () => {
    expect(LocalModelRoleDescriptorSchema.safeParse(validDescriptor({ device: 'tpu' as never })).success).toBe(false);
    expect(
      LocalModelRoleDescriptorSchema.safeParse(validDescriptor({ trainingInterlock: 'preempt' as never })).success,
    ).toBe(false);
  });

  it('rejects an exclusive role with concurrency above 1', () => {
    const result = LocalModelRoleDescriptorSchema.safeParse(
      validDescriptor({ exclusive: true, concurrency: 2 }),
    );
    expect(result.success).toBe(false);
  });

  it('accepts a non-exclusive role with concurrency above 1', () => {
    const result = LocalModelRoleDescriptorSchema.safeParse(
      validDescriptor({ exclusive: false, concurrency: 2 }),
    );
    expect(result.success).toBe(true);
  });
});
