# Research Report - TASK_2026_2458_c54c

## Question

Which desktop assumptions survive a browser connection over Serve, and which require browser-specific behavior? Scope follows context.md:31–33. Static production source review only. No app, CLI, traffic capture or build was run.

## Answer

The bridge already separates sender replies from main-window pushes. A browser connection lacks Electron sender identity, synchronous state and native capabilities. The worker provides a loopback WebSocket precedent with an Origin rule incompatible with browsers.

## Evidence

| Claim | Source | Date | Verification |
|---|---|---|---|
| Desktop transport | apps/ptah-electron/src/ipc/ipc-bridge.ts:268–290,626 | undated | source |
| Tailnet proxy | S1–S3 below | S2 validated 2026-01-26 | documentation |

Local references below are undated. E = apps/ptah-electron/src, B = libs/backend, H = B/rpc-handlers/src/lib/handlers, W = apps/ptah-extension-webview. Effects and risks are inferences from cited code. Inventory rows beginning with a colon continue the preceding path. Test files and comment-only lines excluded.

## 1. Main to renderer

E/ipc/ipc-bridge.ts:268 mirrors pushes to registered children before main delivery at 283–290. A missing window can lose pushes (338–346). Stream flush resolves one window at 416. Replies at 593,626,660 use the sender. The table indexes direct window and transport references, including declarations. Yes marks an explicit main/focused window or single window accessor. No includes child-specific, sender-specific and generic references without an explicit main target. It does not imply browser compatibility.

