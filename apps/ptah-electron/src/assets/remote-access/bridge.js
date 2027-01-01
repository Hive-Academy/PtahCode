/*
 * Ptah remote access browser bridge (TASK_2026_2458 P1, implementation plan 4.13.2).
 *
 * The host injects this classic script into the browser variant of the renderer
 * index.html only (`http/renderer-html.ts`), as the first script, with the
 * Angular module list in `data-ptah-modules`. The Electron renderer never loads
 * it: the desktop window keeps `preload.ts`.
 *
 * It gives the renderer the preload API shape over one WebSocket:
 * - `window.vscode.postMessage/getState/setState`, `window.ptahClipboard` and
 *   `window.ptahUpload.upload(file, kind, signal?)` (RT-06 `POST /api/upload`),
 *   defined synchronously, before any other script.
 * - `{ type: 'auth', v: 1, token }` as the first frame. `auth:ok` carries the
 *   startup config, which becomes `window.ptahConfig` before Angular loads.
 * - Host pushes become `message` events with an empty origin, like
 *   `preload.ts`. Pushes before the main module load are queued.
 * - Close handling follows the close-code table (plan 4.3.3, design 6.2).
 *   An explicit close code always wins. Only an ambiguous failure runs the
 *   session check (`GET /api/session`).
 * - The U4 connection overlay (design 6.1). DOM writes use textContent and
 *   attributes only.
 *
 * The bridge is the only reader and deleter of the device token. `pair.js` is
 * the only writer. The token goes only into the auth frame and the
 * Authorization header of the session check and of the upload request: never a
 * URL, cookie, log, error message, return value or the webview state.
 *
 * The constants below repeat `libs/backend/remote-access/src/lib/remote-access.constants.ts`
 * and `ws/frames.ts`. `remote-access/browser/asset-parity.spec.ts` keeps them equal.
 * `UPLOAD_EXTENSION_PATTERN` repeats `store/remote-upload-store.ts`;
 * `remote-access/browser/bridge.spec.ts` keeps it equal.
 */
