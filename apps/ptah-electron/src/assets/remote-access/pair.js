/*
 * Ptah remote access pairing page (TASK_2026_2458 P1, design U3, plan 4.13.3).
 *
 * Served by the host at `/pair` with the pairing CSP (`script-src 'self'`,
 * `form-action 'none'`). Without this script the form is inert: it has no
 * `action` and no field has a `name`, so a native submit sends nothing.
 *
 * On submit: `preventDefault()`, clear the code field at once, then a
 * same-origin `POST /api/pair` with JSON `{ code, label? }`. A 200 reply token
 * goes only to localStorage of this exact origin (SEC-08). This page is the only
 * writer of the token. No state renders the code, the token or a hash. DOM
 * writes use textContent and attributes only.
 *
 * The constants below repeat `libs/backend/remote-access/src/lib/remote-access.constants.ts`.
 * `remote-access/browser/asset-parity.spec.ts` keeps them equal.
 */
(function () {
  'use strict';

  const STORAGE_KEYS = {
    token: 'ptah.remote.deviceToken.v1',
  };
  /** Unsent chat text of the renderer. bridge.js removes it on sign-out. */
  const DRAFTS_KEY_PREFIX = 'ptah.remote.drafts.v1.';
  /** A random, non-secret id per pairing. Only this page writes it; the renderer derives its draft key prefix from it and the device token. */
  const PAIRING_ID_KEY = 'ptah.remote.pairingId.v1';
  /** Set by bridge.js after the desktop app restarted; not a server reason. */
  const RESTARTED_REASON = 'restarted';
  const UNAUTHORIZED_REASONS = [
    'expired',
    'revoked',
    'invalid',
    'auth-required',
    'auth-timeout',
  ];
  const PROBE_KEY = 'ptah.remote.storageProbe.v1';
  const CODE_LENGTH = 8;
  const REQUEST_TIMEOUT_MS = 15000;

  const COPY = {
    title: 'Pair this device',
    paired: 'Paired',
    submit: 'Pair this device',
    checking: 'Checking...',
    checkingStatus: 'Checking the code',
    expired: 'Session expired. Pair this device again.',
    revoked: 'Signed out from the desktop.',
    signedOutHere: 'You signed out this device',
    signedOutHereHint:
      'All devices were signed out. Pair again from Ptah on your computer to keep using Ptah.',
    restarted: 'Ptah on your computer was restarted. Pair this device again.',
    notPaired: 'This device is not paired.',
    authTimeout:
      'Ptah took too long to sign in this device. Try opening Ptah again.',
    rejected: 'Code not accepted. Ask for a new code on the desktop.',
    wrongAddress: 'This code is correct. It is for a different address.',
    wrongAddressHint:
      'Open the address that Ptah shows with the code. Then enter the code again.',
    tooShort: 'Enter the 8 characters from the desktop.',
    paused: 'Pairing is paused. Try again later.',
    storageBlocked:
      'This browser blocks site storage. Allow it for this address to pair.',
    storeFailed: 'Pairing failed. Ask for a new code.',
    unreachable:
      'Cannot reach Ptah on the desktop. Check your connection and try again.',
    notAllowed: 'This address is not allowed by the desktop.',
    notAllowedHint:
      'Open Ptah with the address shown in Settings on your computer.',
    couldNotSend: 'Could not send pairing details. Reload and try again.',
    notSaved:
      'This browser did not save the sign-in. Allow site storage for this address, then ask for a new code.',
    success: 'This device is paired. Opening Ptah...',
  };

  const $ = function (id) {
    return document.getElementById(id);
  };

  const els = {
    title: $('pair-title'),
    bannerSlot: $('pair-banner-slot'),
    open: $('pair-open'),
    form: $('pair-form'),
    code: $('pair-code'),
    codeError: $('pair-code-error'),
    label: $('pair-label'),
    submit: $('pair-submit'),
    spinner: $('pair-spinner'),
    submitText: $('pair-submit-text'),
    status: $('pair-status'),
  };
  if (!els.form || !els.code || !els.label || !els.submit) return;

  let busy = false;
  let storageBlocked = false;

  // ---------------------------------------------------------------- helpers

  function normalizeCode(value) {
    return String(value || '')
      .toUpperCase()
      .replace(/[\s-]/g, '')
      .slice(0, CODE_LENGTH);
  }

  function formatCode(chars) {
    return chars.length > 4 ? chars.slice(0, 4) + '-' + chars.slice(4) : chars;
  }

  function probeStorage() {
    try {
      const storage = window.localStorage;
      storage.setItem(PROBE_KEY, '1');
      storage.removeItem(PROBE_KEY);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Replace the banner. A new node is inserted each time so that a
   * `role="alert"` or `role="status"` banner is announced.
   * @param tone 'info' | 'warn' | 'err'
   * @param role 'status' | 'alert'
   */
  function showBanner(tone, role, text, hint, focus) {
    clearBanner();
    if (!els.bannerSlot) return;
    const banner = document.createElement('div');
    banner.id = 'pair-banner';
    banner.className = 'pair-banner pair-banner-' + tone;
    banner.setAttribute('role', role);
    banner.tabIndex = -1;
    const line = document.createElement('p');
    line.className = 'pair-banner-text';
    line.textContent = text;
    banner.appendChild(line);
    if (hint) {
      const hintLine = document.createElement('p');
      hintLine.className = 'pair-banner-hint';
      hintLine.textContent = hint;
      banner.appendChild(hintLine);
    }
    els.bannerSlot.appendChild(banner);
    if (focus) banner.focus();
  }

  function clearBanner() {
    if (!els.bannerSlot) return;
    while (els.bannerSlot.firstChild) {
      els.bannerSlot.removeChild(els.bannerSlot.firstChild);
    }
  }

  function showCodeError(text) {
    els.codeError.textContent = text;
    els.code.setAttribute('aria-invalid', 'true');
  }

  function clearCodeError() {
    els.codeError.textContent = '';
    els.code.removeAttribute('aria-invalid');
  }

  function setBusy(value) {
    busy = value;
    els.code.disabled = value;
    els.label.disabled = value;
    els.submit.disabled = value;
    els.submit.setAttribute('aria-busy', value ? 'true' : 'false');
    els.spinner.hidden = !value;
    els.submitText.textContent = value ? COPY.checking : COPY.submit;
    els.status.textContent = value ? COPY.checkingStatus : '';
  }

  function setFormDisabled(value) {
    els.code.disabled = value;
    els.label.disabled = value;
    els.submit.disabled = value;
  }

  // ----------------------------------------------------------------- reason

  function showReason() {
    let reason;
    try {
      reason = new URLSearchParams(window.location.search).get('reason');
    } catch {
      reason = null;
    }
    if (!reason) return false;
    // invalid, auth-required and any unknown value show "not paired". Never echo the value.
    const known =
      UNAUTHORIZED_REASONS.indexOf(reason) !== -1 ? reason : 'invalid';
    if (known === 'expired') {
      showBanner('warn', 'status', COPY.expired);
    } else if (known === 'revoked') {
      showBanner('warn', 'status', COPY.revoked);
    } else if (reason === 'signed-out-here') {
      showBanner('info', 'status', COPY.signedOutHere, COPY.signedOutHereHint);
    } else if (reason === RESTARTED_REASON) {
      showBanner('info', 'status', COPY.restarted);
    } else if (known === 'auth-timeout') {
      showBanner('info', 'status', COPY.authTimeout);
      if (els.open) els.open.hidden = false;
    } else {
      showBanner('info', 'status', COPY.notPaired);
    }
    return true;
  }

  // ----------------------------------------------------------------- submit

  function removeDrafts() {
    // From the end: a removal moves the keys after it.
    for (let i = window.localStorage.length - 1; i >= 0; i -= 1) {
      const key = window.localStorage.key(i);
      if (key !== null && key.startsWith(DRAFTS_KEY_PREFIX)) {
        window.localStorage.removeItem(key);
      }
    }
  }

  /**
   * A new pairing must not show the unsent text of the earlier one, so the old
   * text goes first. If any step fails, the device is not paired.
   */
  function savePairing(token) {
    const saved = [];
    try {
      removeDrafts();
      const bytes = window.crypto.getRandomValues(new Uint8Array(16));
      const pairingId = Array.from(bytes, (byte) =>
        byte.toString(16).padStart(2, '0'),
      ).join('');
      window.localStorage.setItem(PAIRING_ID_KEY, pairingId);
      saved.push(PAIRING_ID_KEY);
      window.localStorage.setItem(STORAGE_KEYS.token, token);
      saved.push(STORAGE_KEYS.token);
      // A page of the earlier pairing can have written text until now.
      removeDrafts();
      return true;
    } catch {
      for (const key of saved) {
        try {
          window.localStorage.removeItem(key);
        } catch {
          // Storage became unavailable: nothing more to undo.
        }
      }
      return false;
    }
  }

  function onReply(status, body) {
    if (status === 200) {
      const token = body && typeof body.token === 'string' ? body.token : '';
      if (!token) {
        finish();
        showBanner('err', 'alert', COPY.couldNotSend);
        els.code.focus();
        return;
      }
      if (!savePairing(token)) {
        finish();
        showBanner('err', 'alert', COPY.notSaved, null, true);
        return;
      }
      els.title.textContent = COPY.paired;
      els.status.textContent = '';
      els.spinner.hidden = true;
      showBanner('info', 'status', COPY.success);
      window.location.replace('/');
      return;
    }
    finish();
    // Only a 400 names its refusal. An absent, unreadable or unexpected body
    // leaves no reason, so it keeps the uniform F6 error below.
    const reason =
      status === 400 && body && typeof body.reason === 'string'
        ? body.reason
        : '';
    if (reason === 'wrong-address') {
      // The code matched but belongs to another address. That is not a typing
      // mistake, so the code field stays clean and a banner explains instead.
      // This page never learns which address, so the copy names none.
      showBanner(
        'warn',
        'alert',
        COPY.wrongAddress,
        COPY.wrongAddressHint,
        true,
      );
    } else if (status === 400 || status === 401) {
      showCodeError(COPY.rejected);
      els.code.focus();
    } else if (status === 429) {
      showBanner('warn', 'alert', COPY.paused, null, true);
    } else if (status === 503) {
      showBanner('err', 'alert', COPY.storeFailed);
      els.code.focus();
    } else if (status === 403) {
      showBanner('err', 'alert', COPY.notAllowed, COPY.notAllowedHint, true);
    } else if (status === 502 || status === 504 || status === 0) {
      showBanner('err', 'alert', COPY.unreachable);
      els.code.focus();
    } else {
      showBanner('err', 'alert', COPY.couldNotSend);
      els.code.focus();
    }
  }

  function finish() {
    setBusy(false);
    els.code.value = '';
  }

  function onSubmit(event) {
    event.preventDefault();
    if (busy || storageBlocked) return;
    const chars = normalizeCode(els.code.value);
    if (chars.length !== CODE_LENGTH) {
      showCodeError(COPY.tooShort);
      els.code.focus();
      return;
    }
    const label = els.label.value.trim();
    const code = formatCode(chars);
    const body = JSON.stringify(
      label ? { code: code, label: label } : { code: code },
    );
    // Clear the code at dispatch, for every outcome (design 5.2).
    els.code.value = '';
    clearCodeError();
    clearBanner();
    setBusy(true);

    const controller =
      typeof AbortController === 'function' ? new AbortController() : null;
    let settled = false;
    // The first of reply, failure or timeout wins. The timeout stays armed while the
    // 200 or 400 body is read, so a stalled body releases the form into F10.
    const done = function (status, json) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      onReply(status, json);
    };
    const timer = setTimeout(function () {
      if (settled) return;
      if (controller) controller.abort();
      done(0, null);
    }, REQUEST_TIMEOUT_MS);
    const request = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body,
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
    };
    if (controller) request.signal = controller.signal;

    window
      .fetch('/api/pair', request)
      .then(function (response) {
        if (settled) return undefined;
        // A 200 body carries the token and a 400 body names the refusal. Both
        // are read under the armed timeout; a body that is absent, empty or not
        // JSON rejects here and settles with no body at all.
        const status = response.status;
        if (status !== 200 && status !== 400) return done(status, null);
        return response.json().then(
          function (json) {
            done(status, json);
          },
          function () {
            done(status, null);
          },
        );
      })
      .catch(function () {
        done(0, null);
      });
  }

  function onCodeInput() {
    const chars = normalizeCode(els.code.value);
    const formatted = formatCode(chars);
    if (els.code.value !== formatted) els.code.value = formatted;
    if (els.code.getAttribute('aria-invalid') === 'true') clearCodeError();
  }

  // ------------------------------------------------------------------- init

  els.form.addEventListener('submit', onSubmit);
  els.code.addEventListener('input', onCodeInput);

  if (!probeStorage()) {
    storageBlocked = true;
    setFormDisabled(true);
    showBanner('err', 'alert', COPY.storageBlocked);
    return;
  }
  const hasBanner = showReason();
  if (!hasBanner) els.code.focus();
})();
