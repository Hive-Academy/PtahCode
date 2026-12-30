# Linux shutdown review

Reviewed commit `eab38e20f6` (`main...HEAD`). **REVISE**

## Finding

**Serious — Cleanup can outlast the shutdown inhibitor.** `apps/ptah-electron/src/activation/system-shutdown.ts:37-40`, `apps/ptah-electron/src/activation/shutdown.ts:890-897,982,1027`

On a host with a five-second delay, start shutdown with a live browser profile whose Chrome process ignores its close request. The driver waits ten seconds before escalating (`libs/backend/vscode-lm-tools/src/lib/code-execution/services/chrome-profile-launch.ts:54,263-272`). The quit chain allows fifteen seconds for profile disposal and awaits it before reissuing quit. At five seconds logind can proceed while Electron is still alive, exposing the main process to the same GPU teardown race. This also happens if shutdown arrives shortly after an ordinary quit has entered that wait. The observed 3.2-second quits in context.md do not bound this path. The system delay is finite even if Ptah never exits.

Use the configured [logind InhibitDelayMaxUSec](https://www.freedesktop.org/wiki/Software/systemd/inhibit/) to set a shared deadline with exit headroom on the first shutdown signal. Apply it to an already running disposal too. Prioritize critical persistence, bound remaining waits and ensure exit before expiry if graceful quit stalls. Preserve the ordinary quit budgets and the extra time on hosts with longer delays. Test a stalled profile close with fake time for both fresh and deferred quits, including a repeat signal that must not extend the deadline.

## Checked and correct

- Electron 44.4.3's [listener setup](https://raw.githubusercontent.com/electron/electron/v44.4.3/lib/browser/api/power-monitor.ts) misses the first shutdown listener. The logger registers first in production. Adding the second shutdown listener enables inhibition, and the resume registration also covers standalone installation. The logger runs before quit.
- The [native event bridge](https://raw.githubusercontent.com/electron/electron/v44.4.3/shell/browser/api/electron_api_power_monitor.cc) and [Linux observer](https://raw.githubusercontent.com/electron/electron/v44.4.3/shell/browser/lib/power_observer_linux.cc) retain an acquired descriptor on prevention. A false shutdown signal is ignored. Cancellation cannot undo a quit already requested. If Ptah remains alive, the listener and retained lock remain available for another signal. Sleep uses a separate descriptor. The no-op resume listener leaves other suspend and resume callbacks intact.
- In `main.ts:105-108,190-207,526-592` only the instance holding the single-instance lock installs the handler. The platform guard leaves macOS and Windows unchanged. Quit handlers register synchronously before asynchronous boot completes. Early quit uses available refs and the normal boot abort and drain path.
- [Electron Browser::Quit](https://raw.githubusercontent.com/electron/electron/v44.4.3/shell/browser/browser.cc) ignores extra quit calls while windows are closing after before-quit. During deferred will-quit the Ptah guard prevents a repeat signal from bypassing disposal. Rejections reaching the deferred finally still schedule another quit.

## Verification limits

Static review only. The spec models listener counting and checks prevention and quit calls. Its boolean represents a request for inhibition. Native acquisition is asynchronous and can fail, so the comments at `system-shutdown.ts:20-22,39` assume successful acquisition. The fake cannot establish descriptor ownership, cleanup completion or exit timing. I did not run Jest, reproduce the private D-Bus probe, inspect the reported journal or crash records, or exercise a packaged shutdown. The listener defect is confirmed independently. Attribution of the reported SIGTRAPs remains unverified.