(function () {
  'use strict';

  const REMOTE_CLOSE = {
    PROTOCOL: 4400,
    UNAUTHORIZED: 4401,
    SLOW_CLIENT: 4408,
    DISABLED: 4410,
    TOO_MANY: 4429,
    OPENED_ELSEWHERE: 4411,
    MESSAGE_TOO_BIG: 1009,
  };
  const UNAUTHORIZED_REASONS = [
    'expired',
    'revoked',
    'invalid',
    'auth-required',
    'auth-timeout',
  ];
  const MAX_PAYLOAD_BYTES = 33554432;
  const STORAGE_KEYS = {
    token: 'ptah.remote.deviceToken.v1',
    state: 'ptah.remote.webviewState.v1',
  };
  /** Unsent chat text that the renderer keeps in this browser, one key per chat. */
  const DRAFTS_KEY_PREFIX = 'ptah.remote.drafts.v1.';
  /** The random id that only pair.js writes; the renderer derives the draft key prefix from it and the token. */
  const PAIRING_ID_KEY = 'ptah.remote.pairingId.v1';
  const PROTOCOL_VERSION = 1;
  const FRAME_TYPES = {
    auth: 'auth',
    authOk: 'auth:ok',
    rpcCall: 'rpc:call',
    rpcResponse: 'rpc:response',
    ping: 'remote:ping',
    pong: 'remote:pong',
  };
  const REMOTE_PING = {
    feature: 'ping',
    wakeBurstMs: 250,
    minIntervalMs: 1250,
    timeoutMinMs: 4000,
    timeoutInitialMs: 5000,
    timeoutMaxMs: 8000,
    timeoutMultiplier: 3,
    stormCooldownMs: 30000,
  };
  const RECONNECT_MESSAGE_TYPE = 'remote:reconnected';
  const PANEL_ID = 'ptah.panel.remote';
  const UPLOAD_EXTENSION_PATTERN = /^[a-z0-9]{1,10}$/;
  const UPLOAD_KINDS = ['image', 'file'];

  /** Per-tab flags (sessionStorage) for the "reload once" rows of the close table. */
  const RELOAD_FLAGS = {
    protocol: 'ptah.remote.reloadOnce.protocol.v1',
    tooBig: 'ptah.remote.reloadOnce.tooBig.v1',
  };
  /** Per-tab flag: the last close was the desktop app quitting (close 4410, reason 'quit'). */
  const HOST_QUIT_FLAG = 'ptah.remote.hostQuit.v1';
  /** Per-tab start of the current run of session-check 403s after a quit. */
  const FIRST_403_KEY = 'ptah.remote.firstForbidden.v1';
  /** The quit time counts as a restart for this long (a restart, not an old quit). */
  const HOST_QUIT_TTL_MS = 30 * 60 * 1000;
  /** After a quit, session-check 403s count as unreachable for this long (host still starting). */
  const HOST_QUIT_FORBIDDEN_GRACE_MS = 3 * 60 * 1000;
  const HOST_QUIT_REASON = 'quit';
  const RESTARTED_PAIR_REASON = 'restarted';
  const LOOPBACK_HOSTNAMES = ['127.0.0.1', 'localhost', '[::1]', '::1'];
  const BACKOFF_START_MS = 1000;
  const BACKOFF_MAX_MS = 30000;
  const MAX_FAILED_UPGRADES_WITH_SESSION = 5;
  const OUTAGE_LIMIT_MS = 10 * 60 * 1000;
  /** Least time between the starts of two wake windows after the outage limit. */
  const WAKE_WINDOW_MIN_GAP_MS = 15000;
  // Hidden pages ask the other pages of this origin before they connect (connectOrYield).
  const PEER_CHANNEL = 'ptah-remote-page';
  const PEER_ASK_MS = 300;
  const PEER_SPREAD_MS = 250;
  const PEER_RECHECK_MS = 100;
  const PEER_YIELD_MS = 30000;
  /**
   * How long any page answers for a link that has not signed in. The host closes such a
   * socket after 5 s, but a dead link reports no close. The same bound caps a socket that hangs
   * in CONNECTING, which held the other page for about 2 min, at 15 s.
   */
  const PEER_LINK_BOUND_MS = 15000;
  /** Without application pings, two quiet yield intervals leave the link unverified. */
  const LEGACY_PEER_QUIET_MS = 2 * PEER_YIELD_MS;
  const SESSION_TIMEOUT_MS = 10000;
  const TOO_BIG_RELOAD_DELAY_MS = 2000;
  /** A requested reload that has not replaced the page after this long needs a Reload button. */
  const RELOAD_ASSIST_DELAY_MS = 5000;
  const ACCESS_END_INTENT_TTL_MS = 30000;
  const CONNECTION_LOST = 'Remote connection lost';
  const MESSAGE_TOO_LARGE =
    'Message too large for a remote connection. Send fewer images.';

  const PAIR_AGAIN_BODY = 'Pair this device again to keep using Ptah.';
  const RETRY = 'Retry';
  const RELOAD = 'Reload';
  const PAIR_AGAIN = 'Pair again';

  /** U4 states (design 6.1). `action`: 'retry' | 'reload' | 'pair' | null. */
  const STATES = {
    connecting: {
      title: 'Connecting to Ptah',
      body: 'Opening a secure connection to your computer.',
      action: null,
      busy: true,
    },
    reconnecting: {
      title: 'Reconnecting',
      body: 'The connection dropped. Ptah tries again automatically. Actions that were in progress may have failed.',
      action: null,
      busy: true,
    },
    'peer-unverified': {
      title: 'Cannot verify the other tab',
      body: 'This version of Ptah on your computer cannot confirm whether the other tab is still connected. Select Retry to use this tab instead. This may disconnect the other tab.',
      action: 'retry',
    },
    'cannot-open-live': {
      title: 'Cannot open the live connection to Ptah',
      body: 'Ptah answers, but the live connection was refused. Check that you opened the same address you paired with.',
      action: 'retry',
    },
    'cannot-reach': {
      title: 'Cannot reach Ptah on the desktop',
      body: 'Ptah did not answer for 10 minutes. Check that your computer is on, Ptah is open, and Tailscale is connected on both devices.',
      action: 'retry',
    },
    restarting: {
      title: 'Ptah on your computer is closed or restarting',
      body: 'Reconnecting automatically. Actions that were in progress may have failed.',
      action: null,
      busy: true,
    },
    disabled: {
      title: 'Remote access is off on the desktop',
      body: 'Turn it on again in Ptah on your computer, then retry.',
      action: 'retry',
    },
    'disabled-here': {
      title: 'Remote access is now off',
      body: 'You turned it off from this device. Turn it on again in Ptah on your computer, then pair this device again.',
      action: 'pair',
    },
    'too-many-tabs': {
      title: 'Too many open Ptah tabs for this device',
      body: 'Close other Ptah tabs on this device, then retry.',
      action: 'retry',
    },
    'opened-elsewhere': {
      title: 'Opened on another tab or device',
      body: 'This session continued somewhere else. Select Retry to use Ptah in this tab again.',
      action: 'retry',
    },
    'address-not-allowed': {
      title: 'This address is not allowed by the desktop',
      body: 'Open Ptah with the address shown in Settings on your computer.',
      action: 'reload',
    },
    'message-too-large': {
      title: 'Message too large',
      body: 'That message was too large to send. Shorten it or attach less.',
      action: 'reload',
    },
    'reload-needed': {
      title: 'This page needs a reload',
      body: 'Ptah asked the browser to reload this page and it has not happened. Select Reload to load it again. Text that you have not sent is lost.',
      action: 'reload',
    },
    'protocol-error': {
      title: 'Something went wrong',
      body: 'Ptah and this browser disagree on the connection. Reload the page. If it keeps happening, update Ptah on the desktop.',
      action: 'reload',
    },
    revoked: {
      title: 'Signed out from the desktop',
      body: PAIR_AGAIN_BODY,
      action: 'pair',
    },
    expired: {
      title: 'Session expired',
      body: PAIR_AGAIN_BODY,
      action: 'pair',
    },
    'not-paired': {
      title: 'This device is not paired',
      body: PAIR_AGAIN_BODY,
      action: 'pair',
    },
  };

  // ---------------------------------------------------------------- storage

  function readStorage(key) {
    try {
      return { ok: true, value: window.localStorage.getItem(key) };
    } catch {
      return { ok: false, value: null };
    }
  }

  function readPairingId() {
    const result = readStorage(PAIRING_ID_KEY);
    return result.ok && typeof result.value === 'string' && result.value
      ? result.value
      : null;
  }

  /**
   * The page runs the renderer of another pairing than the one in use: it holds
   * that pairing's text and cannot store new text. It must not stay.
   */
  function pairingChanged() {
    return (
      modulesStarted &&
      (authToken !== startedToken || readPairingId() !== startedPairingId)
    );
  }

  /** Another tab signed out or paired again: leave the old view at once. */
  function onStorageChange(event) {
    if (!modulesStarted || stopped) return;
    if (event.key !== null && event.key !== STORAGE_KEYS.token) return;
    if (readToken() !== startedToken) reloadPage();
  }

  function readToken() {
    const result = readStorage(STORAGE_KEYS.token);
    return result.ok && typeof result.value === 'string' && result.value
      ? result.value
      : null;
  }

  /** The unsent chat text belongs to the pairing, so it goes with the token. */
  function deleteToken() {
    try {
      window.localStorage.removeItem(STORAGE_KEYS.token);
      window.localStorage.removeItem(PAIRING_ID_KEY);
      // From the end: a removal moves the keys after it.
      for (let i = window.localStorage.length - 1; i >= 0; i -= 1) {
        const key = window.localStorage.key(i);
        if (key !== null && key.startsWith(DRAFTS_KEY_PREFIX)) {
          window.localStorage.removeItem(key);
        }
      }
    } catch {
      // Storage became unavailable: nothing to delete.
    }
  }

  function readTabFlag(key) {
    try {
      return window.sessionStorage.getItem(key) === '1';
    } catch {
      return false;
    }
  }

  function setTabFlag(key) {
    try {
      window.sessionStorage.setItem(key, '1');
      return true;
    } catch {
      return false;
    }
  }

  function clearTabFlag(key) {
    try {
      window.sessionStorage.removeItem(key);
    } catch {
      // Storage unavailable: the flag cannot be set either.
    }
  }

  /** True after the desktop app quit, in this page or before a reload of this tab. */
  function hostQuitSeen() {
    let at = hostQuitAt;
    if (at === null) {
      try {
        const stored = Number(window.sessionStorage.getItem(HOST_QUIT_FLAG));
        at = Number.isFinite(stored) && stored > 0 ? stored : null;
      } catch {
        at = null;
      }
    }
    if (at === null) return false;
    const now = Date.now();
    if (at > now) {
      // The clock stepped back: count the quit from now on.
      at = now;
      hostQuitAt = now;
    }
    return now - at <= HOST_QUIT_TTL_MS;
  }

  function readFirst403() {
    try {
      const stored = Number(window.sessionStorage.getItem(FIRST_403_KEY));
      if (Number.isFinite(stored) && stored > 0) return stored;
    } catch {
      // Storage unavailable: use the in-memory value.
    }
    return first403At;
  }

  function writeFirst403(at) {
    first403At = at;
    try {
      if (at === null) window.sessionStorage.removeItem(FIRST_403_KEY);
      else window.sessionStorage.setItem(FIRST_403_KEY, String(at));
    } catch {
      // The in-memory value still serves this page.
    }
  }

  function noteHostQuit() {
    // A new quit starts a new 403 run: nothing is inherited from an earlier one.
    writeFirst403(null);
    hostQuitAt = Date.now();
    try {
      window.sessionStorage.setItem(HOST_QUIT_FLAG, String(hostQuitAt));
    } catch {
      // The in-memory time still serves this page.
    }
  }

  function clearHostQuit() {
    hostQuitAt = null;
    writeFirst403(null);
    clearTabFlag(HOST_QUIT_FLAG);
  }

  function isLoopbackOrigin() {
    try {
      return LOOPBACK_HOSTNAMES.indexOf(window.location.hostname) !== -1;
    } catch {
      return false;
    }
  }

  // ------------------------------------------------- globals (R-P1-10, R-P1-13)

  function getState() {
    const result = readStorage(STORAGE_KEYS.state);
    if (!result.ok || typeof result.value !== 'string') return {};
    try {
      const parsed = JSON.parse(result.value);
      return parsed === null || parsed === undefined ? {} : parsed;
    } catch {
      return {};
    }
  }

  function setState(state) {
    let serialized;
    try {
      serialized = JSON.stringify(state === undefined ? {} : state);
    } catch {
      return;
    }
    if (typeof serialized !== 'string') return;
    const token = readToken();
    // The state key never holds the token (R-P1-13).
    if (token && serialized.indexOf(token) !== -1) return;
    try {
      window.localStorage.setItem(STORAGE_KEYS.state, serialized);
    } catch {
      // Quota or blocked storage: the state is best effort, like the preload.
    }
  }

  function clipboard() {
    return typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
  }

  // ----------------------------------------------------------- upload (RT-06)

  /** Lowercase extension of `name` when RT-06 accepts it; otherwise null (header omitted). */
  function uploadExtension(name) {
    if (typeof name !== 'string') return null;
    const dot = name.lastIndexOf('.');
    // No dot, a leading dot (hidden file name) or a trailing dot: no extension.
    if (dot <= 0 || dot === name.length - 1) return null;
    const ext = name.slice(dot + 1).toLowerCase();
    return UPLOAD_EXTENSION_PATTERN.test(ext) ? ext : null;
  }

  /** The RT-06 success body, rebuilt from validated fields only. */
  function uploadResult(body, kind) {
    if (
      !body ||
      typeof body !== 'object' ||
      typeof body.uploadId !== 'string' ||
      !body.uploadId ||
      body.kind !== kind ||
      !Number.isSafeInteger(body.size) ||
      body.size < 0 ||
      (body.mediaType !== undefined && typeof body.mediaType !== 'string')
    ) {
      return null;
    }
    const result = {
      uploadId: body.uploadId,
      kind: body.kind,
      size: body.size,
    };
    if (body.mediaType !== undefined) result.mediaType = body.mediaType;
    return Object.freeze(result);
  }

  /**
   * Sends `file` as the raw body of `POST /api/upload` with the device token.
   * Resolves `{ uploadId, kind, size, mediaType? }`. Every failure rejects with
   * a fixed message that carries at most the HTTP status, never the reply body.
   * No timeout: a 25 MiB body over a slow phone link has no safe upper bound,
   * and a dropped connection rejects the fetch. An optional `signal` (an
   * AbortSignal) is passed to the fetch, so aborting it rejects the upload.
   */
  function upload(file, kind, signal) {
    if (UPLOAD_KINDS.indexOf(kind) === -1) {
      return Promise.reject(new Error('Upload kind must be image or file'));
    }
    if (!file || typeof file !== 'object' || typeof file.size !== 'number') {
      return Promise.reject(new Error('Nothing to upload'));
    }
    const token = readToken();
    if (!token) {
      return Promise.reject(new Error('This device is not paired'));
    }
    const headers = {
      Authorization: 'Bearer ' + token,
      'X-Ptah-Upload-Kind': kind,
    };
    const ext = uploadExtension(file.name);
    if (ext) headers['X-Ptah-Upload-Ext'] = ext;
    let request;
    try {
      request = window.fetch('/api/upload', {
        method: 'POST',
        headers: headers,
        body: file,
        credentials: 'omit',
        cache: 'no-store',
        signal: signal,
      });
    } catch {
      return Promise.reject(new Error('Upload failed: network error'));
    }
    return Promise.resolve(request).then(
      function (response) {
        const status = response && response.status;
        if (status !== 200) {
          throw new Error(
            'Upload failed (HTTP ' +
              (Number.isInteger(status) ? status : 'error') +
              ')',
          );
        }
        return Promise.resolve()
          .then(function () {
            return response.json();
          })
          .then(
            function (body) {
              const result = uploadResult(body, kind);
              if (!result) throw new Error('Upload failed: invalid reply');
              return result;
            },
            function () {
              throw new Error('Upload failed: invalid reply');
            },
          );
      },
      function () {
        throw new Error('Upload failed: network error');
      },
    );
  }

  window.vscode = Object.freeze({
    postMessage: postMessage,
    getState: getState,
    setState: setState,
  });
  window.ptahClipboard = Object.freeze({
    readText: function () {
      const api = clipboard();
      return api && typeof api.readText === 'function'
        ? api.readText()
        : Promise.reject(new Error('Clipboard is not available'));
    },
    writeText: function (text) {
      const api = clipboard();
      if (!api || typeof api.writeText !== 'function') return;
      Promise.resolve(api.writeText(String(text))).catch(function () {
        // Same contract as the preload: fire and forget.
      });
    },
  });
  // Remote-only: the preload has no counterpart, so its presence marks a remote client.
  window.ptahUpload = Object.freeze({ upload: upload });

  // ------------------------------------------------------------------ state

  const scriptEl =
    document.currentScript ||
    document.querySelector('script[data-ptah-modules]');
  const moduleList = readModuleList(scriptEl);

  let socket = null;
  let authed = false;
  let supportsPing = false;
  let started = false;
  let modulesStarted = false;
  /**
   * The token this connection authenticated with, and the token and pairing id
   * the loaded renderer started with. The renderer keeps unsent chat text for
   * that pairing only (never logged or sent anywhere).
   */
  let authToken = null;
  let startedToken = null;
  let startedPairingId = null;
  let moduleLoadFailed = false;
  let mainLoaded = false;
  let stopped = false;
  let attempt = 0;
  let failedUpgradesWithSession = 0;
  let outageStartedAt = null;
  let stoppedByOutage = false;
  let wakeWindowDeadline = null;
  /** Start time of the last wake window. Each real wake may open a new one, 15 s apart at least. */
  let lastWindowStartAt = -Infinity;
  /** The page was hidden, blurred or frozen since the last wake: a focus event then is a real wake. */
  let awayFlag = false;
  /** One timer that replays a real wake that the 15 s gap denied. */
  let deferredWakeTimer = null;
  /** The desktop app announced a quit and has not authenticated this page since. */
  let hostQuitAt = null;
  /** Start of the current run of session-check 403s after a quit. */
  let first403At = null;
  let retryTimer = null;
  let retryDueAt = null;
  let peerChannel = null;
  let peerAskOpen = false;
  /** Replies and announcements older than this ask cannot delay its retry. */
  let peerAskStartedAt = 0;
  /** Random number of this page load, drawn at the first last ask (see onPeerAsk). */
  let pageId = null;
  /** The number of this page while its last ask window is open, otherwise null. */
  let goId = null;
  /** When connect() created the current socket. */
  let linkStartedAt = 0;
  /** When another page last signed in after that. */
  let peerAuthedAt = -Infinity;
  let lastInboundAt = 0;
  let reloadTimer = null;
  /** Time of the last reload request and the timer that checks it (see reloadPage). */
  let reloadRequestedAt = null;
  let reloadAssistTimer = null;
  let countdownTimer = null;
  /** The ten-minute outage deadline across attempts (design 6.2, O4). */
  let outageTimer = null;
  /** Cancels the session check in flight, if any, without scheduling a retry. */
  let cancelSessionCheckFn = null;
  let nextPingId = 1;
  let probeInFlight = null;
  let deferredProbeTimer = null;
  let lastProbe = null;
  let lastPingSentAt = -Infinity;
  let lastPongAt = -Infinity;
  let lastRttMs = null;
  let lastWakeAt = -Infinity;
  let fastReconnectCooldownUntil = -Infinity;
  let accessEndIntent = null;
  const pendingCalls = new Set();
  const pushQueue = [];

  function readModuleList(el) {
    if (!el) return [];
    const raw = el.getAttribute('data-ptah-modules');
    if (!raw) return [];
    try {
      const list = JSON.parse(raw);
      return Array.isArray(list)
        ? list.filter(function (src) {
            return typeof src === 'string' && src.length > 0;
          })
        : [];
    } catch {
      return [];
    }
  }

  function goToPair(reason) {
    accessEndIntent = null;
    clearDeferredWake();
    stopped = true;
    stoppedByOutage = false;
    wakeWindowDeadline = null;
    supportsPing = false;
    clearProbeState();
    cancelSessionCheck();
    clearTimers();
    clearOutageTimer();
    const target = reason
      ? '/pair?reason=' + encodeURIComponent(reason)
      : '/pair';
    window.location.replace(target);
  }

  function reloadPage() {
    if (reloadTimer !== null) {
      clearTimeout(reloadTimer);
      reloadTimer = null;
    }
    clearDeferredWake();
    stopped = true;
    stoppedByOutage = false;
    wakeWindowDeadline = null;
    supportsPing = false;
    clearProbeState();
    cancelSessionCheck();
    clearTimers();
    clearOutageTimer();
    // Until the navigation commits the old document stays alive. Cut it off the
    // way the freeze handler does, so no push reaches it and no call of it goes
    // out: detach the socket (its listeners then ignore every frame and its
    // close), clear authentication, drop queued pushes, fail pending calls and
    // close the socket. Safe with no socket, with a closing one and on a second
    // call. The host lets the fresh page take over the one live connection of
    // this device, so the closed socket does not block it.
    const ws = socket;
    socket = null;
    authed = false;
    pushQueue.length = 0;
    failPendingCalls();
    if (ws) {
      try {
        ws.close(1000);
      } catch {
        // Already closed.
      }
    }
    window.location.reload();
    // A blocked or ignored reload leaves this page stopped. If the document is
    // still here after a short time, offer a Reload button. No automatic retry.
    reloadRequestedAt = Date.now();
    if (reloadAssistTimer !== null) clearTimeout(reloadAssistTimer);
    reloadAssistTimer = setTimeout(showReloadNeeded, RELOAD_ASSIST_DELAY_MS);
  }

  function showReloadNeeded() {
    if (reloadAssistTimer !== null) {
      clearTimeout(reloadAssistTimer);
      reloadAssistTimer = null;
    }
    // A state that already offers Reload keeps its own text.
    if (
      currentState &&
      !currentState.noAction &&
      STATES[currentState.id].action === 'reload'
    ) {
      return;
    }
    showOverlay('reload-needed');
  }

  function cancelSessionCheck() {
    if (cancelSessionCheckFn) {
      const cancel = cancelSessionCheckFn;
      cancelSessionCheckFn = null;
      cancel();
    }
  }

  function clearTimers(preserveRetryDueAt) {
    if (!preserveRetryDueAt) retryDueAt = null;
    peerAskOpen = false;
    goId = null;
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (countdownTimer !== null) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
  }

  // --------------------------------------------------------------- outbound

  function dispatchToRenderer(data) {
    window.dispatchEvent(new MessageEvent('message', { data: data }));
  }

  function failCall(correlationId, error) {
    if (accessEndIntent && accessEndIntent.correlationId === correlationId) {
      accessEndIntent = null;
    }
    pendingCalls.delete(correlationId);
    dispatchToRenderer({
      type: FRAME_TYPES.rpcResponse,
      correlationId: correlationId,
      success: false,
      error: error,
    });
  }

  function rpcCorrelationId(message) {
    if (
      message &&
      typeof message === 'object' &&
      message.type === FRAME_TYPES.rpcCall &&
      message.payload &&
      typeof message.payload.correlationId === 'string'
    ) {
      return message.payload.correlationId;
    }
    return null;
  }

  function byteLength(text) {
    // UTF-8 uses at most 3 bytes per UTF-16 code unit.
    if (text.length * 3 <= MAX_PAYLOAD_BYTES) return text.length;
    return new TextEncoder().encode(text).length;
  }

  function postMessage(message) {
    const correlationId = rpcCorrelationId(message);
    if (
      correlationId &&
      (message.payload.method === 'remoteAccess:signOutAllDevices' ||
        message.payload.method === 'remoteAccess:disable')
    ) {
      accessEndIntent = {
        method: message.payload.method,
        correlationId: correlationId,
        at: Date.now(),
      };
    }
    let serialized;
    try {
      serialized = JSON.stringify(message);
    } catch {
      if (correlationId) failCall(correlationId, CONNECTION_LOST);
      return;
    }
    if (typeof serialized !== 'string') {
      if (correlationId) failCall(correlationId, CONNECTION_LOST);
      return;
    }
    if (byteLength(serialized) > MAX_PAYLOAD_BYTES) {
      // Fail the call locally so the host never closes the socket with 1009.
      if (correlationId) failCall(correlationId, MESSAGE_TOO_LARGE);
      return;
    }
    if (!socket || !authed || socket.readyState !== 1) {
      if (correlationId) failCall(correlationId, CONNECTION_LOST);
      return;
    }
    if (correlationId) pendingCalls.add(correlationId);
    try {
      socket.send(serialized);
    } catch {
      if (correlationId) failCall(correlationId, CONNECTION_LOST);
    }
  }

  function failPendingCalls() {
    const ids = Array.from(pendingCalls);
    pendingCalls.clear();
    ids.forEach(function (id) {
      failCall(id, CONNECTION_LOST);
    });
  }

  // ---------------------------------------------------------------- inbound

  function deliverPush(data) {
    if (!mainLoaded) {
      pushQueue.push(data);
      return;
    }
    dispatchToRenderer(data);
  }

  function flushPushQueue() {
    mainLoaded = true;
    const queued = pushQueue.splice(0, pushQueue.length);
    queued.forEach(dispatchToRenderer);
  }

  function onSocketMessage(event) {
    clearProbeDeadline();
    if (typeof event.data !== 'string') return;
    let frame;
    try {
      frame = JSON.parse(event.data);
    } catch {
      return;
    }
    if (!frame || typeof frame !== 'object') return;
    if (!authed) {
      if (frame.type === FRAME_TYPES.authOk && frame.v === PROTOCOL_VERSION) {
        onAuthOk(frame);
      }
      return;
    }
    if (typeof frame.type === 'string' && frame.type)
      lastInboundAt = Date.now();
    if (frame.type === FRAME_TYPES.pong) {
      onPongFrame(frame);
      return;
    }
    if (
      frame.type === FRAME_TYPES.rpcResponse &&
      typeof frame.correlationId === 'string'
    ) {
      if (
        accessEndIntent &&
        accessEndIntent.correlationId === frame.correlationId
      ) {
        accessEndIntent = null;
      }
      pendingCalls.delete(frame.correlationId);
      dispatchToRenderer(frame);
      return;
    }
    deliverPush(frame);
  }

  function validateCapabilities(capabilities) {
    if (
      capabilities !== null &&
      typeof capabilities === 'object' &&
      !Array.isArray(capabilities) &&
      capabilities.v === 2 &&
      capabilities.permissionCeiling === 'yolo' &&
      capabilities.alwaysAllow === true &&
      Array.isArray(capabilities.unavailable) &&
      capabilities.unavailable.every(function (entry) {
        return (
          entry !== null &&
          typeof entry === 'object' &&
          !Array.isArray(entry) &&
          typeof entry.method === 'string'
        );
      })
    ) {
      // Deep-freeze: any script with execution in this page must not be able
      // to mutate `unavailable` in place and make a blocked method appear available.
      for (const entry of capabilities.unavailable) Object.freeze(entry);
      Object.freeze(capabilities.unavailable);
      return Object.freeze(capabilities);
    }
    // An empty unavailable list would imply that every method is available.
    return Object.freeze({
      incomplete: true,
      permissionCeiling: 'auto-edit',
      alwaysAllow: false,
    });
  }

  /**
   * A comparable form of a validated snapshot. The order of `unavailable`
   * does not matter and the keys of each entry are sorted.
   */
  function capabilitiesKey(capabilities) {
    if (!capabilities || capabilities.incomplete === true) return 'incomplete';
    const entries = capabilities.unavailable
      .map(function (entry) {
        const sorted = {};
        Object.keys(entry)
          .sort()
          .forEach(function (key) {
            sorted[key] = entry[key];
          });
        return JSON.stringify(sorted);
      })
      .sort();
    return JSON.stringify([
      capabilities.v,
      capabilities.permissionCeiling,
      capabilities.alwaysAllow,
      entries,
    ]);
  }

  function buildConfig(config, capabilities) {
    const c = config && typeof config === 'object' ? config : {};
    return Object.freeze({
      isVSCode: false,
      isElectron: true,
      isRemoteClient: true,
      remoteCapabilities: validateCapabilities(capabilities),
      theme: 'dark',
      workspaceRoot: typeof c.workspaceRoot === 'string' ? c.workspaceRoot : '',
      workspaceName: typeof c.workspaceName === 'string' ? c.workspaceName : '',
      extensionUri: '',
      baseUri: '',
      iconUri: './images/ptah-icon.webp',
      userIconUri: './images/user-icon.png',
      panelId: PANEL_ID,
      platform: typeof c.platform === 'string' ? c.platform : '',
      gpuCompositing: 'hardware',
      initialView:
        typeof c.initialView === 'string' && c.initialView
          ? c.initialView
          : 'chat',
      zoneChangeDetectionFallback: c.zoneChangeDetectionFallback === true,
      isDevInstance: c.isDevInstance === true,
    });
  }

  function onAuthOk(frame) {
    const nextConfig = buildConfig(frame.config, frame.capabilities);
    if (
      readToken() !== authToken ||
      pairingChanged() ||
      (modulesStarted &&
        window.ptahConfig &&
        capabilitiesKey(window.ptahConfig.remoteCapabilities) !==
          capabilitiesKey(nextConfig.remoteCapabilities))
    ) {
      // Another tab can change the token even before the first auth reply.
      // Never start a renderer with a socket from a different pairing.
      // Another permission snapshot means another host build or setting. The
      // loaded renderer code and its mounted controls read the old one, so
      // start clean. Nothing reaches the old page and no reconnect push goes to
      // it. `stopped` (set by reloadPage) keeps this bridge from reconnecting.
      cancelSessionCheck();
      clearTimers();
      resetRetryState();
      clearHostQuit();
      reloadPage();
      return;
    }
    authed = true;
    lastInboundAt = Date.now();
    if (peerChannel) {
      peerChannel.postMessage({ t: 'authed', sentAt: Date.now() });
    }
    supportsPing =
      Array.isArray(frame.features) &&
      frame.features.indexOf(REMOTE_PING.feature) !== -1;
    cancelSessionCheck();
    clearTimers();
    resetRetryState();
    clearHostQuit();
    if (modulesStarted && moduleLoadFailed) {
      reloadPage();
      return;
    }
    hideOverlay();
    window.ptahConfig = nextConfig;
    if (modulesStarted) {
      // Re-synchronise in place: keep Angular state and ask the renderer to re-pull.
      deliverPush({
        type: RECONNECT_MESSAGE_TYPE,
        payload: {
          workspaceRoot: window.ptahConfig.workspaceRoot,
          workspaceName: window.ptahConfig.workspaceName,
        },
      });
      return;
    }
    startModules();
  }

  function startModules() {
    modulesStarted = true;
    startedToken = authToken;
    startedPairingId = readPairingId();
    let index = 0;
    const next = function () {
      if (index >= moduleList.length) {
        flushPushQueue();
        return;
      }
      const el = document.createElement('script');
      el.type = 'module';
      el.src = moduleList[index];
      index += 1;
      el.addEventListener('load', next, { once: true });
      el.addEventListener(
        'error',
        function () {
          moduleLoadFailed = true;
          flushPushQueue();
          showOverlay('protocol-error');
        },
        { once: true },
      );
      document.head.appendChild(el);
    };
    next();
  }

  // ------------------------------------------------------------ connection

  function connect() {
    if (stopped) return;
    const token = readToken();
    if (!token) {
      goToPair(null);
      return;
    }
    // A first connection can hang without ever raising a close event.
    if (noteOutage()) {
      expireOutage();
      return;
    }
    const scheme = window.location.protocol === 'https:' ? 'wss://' : 'ws://';
    let ws;
    try {
      ws = new WebSocket(scheme + window.location.host + '/ws');
    } catch {
      onClose(1006, '', token, false);
      return;
    }
    socket = ws;
    authToken = token;
    linkStartedAt = Date.now();
    authed = false;
    supportsPing = false;
    clearProbeState();
    ws.addEventListener('open', function () {
      if (socket !== ws) return;
      ws.send(
        JSON.stringify({
          type: FRAME_TYPES.auth,
          v: PROTOCOL_VERSION,
          token: token,
        }),
      );
    });
    ws.addEventListener('message', function (event) {
      if (socket === ws) onSocketMessage(event);
    });
    ws.addEventListener('close', function (event) {
      if (socket !== ws) return;
      socket = null;
      // Capture the phase before onClose clears it: a working connection is no failed upgrade.
      const wasAuthed = authed;
      onClose(
        event.code,
        typeof event.reason === 'string' ? event.reason : '',
        token,
        wasAuthed,
      );
    });
  }

  /**
   * A 4401 close or a session 401 for `attemptedToken`. When another tab paired in the
   * meantime, the stored token differs: keep it and connect again with it (SEC-08).
   */
  function onUnauthorized(reason, attemptedToken, signedOutHere) {
    const current = readToken();
    if (current && current !== attemptedToken) {
      retryNow();
      return;
    }
    const known = UNAUTHORIZED_REASONS.indexOf(reason) !== -1;
    const exact = known ? reason : 'invalid';
    if (exact === 'auth-timeout') {
      // Token validity is unknown: keep it (design F16).
      goToPair(exact);
      return;
    }
    if (current === attemptedToken) deleteToken();
    if (exact === 'revoked' && signedOutHere) {
      clearHostQuit();
      goToPair('signed-out-here');
      return;
    }
    if (exact === 'revoked' && isLoopbackOrigin() && hostQuitSeen()) {
      // The desktop app restarted: it signs out the device paired on this computer. Say so
      // calmly, not as a security event.
      goToPair(RESTARTED_PAIR_REASON);
      return;
    }
    showOverlay(
      exact === 'revoked'
        ? 'revoked'
        : exact === 'expired'
          ? 'expired'
          : 'not-paired',
      exact,
    );
    goToPair(exact);
  }

  function onClose(code, reason, token, wasAuthed) {
    const intent = accessEndIntent;
    accessEndIntent = null;
    const freshIntent =
      intent &&
      Date.now() - intent.at >= 0 &&
      Date.now() - intent.at < ACCESS_END_INTENT_TTL_MS;

    authed = false;
    supportsPing = false;
    clearProbeState();
    failPendingCalls();
    if (stopped) return;
    // An intervening successful upgrade ends a run of failed upgrades.
    if (wasAuthed) failedUpgradesWithSession = 0;
    switch (code) {
      case REMOTE_CLOSE.UNAUTHORIZED:
        onUnauthorized(
          reason,
          token,
          freshIntent && intent.method === 'remoteAccess:signOutAllDevices',
        );
        return;
      case REMOTE_CLOSE.PROTOCOL:
        if (
          !readTabFlag(RELOAD_FLAGS.protocol) &&
          setTabFlag(RELOAD_FLAGS.protocol)
        ) {
          reloadPage();
        } else {
          stop('protocol-error');
        }
        return;
      case REMOTE_CLOSE.MESSAGE_TOO_BIG:
        if (
          !readTabFlag(RELOAD_FLAGS.tooBig) &&
          setTabFlag(RELOAD_FLAGS.tooBig)
        ) {
          stopped = true;
          showOverlay('message-too-large', null, 'Reloading...', true);
          reloadTimer = setTimeout(function () {
            reloadTimer = null;
            reloadPage();
          }, TOO_BIG_RELOAD_DELAY_MS);
        } else {
          stop('message-too-large');
        }
        return;
      case REMOTE_CLOSE.SLOW_CLIENT:
        scheduleReconnect();
        return;
      case REMOTE_CLOSE.DISABLED:
        if (reason === HOST_QUIT_REASON) {
          // The desktop app is closing or restarting: reconnect like an outage.
          noteHostQuit();
          scheduleReconnect();
          return;
        }
        if (
          reason === 'disabled' &&
          freshIntent &&
          intent.method === 'remoteAccess:disable'
        ) {
          // Turning access off revokes every device: drop this credential, but
          // not a newer one that another tab stored in the meantime.
          if (readToken() === token) deleteToken();
          stop('disabled-here');
          return;
        }
        stop('disabled');
        return;
      case REMOTE_CLOSE.TOO_MANY:
        stop('too-many-tabs');
        return;
      case REMOTE_CLOSE.OPENED_ELSEWHERE:
        stop('opened-elsewhere');
        return;
      default:
        if (isAmbiguous(code, wasAuthed)) {
          checkSession(wasAuthed);
        } else {
          // An authenticated close with another code (for example 1000): reconnect
          // with backoff, no session check (R-P1-24).
          scheduleReconnect();
        }
    }
  }

  /**
   * R-P1-24: 1001, 1005, 1006, an upgrade that fails with no code, or a close before
   * auth:ok without a table code.
   */
  function isAmbiguous(code, wasAuthed) {
    return code === 1001 || code === 1005 || code === 1006 || !wasAuthed;
  }

  function stop(stateId) {
    accessEndIntent = null;
    clearDeferredWake();
    if (
      stateId === 'disabled' ||
      stateId === 'disabled-here' ||
      stateId === 'too-many-tabs' ||
      stateId === 'opened-elsewhere'
    ) {
      // These stops end the restart: the flag must not relabel a later revoke.
      clearHostQuit();
    }
    stopped = true;
    stoppedByOutage = false;
    wakeWindowDeadline = null;
    supportsPing = false;
    clearProbeState();
    cancelSessionCheck();
    clearTimers();
    clearOutageTimer();
    showOverlay(stateId);
  }

  function ensureOutageTimer() {
    if (outageTimer !== null || outageStartedAt === null) return;
    const deadline =
      wakeWindowDeadline !== null
        ? wakeWindowDeadline
        : outageStartedAt + OUTAGE_LIMIT_MS;
    outageTimer = setTimeout(
      onOutageExpired,
      Math.max(0, deadline - Date.now()),
    );
  }

  function noteOutage() {
    if (outageStartedAt === null) {
      outageStartedAt = Date.now();
    }
    ensureOutageTimer();
    if (wakeWindowDeadline !== null) {
      return Date.now() >= wakeWindowDeadline;
    }
    return Date.now() - outageStartedAt >= OUTAGE_LIMIT_MS;
  }

  function clearOutageTimer() {
    if (outageTimer !== null) {
      clearTimeout(outageTimer);
      outageTimer = null;
    }
  }

  /** Abandon any attempt in flight and show O4, allowing one bounded wake window on wake. */
  function expireOutage() {
    if (stopped) return;
    clearProbeState();
    cancelSessionCheck();
    const ws = socket;
    socket = null;
    authed = false;
    supportsPing = false;
    if (ws) {
      try {
        ws.close();
      } catch {
        // Already closed.
      }
    }
    failPendingCalls();
    stop('cannot-reach');
    // A later wake may open a new bounded window (see reconnectNow).
    stoppedByOutage = true;
  }

  /** Ten minutes without a reconnect: abandon the attempt in flight and show O4. */
  function onOutageExpired() {
    outageTimer = null;
    expireOutage();
  }

  function resetRetryState() {
    attempt = 0;
    failedUpgradesWithSession = 0;
    outageStartedAt = null;
    stoppedByOutage = false;
    wakeWindowDeadline = null;
    lastWindowStartAt = -Infinity;
    clearDeferredWake();
    clearOutageTimer();
  }

  function checkSession(wasAuthed) {
    if (noteOutage()) {
      expireOutage();
      return;
    }
    const token = readToken();
    if (!token) {
      goToPair(null);
      return;
    }
    showOverlay('reconnecting');
    cancelSessionCheck();
    const controller =
      typeof AbortController === 'function' ? new AbortController() : null;
    let settled = false;
    let cancel = null;
    // True once per check: the first of reply, failure or timeout wins.
    const settle = function () {
      if (settled || stopped) return false;
      settled = true;
      clearTimeout(timer);
      if (cancelSessionCheckFn === cancel) cancelSessionCheckFn = null;
      return true;
    };
    const timer = setTimeout(function () {
      if (!settle()) return;
      if (controller) controller.abort();
      onSessionUnreachable();
    }, SESSION_TIMEOUT_MS);
    cancel = function () {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (controller) controller.abort();
    };
    cancelSessionCheckFn = cancel;
    const request = {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + token },
      credentials: 'omit',
      cache: 'no-store',
    };
    if (controller) request.signal = controller.signal;
    window
      .fetch('/api/session', request)
      .then(
        function (response) {
          return onSessionReply(response, token, wasAuthed, settle);
        },
        function () {
          if (settle()) onSessionUnreachable();
        },
      )
      .catch(function () {
        if (settle()) onSessionUnreachable();
      });
  }

  function onSessionUnreachable() {
    if (stopped) return;
    failedUpgradesWithSession = 0;
    scheduleReconnect();
  }

  function onSessionReply(response, token, wasAuthed, settle) {
    if (stopped) return undefined;
    const status = response.status;
    if (status !== 403 && readFirst403() !== null) writeFirst403(null);
    if (status === 401) {
      // The timeout stays armed while the body is read.
      return response.json().then(
        function (body) {
          if (!settle()) return;
          onUnauthorized(
            body && typeof body.reason === 'string' ? body.reason : '',
            token,
          );
        },
        function () {
          if (settle()) onUnauthorized('', token);
        },
      );
    }
    if (!settle()) return undefined;
    if (status === 200) {
      // Only consecutive failed upgrades count; a dropped working connection does not.
      if (!wasAuthed) failedUpgradesWithSession += 1;
      if (failedUpgradesWithSession >= MAX_FAILED_UPGRADES_WITH_SESSION) {
        stop('cannot-open-live');
        return undefined;
      }
      scheduleReconnect();
      return undefined;
    }
    if (status === 403) {
      if (hostQuitSeen()) {
        // The restarting host may not have verified its address yet: keep reconnecting
        // for a few minutes, then treat the address as not allowed.
        const now = Date.now();
        let first = readFirst403();
        if (first === null || first > now) {
          first = now;
          writeFirst403(now);
        }
        if (now - first <= HOST_QUIT_FORBIDDEN_GRACE_MS) {
          onSessionUnreachable();
          return undefined;
        }
      }
      stop('address-not-allowed');
      return undefined;
    }
    // 502, 503, 504 and any other reply: the desktop may come back.
    onSessionUnreachable();
    return undefined;
  }

  function openPeerChannel() {
    if (peerChannel || typeof BroadcastChannel === 'undefined') return;
    try {
      peerChannel = new BroadcastChannel(PEER_CHANNEL);
      peerChannel.onmessage = onPeerMessage;
    } catch {
      peerChannel = null;
    }
  }

  function closePeerChannel() {
    if (peerChannel) peerChannel.close();
    peerChannel = null;
  }

  function onPeerMessage(event) {
    const kind = event.data && event.data.t;
    const hidden = document.visibilityState === 'hidden';
    if (kind === 'ask') {
      onPeerAsk(event.data.id, event.data.sentAt, hidden);
    } else if (
      kind === 'here' &&
      peerAskOpen &&
      hidden &&
      (typeof event.data.sentAt !== 'number' ||
        event.data.sentAt >= peerAskStartedAt)
    ) {
      if (event.data.unverified === true) stop('peer-unverified');
      else yieldToPeer();
    } else if (kind === 'authed' && event.data.sentAt >= linkStartedAt) {
      peerAuthedAt = event.data.sentAt;
      if (hidden) yieldPendingSocket();
    }
  }

  /**
   * Another page signed in while this hidden page still connects: its late sign-in would
   * close that page. A visible page keeps its attempt and takes over. Detach before closing
   * so late open, message and close events cannot authenticate or retry. Once the socket is
   * open, auth is in flight and the host may already have accepted it.
   */
  function yieldPendingSocket() {
    if (stopped || !socket || socket.readyState !== 0) return;
    if (peerAuthedAt < linkStartedAt) return;
    const pending = socket;
    socket = null;
    clearProbeState();
    try {
      pending.close();
    } catch {
      // The socket may already be closing.
    }
    yieldToPeer();
  }

  function onPeerAsk(otherId, askedAt, hidden) {
    // Connecting counts too: a page that starts to connect answers from the start.
    const linked =
      socket !== null &&
      socket.readyState <= 1 &&
      (authed || Date.now() - linkStartedAt < PEER_LINK_BOUND_MS);
    if (peerChannel && started && !stopped && linked) {
      // Native WebSocket heartbeats are invisible to the page. An RPC would
      // extend the device's idle lifetime. Leave a quiet legacy owner alone.
      const unverified =
        authed &&
        !supportsPing &&
        Date.now() - lastInboundAt >= LEGACY_PEER_QUIET_MS;
      // Echo the ask time: a delayed reply must not look newer than its request.
      peerChannel.postMessage({ t: 'here', sentAt: askedAt, unverified });
      // On a ping-capable host this ask starts the probe. A waiting page can
      // take over at the next ask, about 61 s after a silent drop in the worst
      // case with unthrottled timers (34–59 s measured).
      sendProbe();
    }
    // Two hidden pages in their last ask window: the lower number connects, the other yields.
    // An ask without a number (first ask, or an older page) is not compared.
    if (!hidden || goId === null || typeof otherId !== 'number') return;
    if (otherId < goId) {
      yieldToPeer();
    } else if (otherId === goId) {
      pageId = drawPageId();
      goId = pageId;
      if (peerChannel) {
        peerChannel.postMessage({
          t: 'ask',
          id: goId,
          sentAt: peerAskStartedAt,
        });
      }
    }
  }

  function drawPageId() {
    return Math.floor(Math.random() * 0x100000000);
  }

  function yieldToPeer() {
    // Waiting behind a live page is no outage: the next failure starts a new clock.
    clearTimers();
    resetRetryState();
    showOverlay('reconnecting');
    retryTimer = setTimeout(function () {
      retryTimer = null;
      connectOrYield(false);
    }, PEER_YIELD_MS);
  }

  /**
   * The host keeps one connection per device, so a hidden page that connects closes the tab in
   * use. It first asks the other pages, twice, so that two hidden pages do not both connect.
   * The channel and the pairing store are both per origin. A peer can report a connection
   * it cannot verify. The last ask carries a random number, so that of two pages whose
   * windows end together only one connects. The messages carry no token, device id or text.
   */
  function connectOrYield(isRecheck) {
    openPeerChannel();
    if (document.visibilityState !== 'hidden' || !peerChannel) {
      connect();
      return;
    }
    clearTimers();
    peerAskOpen = true;
    // A reply to the first ask is still valid during the final recheck.
    if (!isRecheck) peerAskStartedAt = Date.now();
    retryTimer = setTimeout(
      function () {
        retryTimer = null;
        peerAskOpen = false;
        goId = null;
        if (stopped || hasActiveSocket()) return;
        if (!isRecheck) {
          connectOrYield(true);
          return;
        }
        // Tell a page that still waits: it yields instead of connecting a moment later.
        if (peerChannel) {
          peerChannel.postMessage({ t: 'here', sentAt: Date.now() });
        }
        connect();
      },
      isRecheck
        ? PEER_RECHECK_MS
        : PEER_ASK_MS + Math.round(Math.random() * PEER_SPREAD_MS),
    );
    if (!isRecheck) {
      peerChannel.postMessage({ t: 'ask', sentAt: peerAskStartedAt });
      return;
    }
    if (pageId === null) pageId = drawPageId();
    goId = pageId;
    peerChannel.postMessage({ t: 'ask', id: goId, sentAt: peerAskStartedAt });
  }

  function scheduleReconnect() {
    if (stopped) return;
    if (noteOutage()) {
      expireOutage();
      return;
    }
    const base = Math.min(
      BACKOFF_MAX_MS,
      BACKOFF_START_MS * Math.pow(2, attempt),
    );
    const delay = Math.min(
      BACKOFF_MAX_MS,
      Math.round(base * (0.75 + Math.random() * 0.5)),
    );
    attempt += 1;
    armRetry(Date.now() + delay);
  }

  function armRetry(fireAt) {
    clearTimers();
    retryDueAt = fireAt;
    showOverlay('reconnecting', null, nextTryText(fireAt));
    countdownTimer = setInterval(function () {
      setMeta(nextTryText(fireAt));
    }, 1000);
    retryTimer = setTimeout(
      function () {
        retryTimer = null;
        retryDueAt = null;
        if (countdownTimer !== null) {
          clearInterval(countdownTimer);
          countdownTimer = null;
        }
        if (noteOutage()) {
          expireOutage();
          return;
        }
        connectOrYield(false);
      },
      Math.max(0, fireAt - Date.now()),
    );
  }

  function nextTryText(fireAt) {
    const seconds = Math.max(1, Math.ceil((fireAt - Date.now()) / 1000));
    return 'Next try in ' + seconds + ' s';
  }

  function retryNow() {
    stopped = false;
    supportsPing = false;
    clearProbeState();
    fastReconnectCooldownUntil = -Infinity;
    cancelSessionCheck();
    clearTimers();
    resetRetryState();
    showOverlay('reconnecting');
    connectOrYield(false);
  }

  function hasActiveSocket() {
    return (
      socket !== null &&
      (socket.readyState === 0 ||
        socket.readyState === 1 ||
        socket.readyState === 2)
    );
  }

  function clearDeferredWake() {
    if (deferredWakeTimer !== null) {
      clearTimeout(deferredWakeTimer);
      deferredWakeTimer = null;
    }
  }

  /**
   * A real wake that only the 15 s gap denied is replayed once when the gap ends, so a page
   * that is visible and stopped by the outage does not wait for Retry.
   */
  function deferWake(realWake, now) {
    if (
      realWake === false ||
      deferredWakeTimer !== null ||
      document.visibilityState === 'hidden'
    ) {
      return;
    }
    const wait = lastWindowStartAt + WAKE_WINDOW_MIN_GAP_MS - now;
    if (!(wait > 0)) return;
    deferredWakeTimer = setTimeout(function () {
      deferredWakeTimer = null;
      if (
        started &&
        stopped &&
        stoppedByOutage &&
        document.visibilityState !== 'hidden'
      ) {
        reconnectNow(true);
      }
    }, wait);
  }

  function startWakeWindow() {
    lastWindowStartAt = Date.now();
    stopped = false;
    stoppedByOutage = false;
    wakeWindowDeadline = Date.now() + SESSION_TIMEOUT_MS;
    attempt = 0;
    clearOutageTimer();
    outageTimer = setTimeout(onOutageExpired, SESSION_TIMEOUT_MS);
  }

  /** Reconnect promptly when the tab returns to foreground, resumes or the network comes back. */
  function reconnectNow(realWake) {
    if (!started || hasActiveSocket()) return;
    const now = Date.now();
    const deadlinePassed =
      outageStartedAt !== null && now - outageStartedAt >= OUTAGE_LIMIT_MS;
    // A new wake window needs a real wake, a visible page and 15 s since the last start.
    // A backward step of the clock (negative difference) does not block a window.
    const sinceWindow = now - lastWindowStartAt;
    const gapElapsed = sinceWindow >= WAKE_WINDOW_MIN_GAP_MS || sinceWindow < 0;
    const mayStartWindow =
      realWake !== false && document.visibilityState !== 'hidden' && gapElapsed;
    if (stopped) {
      // Only the outage limit sets stoppedByOutage, so the deadline has passed.
      if (!stoppedByOutage) return;
      if (!mayStartWindow) {
        deferWake(realWake, now);
        return;
      }
      startWakeWindow();
    } else if (wakeWindowDeadline !== null) {
      if (now >= wakeWindowDeadline) {
        // The window ended while the page slept or froze: judge this wake as a new one.
        expireOutage();
        if (!mayStartWindow) {
          deferWake(realWake, now);
          return;
        }
        startWakeWindow();
      }
    } else if (deadlinePassed) {
      if (!mayStartWindow) {
        expireOutage();
        deferWake(realWake, now);
        return;
      }
      startWakeWindow();
    }
    ensureOutageTimer();
    if (Date.now() < fastReconnectCooldownUntil) {
      if (retryDueAt !== null && retryDueAt > Date.now()) {
        if (retryTimer === null) armRetry(retryDueAt);
        return;
      }
      if (cancelSessionCheckFn !== null) return;
    }
    cancelSessionCheck();
    clearTimers();
    showOverlay('reconnecting');
    // A visible page connects at once; a hidden one asks its peers first.
    connectOrYield(false);
  }

  function clearProbeDeadline() {
    if (!probeInFlight) return;
    clearTimeout(probeInFlight.timer);
    probeInFlight = null;
  }

  function clearDeferredProbe() {
    if (deferredProbeTimer === null) return;
    clearTimeout(deferredProbeTimer);
    deferredProbeTimer = null;
  }

  function clearProbeState() {
    clearProbeDeadline();
    clearDeferredProbe();
    lastProbe = null;
  }

  function scheduleDeferredProbe(delayMs) {
    if (deferredProbeTimer !== null) return;
    deferredProbeTimer = setTimeout(
      function () {
        deferredProbeTimer = null;
        sendProbe();
      },
      Math.max(0, delayMs),
    );
  }

  function onPongFrame(frame) {
    if (
      Array.isArray(frame) ||
      !lastProbe ||
      lastProbe.socket !== socket ||
      !Number.isSafeInteger(frame.id) ||
      frame.id <= 0 ||
      frame.id !== lastProbe.id ||
      Object.keys(frame).length !== 2
    ) {
      return;
    }
    const now = Date.now();
    lastRttMs = Math.max(0, now - lastProbe.sentAt);
    lastPongAt = now;
    lastProbe = null;
    if (deferredProbeTimer !== null) {
      clearDeferredProbe();
      const earliestAt =
        Math.max(lastPingSentAt, lastPongAt) + REMOTE_PING.minIntervalMs;
      scheduleDeferredProbe(earliestAt - now);
    }
  }

  function nextProbeTimeoutMs() {
    if (lastRttMs === null) return REMOTE_PING.timeoutInitialMs;
    const scaled = lastRttMs * REMOTE_PING.timeoutMultiplier;
    return Math.max(
      REMOTE_PING.timeoutMinMs,
      Math.min(REMOTE_PING.timeoutMaxMs, scaled),
    );
  }

  function onProbeFailed(entry, isSendError) {
    if (probeInFlight !== entry) return;
    clearProbeDeadline();
    clearDeferredProbe();
    const ws = entry.socket;
    if (socket !== ws || !authed || stopped) return;
    if (!isSendError && ws.readyState !== 1) return;
    if (isSendError && ws.readyState === 2) return;
    const now = Date.now();
    const inCooldown = now < fastReconnectCooldownUntil;
    lastProbe = null;
    socket = null;
    authed = false;
    supportsPing = false;
    failPendingCalls();
    try {
      ws.close();
    } catch {
      // Already closed.
    }
    if (noteOutage()) {
      expireOutage();
      return;
    }
    if (inCooldown) {
      scheduleReconnect();
      return;
    }
    fastReconnectCooldownUntil = now + REMOTE_PING.stormCooldownMs;
    attempt = 0;
    cancelSessionCheck();
    clearTimers();
    showOverlay('reconnecting');
    connectOrYield(false);
  }

  function sendProbe() {
    if (probeInFlight !== null) return;
    const ws = socket;
    if (!ws || !authed || ws.readyState !== 1 || !supportsPing) return;
    const now = Date.now();
    if (lastProbe !== null) {
      if (lastProbe.socket !== ws) {
        lastProbe = null;
      } else if (now - lastProbe.sentAt < REMOTE_PING.timeoutMaxMs) {
        scheduleDeferredProbe(
          lastProbe.sentAt + REMOTE_PING.timeoutMaxMs - now,
        );
        return;
      } else {
        lastProbe = null;
      }
    }
    const earliestAt =
      Math.max(lastPingSentAt, lastPongAt) + REMOTE_PING.minIntervalMs;
    if (now < earliestAt) {
      scheduleDeferredProbe(earliestAt - now);
      return;
    }
    clearDeferredProbe();
    const id = nextPingId;
    nextPingId += 1;
    lastPingSentAt = now;
    const timeoutMs = nextProbeTimeoutMs();
    const entry = {
      id: id,
      socket: ws,
      sentAt: now,
      timer: null,
    };
    probeInFlight = entry;
    lastProbe = { id: id, socket: ws, sentAt: now };
    entry.timer = setTimeout(function () {
      onProbeFailed(entry, false);
    }, timeoutMs);
    try {
      ws.send(JSON.stringify({ type: FRAME_TYPES.ping, id: id }));
    } catch {
      onProbeFailed(entry, true);
    }
  }

  function markAway() {
    awayFlag = true;
  }

  /**
   * The freeze ended every connection, ask and retry of this page, and a hidden page gets no
   * later wake. Start again, but only by asking the other pages first. Without a channel the
   * page cannot see a live peer, so it waits until it is visible.
   */
  function resumeHidden() {
    openPeerChannel();
    if (peerChannel) reconnectNow(false);
  }

  function onWake(event) {
    if (document.visibilityState === 'hidden') {
      markAway();
      if (started && event && event.type === 'resume') resumeHidden();
      yieldPendingSocket();
      return;
    }
    if (!started) return;
    if (reloadRequestedAt !== null) {
      // The page waits for a reload: never reconnect the old renderer. When the
      // reload is late, say so and offer the button.
      if (Date.now() - reloadRequestedAt >= RELOAD_ASSIST_DELAY_MS) {
        showReloadNeeded();
      }
      return;
    }
    if (stopped && currentState && currentState.id === 'peer-unverified') {
      // Only a hidden page waits for a peer it cannot verify. A visible page connects.
      retryNow();
      return;
    }
    // A focus event counts as a wake only after the page was away; other events always count.
    const realWake = !event || event.type !== 'focus' || awayFlag;
    awayFlag = false;
    const now = Date.now();
    const recoveryIdle =
      socket === null && retryTimer === null && cancelSessionCheckFn === null;
    if (!recoveryIdle && now - lastWakeAt < REMOTE_PING.wakeBurstMs) return;
    lastWakeAt = now;
    if (stopped || !socket) {
      reconnectNow(realWake);
      return;
    }
    if (socket.readyState === 3) {
      reconnectNow(realWake);
      return;
    }
    if (!authed || socket.readyState !== 1 || !supportsPing) {
      return;
    }
    sendProbe();
  }

  function onFreeze() {
    if (!started) return;
    markAway();
    clearDeferredWake();
    clearProbeState();
    lastRttMs = null;
    lastPongAt = -Infinity;
    lastWakeAt = -Infinity;
    cancelSessionCheck();
    clearTimers(true);
    clearOutageTimer();
    const ws = socket;
    socket = null;
    authed = false;
    supportsPing = false;
    failPendingCalls();
    if (ws) {
      try {
        ws.close(1000);
      } catch {
        // Already closed.
      }
    }
  }

  // ---------------------------------------------------------- overlay (U4)

  let overlay = null;
  let currentState = null;
  let restoreFocusTo = null;

  function appRoot() {
    return document.querySelector('ptah-root');
  }

  function buildOverlay() {
    const root = document.createElement('div');
    root.id = 'ptah-remote-overlay';
    root.className = 'ptah-ro';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-labelledby', 'ptah-ro-title');
    root.setAttribute('aria-describedby', 'ptah-ro-body');
    root.hidden = true;

    const sheet = document.createElement('div');
    sheet.className = 'ptah-ro-sheet';

    const head = document.createElement('div');
    head.className = 'ptah-ro-head';
    const spinner = document.createElement('span');
    spinner.className = 'ptah-ro-spin';
    spinner.setAttribute('aria-hidden', 'true');
    const title = document.createElement('h2');
    title.id = 'ptah-ro-title';
    title.className = 'ptah-ro-title';
    title.tabIndex = -1;
    head.appendChild(spinner);
    head.appendChild(title);

    const body = document.createElement('p');
    body.id = 'ptah-ro-body';
    body.className = 'ptah-ro-body';

    const meta = document.createElement('p');
    meta.className = 'ptah-ro-meta';
    meta.setAttribute('aria-hidden', 'true');

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ptah-ro-btn';
    button.addEventListener('click', function () {
      if (!currentState) return;
      const action = STATES[currentState.id].action;
      if (action === 'retry') retryNow();
      else if (action === 'reload') reloadPage();
    });

    const link = document.createElement('a');
    link.className = 'ptah-ro-btn';

    const live = document.createElement('p');
    live.className = 'ptah-ro-live';
    live.setAttribute('role', 'status');
    live.setAttribute('aria-live', 'polite');

    sheet.appendChild(head);
    sheet.appendChild(body);
    sheet.appendChild(meta);
    sheet.appendChild(button);
    sheet.appendChild(link);
    sheet.appendChild(live);
    root.appendChild(sheet);
    document.body.appendChild(root);
    return {
      root: root,
      spinner: spinner,
      title: title,
      body: body,
      meta: meta,
      button: button,
      link: link,
      live: live,
    };
  }

  function setMeta(text) {
    if (!overlay) return;
    overlay.meta.textContent = text || '';
    overlay.meta.hidden = !text;
  }

  /**
   * @param stateId key of STATES
   * @param reason unauthorized reason for the "Pair again" link
   * @param meta optional meta line (aria-hidden, outside the live region)
   * @param noAction hide the action (O8 while the automatic reload runs)
   */
  function showOverlay(stateId, reason, meta, noAction) {
    if (stateId === 'reconnecting' && hostQuitSeen()) stateId = 'restarting';
    const def = STATES[stateId];
    if (!def || !document.body) return;
    if (!overlay) overlay = buildOverlay();
    const wasOpen = !overlay.root.hidden;
    const changed =
      !currentState ||
      currentState.id !== stateId ||
      currentState.noAction !== !!noAction;
    currentState = { id: stateId, noAction: !!noAction };

    overlay.title.textContent = def.title;
    overlay.body.textContent = def.body;
    overlay.spinner.hidden = !def.busy && !noAction;
    setMeta(meta);

    const action = noAction ? null : def.action;
    overlay.button.hidden = action !== 'retry' && action !== 'reload';
    overlay.button.textContent =
      action === 'retry' ? RETRY : action === 'reload' ? RELOAD : '';
    overlay.link.hidden = action !== 'pair';
    overlay.link.textContent = action === 'pair' ? PAIR_AGAIN : '';
    if (action === 'pair') {
      overlay.link.setAttribute(
        'href',
        '/pair?reason=' + encodeURIComponent(reason || 'invalid'),
      );
    } else {
      overlay.link.removeAttribute('href');
    }

    if (!wasOpen) {
      const active = document.activeElement;
      restoreFocusTo =
        active && active !== document.body && !overlay.root.contains(active)
          ? active
          : null;
      const root = appRoot();
      if (root) {
        root.setAttribute('inert', '');
        root.setAttribute('aria-hidden', 'true');
      }
      overlay.live.textContent = '';
      overlay.root.hidden = false;
    } else if (changed) {
      // One announcement per state change after the first open (design 6.1).
      overlay.live.textContent = def.title + '. ' + def.body;
    }

    if (!wasOpen || changed) {
      if (action === 'retry' || action === 'reload') overlay.button.focus();
      else if (action === 'pair') overlay.link.focus();
      else overlay.title.focus();
    }
  }

  function hideOverlay() {
    if (!overlay || overlay.root.hidden) return;
    overlay.root.hidden = true;
    overlay.live.textContent = '';
    currentState = null;
    const root = appRoot();
    if (root) {
      root.removeAttribute('inert');
      root.removeAttribute('aria-hidden');
    }
    const target =
      restoreFocusTo && document.contains(restoreFocusTo)
        ? restoreFocusTo
        : document.querySelector('main');
    restoreFocusTo = null;
    if (target && typeof target.focus === 'function') target.focus();
  }

  // ------------------------------------------------------------------ start

  function start() {
    const token = readStorage(STORAGE_KEYS.token);
    if (!token.ok || !token.value) {
      // No token, or storage blocked: the pairing page explains both.
      goToPair(null);
      return;
    }
    started = true;
    if (document.wasDiscarded === true) {
      // Reserved for A3 cold recovery.
    }
    document.addEventListener('visibilitychange', onWake);
    document.addEventListener('resume', onWake);
    document.addEventListener('freeze', onFreeze);
    window.addEventListener('pagehide', closePeerChannel);
    window.addEventListener('pageshow', openPeerChannel);
    window.addEventListener('pageshow', onWake);
    window.addEventListener('online', onWake);
    window.addEventListener('storage', onStorageChange);
    window.addEventListener('focus', onWake);
    window.addEventListener('blur', markAway);
    showOverlay('connecting');
    connectOrYield(false);
  }

  if (document.body) {
    start();
  } else {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  }
})();
