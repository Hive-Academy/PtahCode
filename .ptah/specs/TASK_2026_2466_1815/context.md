# Context: #1815 unreachable key-state label fallbacks

- Type: BUGFIX (dead/forbidden copy removal). Depth: Partial (one shared lib file + its spec).
- Origin: follow-up of PR #1811 / TASK_2026_2464_8bf0, completion report section 4 and code
  review finding F-4.
- Surface: `libs/frontend/core/src/lib/services/connection-credential-labels.ts` and its spec.
  `@ptah-extension/core`, consumed by `libs/frontend/chat` settings/providers surfaces.

## The defect

`API_KEY_SUBTITLES` carried `none`, `unreadable`; `CODEX_API_KEY_SUBTITLES` added
`not-active`, `active-unsaved`. These four strings are forbidden on the native provider
surfaces (state matrix D1 / M-03, M-04, M-09, M-10; R-12 AC2) because the resolved native state
copy already names each of those key states. They are also unreachable: the only production
caller that supplies `keyState` is the connection drawer
(`connection-detail-drawer.component.ts:255-264`), and its subtitle returns
`nativeDrawerSubtitle(native, ...)` before it ever reads `labels.drawerSubtitle`
(`:320-324`), for every native API id (`:276-296`). No other caller passes `keyState`
(grep of `credentialLabels(` across the repo).

## Scope

- Remove the four rows; keep `stored: 'Key saved on this machine'`, the approved D1 M-01
  wording.
- Collapse the Codex-only table once it adds nothing.
- Keep the exported API (`CredentialKeyState`, `CredentialLabelDetails`, `CredentialLabels`,
  `credentialLabels`) stable: callers still describe all five state facts, the table simply
  no longer turns four of them into copy.
- Spec: pin `stored` and pin `null` for the four removed states on both API ids.