| File and line | Matched expression | One main window? |
|---|---|---|
| apps/ptah-electron/src/activation/boot-progress-publisher.ts:113 | `if (!win &#124;&#124; win.isDestroyed() &#124;&#124; win.webContents.isDestroyed()) return null;` | No |
| :114 | `if (win.webContents !== contents) {` | No |
| :116 | `win.webContents.on('did-finish-load', replay);` | No |
| :117 | `contents = win.webContents;` | No |
| :126 | `liveContents()?.send('to-renderer', {` | No |
| :47 | `webContents: BootProgressContents;` | No |
| apps/ptah-electron/src/activation/bootstrap.ts:176 | `export function createMainWindowHandleGetter(` | No |
| :177 | `getMainWindow: () =>` | Yes |
| :179 | `webContents: Pick<` | No |
| :180 | `BrowserWindow['webContents'],` | No |
| :187 | `const win = getMainWindow();` | Yes |
| :190 | `webContents: {` | No |
| :191 | `id: win.webContents.id,` | No |
| :193 | `win.webContents.send(channel, ...args),` | Yes |
| :194 | `isDestroyed: () => win.isDestroyed() &#124;&#124; win.webContents.isDestroyed(),` | No |
| :277 | `getMainWindow: () => BrowserWindow &#124; null,` | Yes |
| :280 | `const bootProgress = openBootProgress(getMainWindow);` | Yes |
| :282 | `return runBootstrap(getMainWindow, coordinator, bootProgress).catch(` | Yes |
| :291 | `getMainWindow: () => BrowserWindow &#124; null,` | Yes |
| :325 | `const win = getMainWindow();` | Yes |
| :326 | `return win && !win.isDestroyed() ? win.webContents : null;` | No |
| :337 | `isWindowFocused: () => getMainWindow()?.isFocused() ?? true,` | Yes |
| :339 | `const win = getMainWindow();` | Yes |
| :345 | `sendToRenderer: (message) => {` | No |
| :346 | `const win = getMainWindow();` | Yes |
| :348 | `win.webContents.send('to-renderer', message);` | Yes |
| :353 | `const win = getMainWindow();` | Yes |
| :373 | `const targetWin = win instanceof BrowserWindow ? win : getMainWindow();` | Yes |
| :380 | `const targetWin = win instanceof BrowserWindow ? win : getMainWindow();` | Yes |
| :387 | `const win = getMainWindow();` | Yes |
| :390 | `webContents: {` | No |
| :392 | `win.webContents.send(channel, ...args),` | Yes |
| :498 | `getMainWindow,` | Yes |
| :543 | `createMainWindowHandleGetter(getMainWindow),` | Yes |
| :709 | `getMainWindow,` | Yes |
| :720 | `getMainWindow,` | Yes |
| apps/ptah-electron/src/activation/post-window.ts:115 | `mainWindow.webContents.on('did-finish-load', () => {` | Yes |
| :123 | `mainWindow.webContents.openDevTools();` | Yes |
| :33 | `setMainWindow: (win: BrowserWindow) => void;` | No |
| :34 | `getMainWindow: () => BrowserWindow &#124; null;` | Yes |
| :57 | `const { container, resolvedStateStorage, setMainWindow, coordinator } =` | No |
| :7 | `import { createMainWindow } from '../windows/main-window';` | No |
| :84 | `const mainWindow =` | Yes |
| :85 | `options.getMainWindow() ?? createMainWindow(resolvedStateStorage);` | Yes |
| :86 | `setMainWindow(mainWindow);` | Yes |
| :91 | `mainWindow.webContents.once('did-finish-load', () =>` | Yes |
| :97 | `mainWindow.loadFile(rendererPath).catch((error: unknown) => {` | Yes |
| apps/ptah-electron/src/activation/recovery-mode-ipc.ts:94 | `sender.send('to-renderer', {` | No |
| apps/ptah-electron/src/activation/wire-runtime.ts:267 | `getMainWindow: () => BrowserWindow &#124; null;` | Yes |
| :362 | `const { container, getMainWindow, startupWorkspaceRoot, logsPath } = options;` | Yes |
| :445 | `createApplicationMenu(container, getMainWindow);` | Yes |
| apps/ptah-electron/src/activation/workspace-restore.ts:170 | `const mainWindow = getMainWindow();` | Yes |
| :171 | `if (mainWindow) {` | Yes |
| :172 | `mainWindow.webContents.send('to-renderer', {` | Yes |
| :185 | `const mainWindow = getMainWindow();` | Yes |
| :186 | `if (mainWindow) {` | Yes |
| :187 | `mainWindow.webContents.send('to-renderer', {` | Yes |
| :29 | `getMainWindow: () => BrowserWindow &#124; null,` | Yes |
| apps/ptah-electron/src/ipc/ipc-bridge.ts:129 | `webContents: {` | No |
| :267 | `sendToRenderer(message: unknown): boolean {` | No |
| :287 | `if (win.webContents.isDestroyed?.() === true) {` | No |
| :290 | `win.webContents.send('to-renderer', message);` | Yes |
| :308 | `const win = this.getWindow();` | Yes |
| :309 | `return win !== null && win.webContents.isDestroyed?.() !== true;` | No |
| :341 | `const win = this.getWindow();` | Yes |
| :419 | `if (!win &#124;&#124; win.webContents.isDestroyed?.() === true) {` | No |
| :430 | `win.webContents.send('to-renderer', singleMessage);` | Yes |
| :439 | `win.webContents.send('to-renderer', batchMessage);` | Yes |
| :494 | `const mainId = this.getWindow()?.webContents.id;` | Yes |
| :499 | `webContentsId: senderId,` | No |
| :504 | `webContentsIds: trustedIds,` | No |
| :514 | `return senderId === this.getWindow()?.webContents.id` | Yes |
| :523 | `′[IpcBridge] Dropped '${channel}' from webContents ${who}: not the main window's top frame on a trusted document, or its frame is gone (reload). Further dr` | No |
| :593 | `event.sender.send('to-renderer', {` | No |
| :626 | `event.sender.send('to-renderer', {` | No |
| :660 | `event.sender.send('to-renderer', {` | No |
| :732 | `this.sendToRenderer({` | No |
| :870 | `this.sendToRenderer({` | No |
| apps/ptah-electron/src/ipc/ipc-sender-policy.ts:23 | `readonly webContentsId: number;` | No |
| :36 | `readonly webContentsIds: readonly number[];` | No |
| :90 | `if (!trusted.webContentsIds.includes(sender.webContentsId)) return false;` | No |
| apps/ptah-electron/src/ipc/webview-manager-adapter.ts:110 | `const delivered = this.ipcBridge.sendToRenderer({ type, payload });` | No |
| :69 | `return this.ipcBridge.sendToRenderer({ type, payload });` | No |
| apps/ptah-electron/src/main.ts:139 | `let mainWindow: BrowserWindow &#124; null = null;` | Yes |
| :162 | `mainWindowId: mainWindow?.id ?? -1,` | Yes |
| :163 | `mainWindowDestroyed: mainWindow?.isDestroyed() ?? true,` | Yes |
| :188 | `window.webContents,` | No |
| :20 | `import { createMainWindow } from './windows/main-window';` | No |
| :275 | `const preparingWindow = createMainWindow(` | No |
| :278 | `mainWindow = preparingWindow;` | Yes |
| :303 | `boot = await bootstrapElectron(() => mainWindow, coordinator);` | Yes |
| :426 | `getMainWindow: () => mainWindow,` | Yes |
| :439 | `setMainWindow: (w) => {` | No |
| :440 | `mainWindow = w;` | Yes |
| :442 | `getMainWindow: () => mainWindow,` | Yes |
| :489 | `if (mainWindow) {` | Yes |
| :490 | `if (mainWindow.isMinimized()) mainWindow.restore();` | Yes |
| :491 | `mainWindow.focus();` | Yes |
| :495 | `if (BrowserWindow.getAllWindows().length === 0) {` | No |
| :496 | `mainWindow = createMainWindow(` | Yes |
| :502 | `mainWindow` | Yes |
| apps/ptah-electron/src/menu/application-menu.ts:197 | `win.webContents.send('rpc:invoke', {` | Yes |
| :283 | `win.webContents.send('to-renderer', { type, payload });` | Yes |
| apps/ptah-electron/src/preload.ts:69 | `ipcRenderer.on('to-renderer', (_event, message) => {` | No |
| apps/ptah-electron/src/services/diagnostics/process-lifecycle-recorder.ts:119 | `webContents: Pick<WebContents, 'on'>;` | No |
| :154 | `app.on('render-process-gone', (_event, webContents, details) => {` | No |
| :156 | `webContentsId: webContents.id,` | No |
| :157 | `url: safeUrl(webContents),` | No |
| :189 | `window.webContents.on('console-message', (details) => {` | No |
| :466 | `function safeUrl(webContents: Pick<WebContents, 'getURL'>): string {` | No |
| :468 | `return webContents.getURL();` | No |
| apps/ptah-electron/src/services/electron-browser-capabilities.ts:148 | `win.webContents.once('did-finish-load', () => {` | No |
| :152 | `win.webContents.once('did-fail-load', (_e, code, desc) => {` | No |
| :162 | `const title = win.webContents.getTitle();` | No |
| :163 | `const finalUrl = win.webContents.getURL();` | No |
| :446 | `url: this.window.webContents.getURL(),` | No |
| :447 | `title: this.window.webContents.getTitle(),` | No |
| :454 | `: this.window?.webContents.getURL();` | No |
| :522 | `this.window.webContents.debugger.attach('1.3');` | No |
| :542 | `this.window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));` | No |
| :543 | `this.window.webContents.debugger.on(` | No |
| :551 | `this.window.webContents.on('will-navigate', this.handleWillNavigate);` | No |
| :552 | `this.window.webContents.on('will-redirect', this.handleWillRedirect);` | No |
| :553 | `this.window.webContents.on(` | No |
| :566 | `this.window.webContents.removeListener(` | No |
| :570 | `this.window.webContents.removeListener(` | No |
| :574 | `this.window.webContents.removeListener(` | No |
| :613 | `return this.window.webContents.debugger.sendCommand(` | No |
| :726 | `this.window.webContents.removeListener(` | No |
| :730 | `this.window.webContents.removeListener(` | No |
| :734 | `this.window.webContents.removeListener(` | No |
| :738 | `this.window.webContents.debugger.detach();` | No |
| :761 | `: this.window?.webContents.getURL();` | No |
| apps/ptah-electron/src/services/platform/electron-platform-commands.ts:35 | `BrowserWindow.getFocusedWindow() &#124;&#124; BrowserWindow.getAllWindows()[0];` | Yes |
| :36 | `if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {` | No |
| :37 | `win.webContents.reload();` | No |
| apps/ptah-electron/src/windows/child-window-registry.ts:114 | `sender(webContentsId: number): ChildContext &#124; null {` | No |
| :115 | `const context = this.senders.get(webContentsId);` | No |
| :11 | `readonly webContents: {` | No |
| :123 | `allows(webContentsId: number, method: string): boolean {` | No |
| :124 | `const context = this.sender(webContentsId);` | No |
| :129 | `refusal(webContentsId: number, method: string, params: unknown): ChildRefusal &#124; null {` | No |
| :130 | `const context = this.sender(webContentsId);` | No |
| :136 | `observeResult(webContentsId: number, method: string, params: unknown, data: unknown): void {` | No |
| :137 | `const context = this.sender(webContentsId);` | No |
| :152 | `if (window.isDestroyed() &#124;&#124; window.webContents.isDestroyed?.() === true) continue;` | No |
| :154 | `window.webContents.send?.('to-renderer', visible);` | No |
| :164 | `allowsSender(webContentsId: number, mainWindowId: number &#124; undefined, method: string): boolean {` | No |
| :165 | `return mainWindowId !== undefined && webContentsId === mainWindowId &#124;&#124; this.allows(webContentsId, method);` | No |
| :70 | `const webContents = window.webContents;` | No |
| :71 | `const senderId = webContents.id;` | No |
| :78 | `webContents.once?.('destroyed', () => this.unregister(viewKind, instanceId, window));` | No |
| apps/ptah-electron/src/windows/display-window.ts:215 | `const main = this.options.getMainWindow();` | No |
| :271 | `child.webContents.on(` | No |
| :283 | `child.webContents.on('render-process-gone', (_event, details) => {` | No |
| :315 | `if (child && !child.webContents.isDestroyed()) {` | No |
| :316 | `child.webContents.send('to-renderer', {` | No |
| :339 | `return this.options.bridge.sendToRenderer({` | No |
| :375 | `this.options.bridge.sendToRenderer({` | No |
| :50 | `readonly webContents: {` | No |
| :84 | `export interface DisplayMainWindow {` | No |
| :94 | `sendToRenderer(message: unknown): boolean;` | No |
| :99 | `readonly getMainWindow: () => DisplayMainWindow &#124; null;` | No |
| apps/ptah-electron/src/windows/git-window.ts:101 | `const main = this.options.getMainWindow();` | No |
| :153 | `child.webContents.on('did-fail-load', (_event, code, description, _url, mainFrame) => {` | No |
| :156 | `child.webContents.on('render-process-gone', (_event, details) => broken('renderer is gone', details.reason));` | No |
| :15 | `import type { DisplayChildWindow, DisplayMainWindow, DisplayWindowIpcBridge } from './display-window';` | No |
| :177 | `if (!child &#124;&#124; child.webContents.isDestroyed()) return { accepted: false, scope: null };` | No |
| :180 | `child.webContents.send('to-renderer', { type: GIT_WINDOW_PUSH_TYPES.scope, payload: accepted });` | No |
| :196 | `return this.options.bridge.sendToRenderer({ type: GIT_WINDOW_PUSH_TYPES.setMode, payload: params });` | No |
| :216 | `this.options.bridge.sendToRenderer({ type: GIT_WINDOW_PUSH_TYPES.closed });` | No |
| :54 | `readonly getMainWindow: () => DisplayMainWindow &#124; null;` | No |
| apps/ptah-electron/src/windows/main-window.ts:100 | `mainWindow.on('close', () => {` | Yes |
| :101 | `const bounds = mainWindow.getBounds();` | Yes |
| :118 | `return mainWindow;` | Yes |
| :29 | `export function createMainWindow(` | No |
| :48 | `const mainWindow = new BrowserWindow({` | Yes |
| :67 | `installNavigationGuard(mainWindow);` | Yes |
| :70 | `mainWindow.webContents,` | Yes |
| :74 | `mainWindow.webContents.on('context-menu', (_event, params) => {` | Yes |
| :97 | `contextMenu.popup({ window: mainWindow });` | Yes |
| apps/ptah-electron/src/windows/window-guards.ts:80 | `window.webContents.on('will-frame-navigate', (event) => {` | No |
| :90 | `window.webContents.on('will-navigate', (event, targetUrl) => {` | No |
| :91 | `if (isSameDocumentNavigation(window.webContents.getURL(), targetUrl)) {` | No |
| :98 | `window.webContents.setWindowOpenHandler(({ url }) => {` | No |
| libs/backend/platform-electron/src/implementations/electron-host-attention-notifications.ts:135 | `this.capabilities.sendToRenderer?.({ type: MESSAGE_TYPES.ATTENTION_OPEN_TARGET, payload: route });` | No |
| :148 | `this.capabilities.sendToRenderer?.({ type: MESSAGE_TYPES.ATTENTION_OPEN_TARGET, payload: pending });` | No |
| :15 | `sendToRenderer?: (message: { type: string; payload: AttentionOpenTargetPayload }) => void;` | No |
| libs/backend/platform-electron/src/implementations/electron-user-interaction.ts:126 | `const win = this.getWindow();` | Yes |
| :140 | `const win = this.getWindow();` | Yes |
| :153 | `const win = this.getWindow();` | Yes |
| :166 | `const win = this.getWindow();` | Yes |
| :179 | `const win = this.getWindow();` | Yes |
| :199 | `win.webContents.send('show-quick-pick', {` | Yes |
| :208 | `const win = this.getWindow();` | Yes |
| :220 | `win.webContents.send('show-input-box', {` | Yes |
| :238 | `const win = this.getWindow();` | Yes |
| :248 | `const win = this.getWindow();` | Yes |
| :269 | `win?.webContents.send('progress-update', {` | Yes |
| :276 | `win?.webContents.send('progress-start', {` | Yes |
| :285 | `win?.webContents.send('progress-end', { id: progressId });` | Yes |
| :55 | `webContents: {` | No |

