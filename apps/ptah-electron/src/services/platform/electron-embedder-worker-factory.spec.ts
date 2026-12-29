import { embedderThreadBudget } from '@ptah-extension/memory-curator';
import { ElectronEmbedderWorkerFactory } from './electron-embedder-worker-factory';
import { ElectronUtilityWorkerProcess } from './electron-utility-worker-process';

jest.mock('node:os', () => ({
  ...jest.requireActual('node:os'),
  availableParallelism: () => 12,
}));
jest.mock('@ptah-extension/memory-curator', () => ({
  embedderThreadBudget: jest.fn(() => 3),
}));
jest.mock('./electron-utility-worker-process', () => ({
  ElectronUtilityWorkerProcess: { fork: jest.fn() },
}));

it('initializes the Electron worker with the machine budget and host priority policy', () => {
  const postMessage = jest.fn();
  (ElectronUtilityWorkerProcess.fork as jest.Mock).mockReturnValue({ postMessage });
  new ElectronEmbedderWorkerFactory('worker.js', 'cache').spawn();
  expect(embedderThreadBudget).toHaveBeenCalledWith(12);
  expect(postMessage).toHaveBeenCalledWith({
    type: 'init',
    modelCacheDir: 'cache',
    intraOpThreads: 3,
    lowerProcessPriority: true,
  });
});
