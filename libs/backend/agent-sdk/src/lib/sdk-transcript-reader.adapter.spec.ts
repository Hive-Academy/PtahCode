import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import { SdkTranscriptReaderAdapter } from './sdk-transcript-reader.adapter';
import type { SessionHistoryReaderService } from './session-history-reader.service';

function build() {
  const readHistoryForCuration = jest.fn().mockResolvedValue([
    { id: 'u1', role: 'user', content: 'hi', timestamp: 1 },
    { id: 'a1', role: 'assistant', content: 'ok', timestamp: 2 },
  ]);
  const logger = { warn: jest.fn() } as unknown as Logger;
  const adapter = new SdkTranscriptReaderAdapter(logger, {
    readHistoryForCuration,
  } as unknown as SessionHistoryReaderService);
  return { adapter, readHistoryForCuration };
}

describe('SdkTranscriptReaderAdapter', () => {
  it('formats the projected messages as ROLE: content records', async () => {
    const { adapter } = build();
    await expect(adapter.read('s1', '/ws')).resolves.toBe(
      'USER: hi\n\nASSISTANT: ok',
    );
  });

  it('keeps the call of an ordinary read unchanged', async () => {
    const { adapter, readHistoryForCuration } = build();
    await adapter.read('s1', '/ws');
    await adapter.read('s1', '/ws', { tailBytes: 512 });
    expect(readHistoryForCuration.mock.calls).toEqual([
      ['s1', '/ws', undefined],
      ['s1', '/ws', { tailBytes: 512 }],
    ]);
  });

  it('forwards excludeCompactSummaries, with or without a tail window', async () => {
    const { adapter, readHistoryForCuration } = build();
    await adapter.read('s1', '/ws', { excludeCompactSummaries: true });
    await adapter.read('s1', '/ws', {
      tailBytes: 512,
      excludeCompactSummaries: true,
    });
    expect(readHistoryForCuration.mock.calls).toEqual([
      ['s1', '/ws', { excludeCompactSummaries: true }],
      ['s1', '/ws', { tailBytes: 512, excludeCompactSummaries: true }],
    ]);
  });
});