## 2. IPC and renderer environment

| Main channel | E source | Preload or use |
|---|---|---|
| rpc | ipc/ipc-bridge.ts:549, activation/bootstrap.ts:329, activation/recovery-mode-ipc.ts:70 | preload.ts:20–23 vscode.postMessage |
| get-state, set-state | ipc/ipc-bridge.ts:905,933, activation/recovery-mode-ipc.ts:60,67 | preload.ts:24–29 vscode.getState synchronous, setState fire and forget |
| get-startup-config | activation/startup-config-ipc.ts:33 | preload.ts:18–19,31–49 synchronous ptahConfig |
| clipboard:read-text, clipboard:write-text | activation/post-window.ts:75–79 | preload.ts:50–54 ptahClipboard.readText promise, writeText send |
| diag:cpu-profile | ipc/ipc-bridge.ts:983–999 | preload.ts:62–64 ptahDiag.captureCpuProfile promise |
| to-renderer (outbound) | ipc/ipc-bridge.ts:290 | preload.ts:69–71 synthetic message |

E/preload.ts:31–49 sets isVSCode false, isElectron true, dark theme, workspaceRoot, workspaceName, empty extensionUri/baseUri, iconUri, userIconUri, panelId electron-main, gpuCompositing, initialView, zoneChangeDetectionFallback and isDevInstance. Other outbound channels in §1 have no corresponding listener in this preload. Below are literal environment references including declarations and field reads. Indirect aliases can escape this index.

