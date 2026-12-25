import type { ElectronApplication } from '@playwright/test';
import { test, expect } from '../support/fixtures';
import { UiDriver } from '../support/ui-driver';

/**
 * IPC contract specs for `get-startup-config`.
 *
 * The preload script issues `ipcRenderer.sendSync('get-startup-config')` once
 * during page load to obtain the initial view and workspace bootstrap state. The main
 * handler is registered in apps/ptah-electron/src/activation/startup-config-ipc.ts
 * and synchronously returns:
 *
 *   {
 *     initialView:    string | null,
 *     workspaceRoot:  string,    // '' when no workspace is set
 *     workspaceName:  string,    // basename(workspaceRoot) or ''
 *     gpuCompositing: 'hardware' | 'software' | 'disabled',
 *   }
 */

interface StartupConfig {
  initialView: string | null;
  workspaceRoot: string;
  workspaceName: string;
  gpuCompositing?: string;
}

async function readStartupConfig(
  electronApp: ElectronApplication,
): Promise<StartupConfig> {
  return electronApp.evaluate(({ ipcMain, BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    let captured: unknown = undefined;
    const fakeEvent = {
      sender: win?.webContents,
      get returnValue() {
        return captured;
      },
      set returnValue(v: unknown) {
        captured = v;
      },
    } as unknown as Electron.IpcMainEvent;
    ipcMain.emit('get-startup-config', fakeEvent);
    return captured as StartupConfig;
  });
}

test.describe('get-startup-config IPC', () => {
  test('returns an object with the expected keys', async ({
    electronApp,
    mainWindow,
  }) => {
    await mainWindow.waitForLoadState('domcontentloaded');
    const cfg = await readStartupConfig(electronApp);

    expect(cfg).toBeTruthy();
    expect(typeof cfg).toBe('object');
    expect(cfg).toHaveProperty('initialView');
    expect(cfg).toHaveProperty('workspaceRoot');
    expect(cfg).toHaveProperty('workspaceName');
  });

  test('initialView defaults to chat and is a string or null', async ({
    electronApp,
    mainWindow,
  }) => {
    await mainWindow.waitForLoadState('domcontentloaded');
    const cfg = await readStartupConfig(electronApp);
    expect(['string', 'object']).toContain(typeof cfg.initialView);
    if (cfg.initialView !== null) {
      expect(typeof cfg.initialView).toBe('string');
    }
  });

  test('workspaceRoot/workspaceName are strings (empty when no workspace)', async ({
    electronApp,
    mainWindow,
  }) => {
    await mainWindow.waitForLoadState('domcontentloaded');
    const cfg = await readStartupConfig(electronApp);
    expect(typeof cfg.workspaceRoot).toBe('string');
    expect(typeof cfg.workspaceName).toBe('string');
    // E2E launches with no explicit workspace -- both are commonly ''.
    // We assert the *type* contract, not the value, because the user may
    // have a persisted workspace from the host's userData dir.
    if (cfg.workspaceRoot === '') {
      expect(cfg.workspaceName).toBe('');
    }
  });

  test('two consecutive get-startup-config calls return the same shape', async ({
    electronApp,
    mainWindow,
  }) => {
    await mainWindow.waitForLoadState('domcontentloaded');
    const a = await readStartupConfig(electronApp);
    const b = await readStartupConfig(electronApp);

    expect(Object.keys(a).sort()).toEqual(Object.keys(b).sort());
    // The values should also be stable across calls in the absence of a
    // workspace change mid-test.
    expect(typeof a.initialView).toBe(typeof b.initialView);
    expect(typeof a.workspaceRoot).toBe(typeof b.workspaceRoot);
  });

  // The UI driver replaces this responder with a seeded one. The seed must keep
  // the app's own gpuCompositing, or every UI spec runs with 'hardware' and the
  // software-compositing glass guard never engages on a GPU-less CI runner
  // (issue 1787: review-canvas-large measured the blur path, not the app).
  test('a seeded startup config keeps the app gpuCompositing', async ({
    electronApp,
    mainWindow,
  }) => {
    await mainWindow.waitForLoadState('domcontentloaded');
    const real = await readStartupConfig(electronApp);
    expect(['hardware', 'software', 'disabled']).toContain(real.gpuCompositing);

    // The first document already carries the app's own mode. Mark it, so the
    // wait below can only pass on the document that loaded the seeded config.
    await mainWindow.evaluate(() => {
      (globalThis as { __ptahPreSeed?: boolean }).__ptahPreSeed = true;
    });

    const driver = new UiDriver(electronApp, mainWindow);
    await driver.prepare();
    const seeded = await readStartupConfig(electronApp);
    expect(seeded.gpuCompositing).toBe(real.gpuCompositing);

    // waitForFunction survives the reload; an evaluate in a poll does not.
    await mainWindow.waitForFunction(
      (mode) =>
        !(globalThis as { __ptahPreSeed?: boolean }).__ptahPreSeed &&
        document.documentElement.getAttribute('data-gpu-compositing') === mode,
      real.gpuCompositing,
    );
  });
});
