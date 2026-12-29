import { embedderThreadBudget } from '@ptah-extension/memory-curator';
import { CliEmbedderWorkerFactory } from './cli-embedder-worker-factory';
import { CliWorkerThreadProcess } from './cli-worker-thread-process';

jest.mock('node:os', () => ({
  ...jest.requireActual('node:os'),
  availableParallelism: () => 12,
}));
jest.mock('@ptah-extension/memory-curator', () => ({
  embedderThreadBudget: jest.fn(() => 3),
}));
jest.mock('./cli-worker-thread-process', () => ({
  CliWorkerThreadProcess: { fork: jest.fn() },
}));

it('initializes the Cli worker with the machine budget and host priority policy', () => {
  const postMessage = jest.fn();
  (CliWorkerThreadProcess.fork as jest.Mock).mockReturnValue({ postMessage });
  new CliEmbedderWorkerFactory('worker.js', 'cache').spawn();
  expect(embedderThreadBudget).toHaveBeenCalledWith(12);
  expect(postMessage).toHaveBeenCalledWith({
    type: 'init',
    modelCacheDir: 'cache',
    intraOpThreads: 3,
    lowerProcessPriority: false,
  });
});