| File and line | Environment check or config access |
|---|---|
| libs/frontend/canvas/src/lib/canvas-rail/canvas-empty-board.component.ts:280 | `protected readonly isElectron = inject(VSCodeService).isElectron;` |
| :97 | `[attr.data-glass-surface]="isElectron ? null : 'chrome'"` |
| libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.ts:216 | `[attr.data-glass-surface]="isElectron ? null : 'chrome'"` |
| :300 | `readonly isElectron = inject(VSCodeService).isElectron;` |
| libs/frontend/chat-state/src/lib/active-workspace-tab-set.ts:11 | `if (!isVSCode &#124;&#124; !workspaceRoot?.trim()) return false;` |
| :6 | `isVSCode: boolean,` |
| libs/frontend/chat-state/src/lib/tab-manager.service.ts:1043 | `this.isVSCode,` |
| :275 | `return (window as Window & { ptahConfig?: { workspaceRoot?: string } })` |
| :276 | `.ptahConfig?.workspaceRoot;` |
| :279 | `private get isVSCode(): boolean {` |
| :281 | `(window as Window & { ptahConfig?: { isVSCode?: boolean } }).ptahConfig` |
| :282 | `?.isVSCode === true` |
| :735 | `const ptahConfig = (` |
| :737 | `ptahConfig?: {` |
| :743 | `).ptahConfig;` |
| :744 | `this._panelId = ptahConfig?.panelId;` |
| :754 | `const initialSessionId = ptahConfig?.initialSessionId;` |
| :760 | `ptahConfig?.initialSessionName &#124;&#124; undefined,` |
| :899 | `this.isVSCode,` |
| libs/frontend/chat-ui/src/lib/atoms/theme-toggle.component.ts:224 | `[class.electron-motion-menu]="isElectron"` |
| :229 | `@if (isElectron) {` |
| :257 | `[attr.role]="isElectron ? 'tabpanel' : null"` |
| :259 | `[attr.aria-labelledby]="isElectron ? surfaceTabId('themes') : null"` |
| :260 | `[hidden]="isElectron && activeSurface() !== 'themes'"` |
| :350 | `@if (isElectron) {` |
| :372 | `protected get isElectron(): boolean {` |
| :373 | `return this.vscodeService?.isElectron === true;` |
| :706 | `const cap = this.isElectron ? viewportCap : Math.min(viewportCap, this.rem(448));` |
| libs/frontend/chat-ui/src/lib/molecules/setup-plugins/setup-status.store.ts:240 | `if (this.vscode.config().isElectron) {` |
| libs/frontend/chat/src/lib/components/molecules/composer-controls/composer-voice-button.component.ts:29 | `@if (isElectron) {` |
| :70 | `readonly isElectron = inject(VSCodeService).isElectron;` |
| libs/frontend/chat/src/lib/components/molecules/send-to-messaging/send-to-messaging.component.ts:165 | `readonly isElectron = this.vscodeService.isElectron;` |
| :257 | `() => this.isElectron && this.unavailableReason() === null,` |
| :68 | `@if (isElectron) {` |
| libs/frontend/chat/src/lib/components/molecules/setup-plugins/chat-empty-state-screen.component.ts:100 | `@if (isElectron && vitals.resume(); as session) {` |
| :148 | `protected readonly isElectron = this.vscodeService.isElectron;` |
| libs/frontend/chat/src/lib/components/organisms/execution/workflow-card.component.ts:54 | `@if (isElectron) {` |
| :60 | `@if (!isElectron) {` |
| :80 | `readonly isElectron = inject(VSCodeService).isElectron;` |
| libs/frontend/chat/src/lib/components/organisms/message-bubble.component.ts:445 | `if (!this.vscode.isElectron) return null;` |
| libs/frontend/chat/src/lib/components/organisms/transcript/chat-transcript.component.ts:622 | `if (!this.vscodeService.isElectron) return EMPTY_ORDER_KEYS;` |
| :664 | `if (!this.vscodeService.isElectron) return NO_TURN_SNAPSHOTS;` |
| :851 | `enabled: this.vscodeService.isElectron,` |
| libs/frontend/chat/src/lib/components/organisms/transcript/testing/transcript-spec-harness.ts:107 | `isElectron: true,` |
| libs/frontend/chat/src/lib/components/templates/app-shell.component.html:119 | `[class.hidden]="isElectron"` |
| :123 | `@if (!isElectron) {` |
| :214 | `@if (!isElectron) {` |
| :233 | `@if (!isElectron) {` |
| :309 | `@if (!isElectron) {` |
| :92 | `@if (!isElectron) {` |
| libs/frontend/chat/src/lib/components/templates/app-shell.component.ts:256 | `readonly isElectron = this.vscodeService.isElectron;` |
| libs/frontend/chat/src/lib/components/templates/chat-view.component.ts:248 | `inject(VSCodeService).isElectron` |
| libs/frontend/chat/src/lib/services/change-set/change-set-actions.service.ts:102 | `if (this.vscode.isElectron) {` |
| :119 | `if (this.vscode.isElectron) {` |
| :71 | `if (this.vscode.isElectron) {` |
| libs/frontend/chat/src/lib/services/chat-tab-route-sync.service.ts:82 | `private readonly isElectron = inject(VSCodeService).isElectron;` |
| :98 | `() => !this.isElectron &#124;&#124; this.tabManager.activeWorkspacePath$() !== null,` |
| libs/frontend/chat/src/lib/services/display-window/display-window-sync.service.ts:160 | `if (this.vscode.isElectron) void this.restoreStatus();` |
| :178 | `if (!this.vscode.isElectron &#124;&#124; !source.dock.tab(request.tabId).open) return;` |
| libs/frontend/chat/src/lib/services/file-link-router.service.ts:159 | `if (this.vscode.isElectron) {` |
| libs/frontend/chat/src/lib/services/git-window/git-window-sync.service.ts:122 | `if (this.vscode.isElectron) this.zone.runOutsideAngular(() => void this.restoreStatus());` |
| libs/frontend/chat/src/lib/services/message-sender.service.ts:1214 | `...(this.vscodeService.isElectron ? { ptahUiFence: true } : {}),` |
| :819 | `...(this.vscodeService.isElectron ? { ptahUiFence: true } : {}),` |
| :989 | `...(this.vscodeService.isElectron ? { ptahUiFence: true } : {}),` |
| libs/frontend/chat/src/lib/services/provider-carry-over-launch.ts:194 | `...(ctx.vscode.isElectron ? { ptahUiFence: true } : {}),` |
| libs/frontend/chat/src/lib/services/vitals/recent-workspaces.store.ts:53 | `if (!this.vscode.isElectron) return VITALS_EMPTY;` |
| libs/frontend/chat/src/lib/services/vitals/workspace-vitals.store.ts:180 | `private readonly isElectron = inject(VSCodeService).isElectron;` |
| :236 | `if (active === null) return this.isElectron ? VITALS_LOADING : VITALS_EMPTY;` |
| libs/frontend/chat/src/lib/settings/advanced-settings.component.ts:305 | `if (this.vscodeService.isElectron) {` |
| :345 | `if (this.vscodeService.isElectron) {` |
| libs/frontend/chat/src/lib/settings/providers/app-scope-label.ts:18 | `export function appScopeName(isElectron: boolean): AppScopeName {` |
| :19 | `return isElectron` |
| :26 | `return appScopeName(inject(VSCodeService).isElectron === true);` |
| libs/frontend/chat/src/lib/settings/providers/main-agent-reassign-popover.component.ts:172 | `private readonly accountsAvailable = inject(VSCodeService).isElectron;` |
| libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts:654 | `protected readonly accountsAvailable = inject(VSCodeService).isElectron;` |
| libs/frontend/chat/src/lib/settings/ptah-ai/claude-lane-account-cell.component.ts:172 | `private readonly available = inject(VSCodeService).isElectron;` |
| libs/frontend/chat/src/lib/settings/search-voice-settings.component.ts:42 | `@if (isElectron) {` |
| :51 | `readonly isElectron = this.vscodeService.isElectron;` |
| libs/frontend/chat/src/lib/settings/settings.component.html:127 | `@if (activeSettingsTab() === 'matrix' && isElectron) {` |
| :174 | `@if (isElectron) {` |
| libs/frontend/chat/src/lib/settings/settings.component.ts:176 | `...(this.vscodeService.isElectron` |
| :262 | `this.isElectron` |
| :268 | `readonly isElectron = this.vscodeService.isElectron;` |
| :270 | `readonly appLabel = this.isElectron ? 'Desktop' : 'VS Code';` |
| :277 | `if (this.isElectron) this.appState.openOnboardingReady();` |
| :333 | `this.isElectron &&` |
| libs/frontend/chat/src/lib/update-dialog/update-dialog.component.ts:102 | `readonly isElectron = computed(() => this.vscodeService.isElectron);` |
| :48 | `@if (isElectron() && dialogOpen()) {` |
| libs/frontend/chat/src/lib/update-dialog/update-dialog.service.ts:63 | `if (!this.vscodeService.isElectron) {` |
| libs/frontend/command-center/src/lib/components/command-center-page.component.html:215 | `[attr.data-glass-surface]="isElectron ? null : 'chrome'"` |
| libs/frontend/command-center/src/lib/components/command-center-page.component.ts:242 | `protected readonly isElectron = inject(VSCodeService).isElectron;` |
| :247 | `protected readonly displayDock: DisplayDockState &#124; null = this.isElectron` |
| :250 | `private readonly displayWindow = this.isElectron` |
| libs/frontend/command-center/src/lib/components/command-dock.component.ts:123 | `[attr.data-glass-surface]="isElectron ? null : 'chrome'">` |
| :182 | `protected readonly isElectron = inject(VSCodeService).isElectron;` |
| libs/frontend/command-center/src/lib/components/command-rail-display.component.ts:370 | `protected readonly desktop = inject(VSCodeService).isElectron;` |
| libs/frontend/core/src/lib/routing/review-surface-availability.ts:5 | `host: Pick<VSCodeService, 'isElectron'>,` |
| :7 | `return host.isElectron;` |
| libs/frontend/core/src/lib/services/app-state.service.ts:787 | `ptahConfig?: {` |
| :792 | `const workspaceRoot = windowWithState.ptahConfig?.workspaceRoot;` |
| :793 | `const workspaceName = windowWithState.ptahConfig?.workspaceName;` |
| libs/frontend/core/src/lib/services/boot-status.service.ts:208 | `private readonly isElectron: boolean;` |
| :213 | `this.isElectron = this.vscode.isElectron;` |
| :215 | `if (!this.isElectron) return;` |
| :368 | `if (!this.isElectron &#124;&#124; this.watchdog !== null) return;` |
| libs/frontend/core/src/lib/services/claude-ambient-status.service.ts:56 | `private readonly enabled = inject(VSCodeService).isElectron;` |
| libs/frontend/core/src/lib/services/cli-setup.service.ts:129 | `return this.vscode.isElectron;` |
| libs/frontend/core/src/lib/services/codex-readiness.service.ts:33 | `private readonly enabled = inject(VSCodeService).isElectron;` |
| libs/frontend/core/src/lib/services/codex-sign-in.service.ts:43 | `if (!this.vscode.isElectron &#124;&#124; this.disposed &#124;&#124; message.type !== MESSAGE_TYPES.AUTH_CODEX_LOGIN_STATUS) return;` |
| :57 | `if (!this.vscode.isElectron &#124;&#124; this.disposed) return;` |
| :94 | `if (!this.vscode.isElectron &#124;&#124; this.disposed) return;` |
| libs/frontend/core/src/lib/services/electron-layout.service.ts:166 | `if (!this.vscodeService.isElectron) return;` |
| :185 | `if (this.vscodeService.isElectron) {` |
| :94 | `private readonly _workspaceResolved = signal(!this.vscodeService.isElectron);` |
| libs/frontend/core/src/lib/services/provider-accounts-state.service.ts:170 | `private readonly enabled = inject(VSCodeService).isElectron;` |
| libs/frontend/core/src/lib/services/providers-settings-state.service.ts:210 | `private readonly accounts = inject(VSCodeService).isElectron` |
| libs/frontend/core/src/lib/services/vscode.service.ts:10 | `isVSCode: boolean;` |
| :143 | `if (ptahWindow.ptahConfig) {` |
| :144 | `this._config.set(ptahWindow.ptahConfig);` |
| :146 | `console.warn('VSCodeService: VS Code API found but no ptahConfig');` |
| :155 | `if (config.isElectron) {` |
| :186 | `get isElectron(): boolean {` |
| :187 | `return this._config().isElectron === true;` |
| :234 | `if (this.config().isElectron) {` |
| :25 | `isElectron?: boolean;` |
| :285 | `const currentState = config.isElectron` |
| :290 | `if (config.isElectron) {` |
| :51 | `ptahConfig?: WebviewConfig;` |
| :86 | `isVSCode: false,` |
| :95 | `isElectron: false,` |
| libs/frontend/cron-scheduler-ui/src/lib/components/cron-scheduler-tab.component.ts:159 | `public readonly isElectron = computed(` |
| :160 | `() => this.vscodeService.config()?.isElectron === true,` |
| :199 | `if (this.isElectron()) {` |
| :47 | `@if (!isElectron()) {` |
| libs/frontend/dashboard/src/lib/services/thoth-status.service.ts:221 | `const isElectron = this.vscode.config()?.isElectron === true;` |
| :223 | `const cronFallback: ThothCronSummary = isElectron` |
| :226 | `const gatewayFallback: ThothGatewaySummary = isElectron` |
| :270 | `const isElectron = this.vscode.config()?.isElectron === true;` |
| :278 | `const cronPromise = isElectron` |
| :281 | `const gatewayPromise = isElectron` |
| :319 | `if (this.vscode.config()?.isElectron !== true) {` |
| libs/frontend/git-ui/src/lib/services/git-dock-scope.store.ts:313 | `() => this.source !== null && this.vscode.config().isElectron === true,` |
| libs/frontend/git-ui/src/lib/services/git-root-watch-lease.service.ts:76 | `if (this.destroyed &#124;&#124; this.vscode.config().isElectron !== true) return;` |
| libs/frontend/marketplace/src/lib/data/marketplace-inventory.store.ts:634 | `if (this.destroyed &#124;&#124; !this.vscode.isElectron) return;` |
| :762 | `if (!this.vscode.isElectron) return NO_LIBRARY_COPIES;` |
| libs/frontend/marketplace/src/lib/external-marketplaces.component.ts:462 | `[showLibraryNotice]="isElectron()"` |
| :503 | `[showLibraryNotice]="isElectron()"` |
| :625 | `protected readonly isElectron = computed(() => this.vscode.isElectron);` |
| libs/frontend/marketplace/src/lib/harness/harness-health-badge.component.ts:174 | `[canOpenDivergedClones]="isElectron()"` |
| :248 | `protected readonly isElectron = computed(() => this.vscodeService.isElectron);` |
| libs/frontend/marketplace/src/lib/pages/skills/installed-skills-page.component.ts:163 | `@if (isElectron()) {` |
| :577 | `protected readonly isElectron = computed(() => this.vscode.isElectron);` |
| libs/frontend/marketplace/src/lib/services/library-change-feed.ts:56 | `if (!this.vscode.isElectron) return;` |
| libs/frontend/marketplace/src/lib/shell/marketplace-shell.component.ts:183 | `protected readonly showBack = computed(() => !this.vscode.isElectron);` |
| libs/frontend/memory-curator-ui/src/lib/components/memory-curator-tab.component.ts:221 | `public readonly isElectron = computed(` |
| :222 | `() => this.vscodeService.config()?.isElectron === true,` |
| :227 | `this.isElectron() &&` |
| :295 | `if (!this.isElectron()) return;` |
| :304 | `if (!this.isElectron()) return;` |
| :316 | `if (!this.isElectron()) return;` |
| :341 | `if (!this.isElectron()) return;` |
| :367 | `if (!this.isElectron()) return;` |
| :85 | `@if (!isElectron()) {` |
| libs/frontend/messaging-gateway-ui/src/lib/components/messaging-gateway-tab.component.ts:360 | `public get isElectron(): boolean {` |
| :361 | `return this.vscode.isElectron;` |
| :365 | `if (!this.isElectron) return;` |
| :71 | `@if (!isElectron) {` |
| libs/frontend/onboarding/src/lib/first-run/onboarding-first-run.guard.ts:23 | `if (!inject(VSCodeService).isElectron) return true;` |
| libs/frontend/onboarding/src/lib/home/onboarding-home.component.ts:398 | `if (this.workspace.isElectron) await this.workspace.openFolder();` |
| libs/frontend/onboarding/src/lib/ready/onboarding-ready-host.guard.ts:10 | `inject(VSCodeService).isElectron &#124;&#124;` |
| libs/frontend/onboarding/src/lib/ready/provider-readiness.store.ts:30 | `readonly available = inject(VSCodeService).isElectron;` |
| libs/frontend/onboarding/src/lib/shell/onboarding-workspace.store.ts:42 | `readonly isElectron = this.vscode.config().isElectron;` |
| :44 | `this.isElectron ? this.layout.workspaceFolders() : [],` |
| :47 | `this.isElectron ? this.layout.activeWorkspace() : null,` |
| :50 | `this.isElectron ? this.layout.activeWorkspaceIndex() : -1,` |
| :53 | `this.isElectron` |
| :59 | `!this.isElectron &#124;&#124;` |
| :64 | `() => this.isElectron && this.readyForActivePath() && !this.switching(),` |
| libs/frontend/onboarding/src/lib/shell/workspace-header.component.ts:31 | `@if (store.isElectron) {` |
| libs/frontend/setup-wizard/src/lib/components/agent-next-steps.component.ts:156 | `protected readonly isElectron = inject(VSCodeService).isElectron === true;` |
| :189 | `libraryReachable(this.isElectron, this.result()?.target),` |
| :68 | `[isElectron]="isElectron"` |
| libs/frontend/setup-wizard/src/lib/components/completion/outcome-rows.ts:25 | `isElectron: boolean,` |
| :28 | `if (!isElectron &#124;&#124; !target) return false;` |
| libs/frontend/setup-wizard/src/lib/components/completion/outcome-summary.component.ts:151 | `public readonly isElectron = input(true);` |
| :159 | `libraryReachable(this.isElectron(), this.target()),` |
| :201 | `return this.isElectron()` |
| libs/frontend/setup-wizard/src/lib/services/setup-generation-open.handler.ts:45 | `this.vscode.config().isVSCode,` |
| libs/frontend/skill-synthesis-ui/src/lib/components/clones/skill-clones-view.component.ts:182 | `@if (!isElectron()) {` |
| :627 | `if (!changed &#124;&#124; !this.isElectron()) return;` |
| :659 | `public readonly isElectron = computed(` |
| :660 | `() => this.vscodeService.config()?.isElectron === true,` |
| :769 | `() => this.isElectron() && this.currentKind() === 'agent',` |
| :819 | `if (!this.isElectron()) return;` |
| libs/frontend/skill-synthesis-ui/src/lib/components/skill-synthesis-tab.component.ts:142 | `public readonly isElectron = computed(` |
| :143 | `() => this.vscodeService.config()?.isElectron === true,` |
| :158 | `if (!this.isElectron()) return;` |
| :33 | `@if (!isElectron()) {` |
| libs/frontend/thoth-shell/src/lib/components/thoth-shell.component.ts:416 | `public readonly isElectron = computed(` |
| :417 | `() => this.vscodeService.config()?.isElectron === true,` |
| libs/frontend/webview-e2e-harness/src/lib/scenarios/marketplace/marketplace.fixtures.ts:39 | `isVSCode: false,` |
| :40 | `isElectron: true,` |
| :61 | `isVSCode: true,` |
| :83 | `(window as unknown as { ptahConfig?: unknown }).ptahConfig = cfg;` |
| libs/frontend/webview-e2e-harness/src/lib/scenarios/plan-limits/plan-limits.fixtures.ts:85 | `const w = window as unknown as { ptahConfig?: Record<string, unknown> };` |
| :86 | `w.ptahConfig = { ...(w.ptahConfig ?? {}), ...extra };` |
| libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-advanced-search-voice.reach.ts:179 | `const electron = await isElectron(page);` |
| :18 | `export const isElectron = async (page: Page): Promise<boolean> => (await page.locator('ptah-electron-shell').count()) > 0;` |
| libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-advanced.entries.ts:13 | `closeDrawers, dismissToast, expectSavedThenUndo, expectWrite, isElectron, promptDetailsButton, remountTab, styleRow, throughAsvVariant, withAsvChange,` |
| :23 | `const electron = await isElectron(page);` |
| libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-search-voice.entries.ts:13 | `asvState, chooseVoiceProvider, closeDrawers, dismissToast, expectSavedThenUndo, expectWrite, isElectron, openVoiceDrawer,` |
| :24 | `if (!(await isElectron(page))) {` |
| libs/frontend/webview-e2e-harness/src/lib/scenarios/vscode-shell/vscode-host.ts:19 | `const w = window as unknown as { ptahConfig?: unknown };` |
| :21 | `w.ptahConfig = {` |
| :22 | `isVSCode: true,` |
| apps/ptah-extension-webview/src/app/app.html:55 | `@else if (isReady()) { @if (isElectron()) {` |
| apps/ptah-extension-webview/src/app/app.ts:58 | `public readonly isElectron = signal(this.vscodeService.isElectron);` |
| apps/ptah-extension-webview/src/app/electron-only-surface.guard.ts:20 | `inject(VSCodeService).isElectron;` |
| apps/ptah-extension-webview/src/app/initial-navigation.ts:102 | `const hostInitialView = hostWindow.ptahConfig?.initialView;` |
| :28 | `ptahConfig?: { initialView?: string &#124; null };` |
| apps/ptah-extension-webview/src/app/zone-change-detection.ts:10 | `ptahConfig?: { zoneChangeDetectionFallback?: unknown };` |
| :12 | `).ptahConfig;` |
| apps/ptah-extension-webview/src/main.ts:5 | `ptahConfig?: unknown;` |

