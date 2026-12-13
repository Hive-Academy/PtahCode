## Verdict
REVISE

## Per-defect check

1. **Fixed.** Production `fail()` preserves `CodexHomeMismatchError` (`codex-app-server-process.ts:739–743`). The `read()` catch passes the requested home to `startFailure()` (`codex-account-probe.ts:375`).
2. **Partial.** Both mismatch paths use the helper and preserve unknown for EACCES and other non-ENOENT failures. But `statSync` follows dangling symlinks and returns ENOENT for the missing target (`codex-account-probe.ts:441–452`). Check the home entry with `lstatSync` before declaring it absent and test a dangling link.
3. **Partial.** The enabled-CLI tests cover settled missing, busy and unknown snapshots. A failed read still returns undefined (`auth-status-cache.ts:285–288`), becomes null (`providers-settings.component.ts:1288`) and passes `complete` (`connection-usage.ts:162`). Preserve unknown on failure and test that path.
4. **Fixed.** Missing home selects `not-checked` for a saved key and retains `needs-key` for an empty slot.
5. **Fixed for tab switches.** The static Targets panel gets tabindex 0 and a panel with an enabled button gets −1. Tests cover switching both ways.
- **Coverage gap closed.** Both `credentials-tab.component.spec.ts` and `connection-detail-drawer.component.spec.ts` reject “No key saved” for unreadable keys.

## Notes

Static review of the scoped HEAD diff only. No tests or Electron runs. The panel effect does not rescan when only projected content changes within the same tab, and the selector can match hidden controls.
