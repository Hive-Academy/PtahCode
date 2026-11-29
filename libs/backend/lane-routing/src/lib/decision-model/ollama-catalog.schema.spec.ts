import { OllamaTagEntrySchema } from './ollama-catalog.schema';

describe('OllamaTagEntrySchema size', () => {
  it('accepts an entry without size', () => {
    const parsed = OllamaTagEntrySchema.safeParse({ name: 'nimble:latest' });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.size).toBeUndefined();
  });

  it('accepts a non-negative integer size in bytes', () => {
    for (const size of [0, 5_800_000_000]) {
      const parsed = OllamaTagEntrySchema.safeParse({ name: 'nimble', size });
      expect(parsed.success).toBe(true);
      expect(parsed.success && parsed.data.size).toBe(size);
    }
  });

  it('rejects a negative, fractional or non-numeric size', () => {
    for (const size of [-1, 1.5, '5800000000', null]) {
      expect(
        OllamaTagEntrySchema.safeParse({ name: 'nimble', size }).success,
      ).toBe(false);
    }
  });
});