## 3. Host desktop RPC effects

Verified static surface of **534** entries counting “: true” in libs/shared/src/lib/types/rpc.types.ts:3852–4420. **13** methods below have identifiable native effects, counting each open and close separately. This is a lower bound. The manifest checks ownership and gates registration by host capabilities (B/rpc-handlers/src/lib/host-profile/manifest.ts:619–645,678–687). Neither the live registration count nor every transitive provider callback was verified.

| RPC | Source | API | Remote effect |
|---|---|---|---|
| settings:export, settings:import | H/settings-rpc.handlers.ts:270,324 | save/open dialog | Host chooses output or input |
| quality:export | H/quality-rpc.handlers.ts:252 | save dialog | Host file |
| enhancedPrompts:download | H/enhanced-prompts-rpc.handlers.ts:1051 | save dialog | Host file |
| file:save-dialog | H/file-rpc.handlers.ts:117 | save dialog | Host file |
| workspace:addFolder | H/workspace-rpc.handlers.ts:210,226 | open dialog | Host folder picker |
| artifacts:openLink | H/artifact-rpc.handlers.ts:86 | shell.openExternal | Host default browser |
| db:openBindingFolder | H/persistence-rpc.handlers.ts:194,255 | shell.openExternal | Host file manager |
| displayWindow:open, displayWindow:close | H/display-window-rpc.handlers.ts:114,121 | BrowserWindow | Host display child |
| gitWindow:open, gitWindow:close | H/git-window-rpc.handlers.ts:32,38 | BrowserWindow | Host Git child |
| command:execute | H/command-rpc.handlers.ts:37,61,78 and E/services/platform/electron-platform-commands.ts:30–49,92–95 | reloadWindow, app.relaunch/quit fallback | Reloads desktop or restarts app for allowed reload command |

