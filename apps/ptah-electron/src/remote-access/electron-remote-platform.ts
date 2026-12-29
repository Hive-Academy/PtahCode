import { app, powerMonitor } from 'electron';
import { join } from 'node:path';
import type { RemoteAccessPlatform } from '@ptah-extension/remote-access';
import { readIsDevInstance } from '../activation/startup-config-ipc';

export function electronRemotePlatform(): RemoteAccessPlatform {
  return {
    userDataDir: app.getPath('userData'),
    rendererDir: join(__dirname, 'renderer'),
    assetsDir: join(__dirname, 'assets', 'remote-access'),
    isDevInstance: readIsDevInstance(),
    osPlatform: process.platform,
    isRoot: () => process.getuid?.() === 0,
    onSystemResume(listener) {
      powerMonitor.on('resume', listener);
      return { dispose: () => powerMonitor.removeListener('resume', listener) };
    },
    clock: {
      now: Date.now,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
    },
  };
}
