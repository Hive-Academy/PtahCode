import 'reflect-metadata';
import { failure } from './pi-isolation';
import { piAgentOperation } from './pi-subagent';

it.each([
  ['over-capacity', 'too large for the model window'],
  ['process-exited', 'Sub-agent failed to complete its task'],
])('reports %s safely to the calling tool', async (code, message) => {
  const operation = piAgentOperation('workspace', undefined, async () => {
    throw failure(code);
  });
  const prepared = await operation.prepare(
    { description: 'fixture', prompt: 'fixture' },
    jest.fn(),
  );
  await expect(
    prepared.execute(jest.fn(), new AbortController().signal),
  ).rejects.toThrow(message);
});