Bindings at E/activation/bootstrap.ts:335,375–398 and E/services/platform/electron-save-dialog.ts:33. Additional effects outside that count include child state/scope pushes (E/windows/display-window.ts:316, git-window.ts:180), MCP directory external navigation (H/mcp-directory-rpc.handlers.ts:251), Notification and clipboard capabilities (bootstrap above). Clipboard also bypasses RPC (§2). No direct handler identified for nativeTheme, desktopCapturer or systemPreferences. Voice uses client navigator.mediaDevices.getUserMedia (libs/frontend/command-center/src/lib/voice/pcm-capture.ts:39).

## 4. Servers and credentials

| Layer | Listener | Credential and storage |
|---|---|---|
| B/vscode-lm-tools/src/lib/code-execution/mcp-http | http-mcp-server.service.ts:28,304,329 Node HTTP default 51820, http-server.handler.ts:181 localhost | mcp-caller-token-registry.ts:10–11,92–111,414–423 generates 32 random bytes base64url, timingSafeEqual, legacy hashes via IStateStorage, no new persistent tokens |
| B/worker-runtime/src/lib (server), B/remote-machines/src/lib (client) | worker-server.ts:1–2,30–33,46–61 Node HTTP and ws, 127.0.0.1 default or ::1 only, 41873, checks Host and rejects any Origin | pairing-window.ts:111 salted digest timingSafeEqual. token-store.ts:71,93–97,174 random 32-byte base64url secret, digest comparison timingSafeEqual, atomic JSON. Client machine-token-store.ts:26,166–185 storeProtected or store with plaintext risk |
| B/messaging-gateway/src/lib | binding.store.ts:52,128–131 injected SqliteConnectionService, pairing occurs in gateway logic without a dedicated listener here | randomUUID binding and randomInt(100000,1000000) code inserted into SQLite, gateway.service.ts:249,1081–1089 length check and timingSafeEqual. Production ~/.ptah/state/ptah.sqlite differs from development (B/persistence-sqlite/src/lib/db-path.ts:12,30) |

Root package.json:149 declares ws ^8.21.0. This is a range, not a verified packaged version.

## 5. Permission levels

libs/frontend/core/src/lib/services/autopilot-state.service.ts:298 calls **config:autopilot-toggle**. H/config-rpc.handlers.ts:361–390 accepts enabled, permissionLevel and optional sessionId, validates ask/auto-edit/yolo/plan and maps disabled to ask. Lines 390–454 update runtime or saved autopilot.permissionLevel and the permission handler. config:autopilot-get reads it at 515–529. The saved value can already be yolo (B/rpc-handlers/src/lib/chat/codex-host/codex-saved-permission-level.ts:13–19). Child launch also consumes a level (chat/session/chat-session.service.ts:1703,1753–1760). These are distinct from a new explicit selection. No proof that the toggle exhausts all indirect configuration writes.

## 6. Renderer loading

W/project.json:14–31 and W/src/index.html:6 define dist/apps/ptah-extension-webview and base /. apps/ptah-electron/scripts/copy-renderer.js:25,102–119,159–180,210 takes its browser/ subtree, lifts inline scripts, changes base to ./ and inserts a CSP meta with script-src and connect-src 'self'. apps/ptah-electron/project.json:497–511,530,553 shows the copy/watch workflow. E/activation/post-window.ts:97 uses loadFile (file URL), as does E/windows/child-window-registry.ts:82 with query parameters. No HTTP header is supplied by loadFile.

HTTP equivalent content includes renderer/index.html at the mount root, referenced scripts including extracted scripts and lazy chunks, styles, fonts, media, assets/pierre, assets/command-center and ./images/ptah-icon.webp and ./images/user-icon.png (E/preload.ts:39–40). Physical image presence was not checked. The separate preparing/recovery document uses E/main.ts:289,344,503 and E/assets/preparing-workspace.html:11–12 with sibling CSS and JS. Its JS:200–202 rejects nonempty origins.

## 7. Message flow and size

libs/frontend/core/src/lib/services/claude-rpc.service.ts:165,190–206 creates a correlationId and tracks pending calls with timeout cleanup. E/ipc/ipc-bridge.ts:13–16,549–574,609–636,650–660 accepts {type:'rpc:call',payload:{method,params,correlationId}}, also flat input and requestId fallback. The requester receives {type:'rpc:response',correlationId,success,data,error,errorCode} with optional cause and blockingCell. Methodless messages follow separate handling at 681 onward, including reload at 877. Streaming uses single pushes or {type:'batch',payload:{events}} (415–445 and libs/shared/src/lib/types/messages/message-constants.ts:322).

chat:history-page (libs/shared/src/lib/types/rpc.types.ts:1302) defaults to 250 events per older page (B/rpc-handlers/src/lib/chat/session/chat-history-read.service.ts:146). libs/shared/src/lib/utils/history-page.utils.ts:4–18 gives 250 initial, 2000 maximum requested, with whole-turn overrun possible. At an illustrative 1 KiB serialized per event, 250 events take about 250 KiB before envelope overhead. No observed typical byte size or hard byte ceiling established.

## 8. Tailscale CLI

S1–S4 describe the current Serve command family (syntax changed in 1.52). Replace PORT with the loopback listener number. Commands shown without privilege wrappers. No commands were executed.

```sh
tailscale version
tailscale status --json
tailscale serve status --json
tailscale serve --bg --https=443 http://127.0.0.1:PORT
tailscale serve status --json
# Only for the unchanged root mapping created above
tailscale serve --bg --https=443 http://127.0.0.1:PORT off
```

- Version success establishes a runnable CLI. Missing executable, daemon failure, permission denial and signed-out state are distinct. Inspect BackendState (S6). Running indicates an active backend, NeedsLogin requires authentication, NeedsMachineAuth requires approval and Stopped is inconclusive about credentials. None establishes Serve permission.
- Serve terminates HTTPS for the node DNS name. Tailnet access rules apply. Certificate enablement or admin consent can interrupt setup. Background configuration persists beyond the launching process. Funnel exposes a public endpoint. A previous Funnel or Serve mapping on the same port matters (S1–S3).
- S2 documents retaining original flags for off, with target optional. Include any original --set-path too. The command identifies a route, with no documented ownership check. If the mapping changed, removal can affect another application. Reset clears unrelated configuration. JSON and human status views can differ.
- Linux may require sudo unless the daemon has delegated control via `sudo tailscale set --operator=USERNAME` (S5). S3 uses sudo and explicitly directs Windows users to an Administrator terminal. On macOS CLI availability depends on the distribution and PATH (S4). The documented sudo examples do not establish a universal elevation requirement for GUI-backed macOS clients. No OS matrix was exercised.
- S1 documents Tailscale-User-Login, Tailscale-User-Name and Tailscale-User-Profile-Pic. Serve removes incoming identity headers and supplies available user identity. Tagged devices may lack user identity. Direct local HTTP connections bypass that sanitization, so localhost callers can supply equivalent headers. These headers alone cannot prove device pairing.
- WebSocket upgrades are expected through the HTTP reverse proxy based on S7 using Go httputil.ReverseProxy and S8 upgrade handling. This is source-based inference, without a Ptah WSS test or explicit KB compatibility guarantee.

## 9. Risks

Inferred from §§1–8 and S9.

- A malicious webpage can attempt loopback HTTP requests or WebSocket handshakes. Loopback binding alone establishes neither Origin nor Host. DNS rebinding, cross-site WebSocket hijacking and CSRF are separate from tailnet authentication. The worker rejects even legitimate browser origins.
- Device revocation may leave existing streams alive. Pairing codes have a small search space. Token leakage via URLs, logs or injected scripts has desktop-level consequences. Serve may outlive Ptah and proxy to a later process reusing its port.
- Event fan-out can expose another client's session data. Correlation IDs route replies only within the originating client. Reconnects may lose batches or duplicate side effects. Active workspace state and fixed panel identity can overwrite another client's UI (§2 and H/workspace-rpc.handlers.ts:374–446).
- A WebSocket cannot synchronously fetch getState or startup config. Late initialization can change initialView, zone selection, theme and workspace defaults. Ordinary postMessage fails the preparing shell origin test. Native window navigation guards do not travel with HTML (E/windows/window-guards.ts:95–99).
- Relative assets depend on mount path and trailing slash. CSP may block inline bootstrap and socket destinations. No served header policy was available for review. Browser drag/drop files do not imply usable host paths (compare H/workspace-rpc.handlers.ts:274). Clipboard and microphone rights belong to the requesting browser context. A missing native dialog can leave the remote user waiting.
- Desktop authority means host file and command effects remain significant even without explicit yolo selection. Already-running yolo sessions, methodless traffic and saved configuration differ from new selections.

## Options

| Existing precedent | Fit | Cost or failure |
|---|---|---|
| Electron IPC | Existing method dispatch | Browser has no trusted webContents (§1) |
| Worker socket | Loopback, credentials and revocation precedent | Browser Origin rejected (§4) |
| Serve | Private HTTPS (§8) | Persistent route and OS permissions |

## Disagreements

E/ipc/ipc-bridge.ts:8 accurately describes replies but omits the separate push path at 268–290. The remote-machines library is the client side of the worker listener. The actual server is in worker-runtime (§4). The CLI examples use elevated shells while Linux supports delegation (§8).

## Sources

External references are undated here unless marked. KB links can redirect to the current docs.

1. S1 https://tailscale.com/kb/1312/serve
2. S2 https://tailscale.com/kb/1242/tailscale-serve (validated 2026-01-26)
3. S3 https://tailscale.com/docs/reference/examples/serve
4. S4 https://tailscale.com/kb/1080/cli
5. S5 https://tailscale.com/docs/reference/troubleshooting/linux/linux-operator-permission
6. S6 https://github.com/tailscale/tailscale/blob/main/ipn/ipnstate/ipnstate.go#L38-L41
7. S7 https://github.com/tailscale/tailscale/blob/main/ipn/ipnlocal/serve.go#L938-L966
8. S8 https://go.dev/src/net/http/httputil/reverseproxy.go
9. S9 https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html

## Decisions

- Count shared keys and traced effects separately from runtime registration. Host gates in §3 make a live count configuration-dependent. Reversible with a runtime inventory.
- Use literal production references including declarations instead of claiming complete alias tracking. The §1 and §2 tables can be narrowed by a call-graph audit. No implementation decision taken.

## Open questions

- Which gated methods and indirect desktop effects are active in each packaged profile?
- How large are actual serialized history tails and oversized turns?
- How should the no-selection rule apply to an existing desktop yolo session?
- Do supported macOS variants require elevation, and does the deployed Serve version preserve upgrades and unrelated path mappings?
