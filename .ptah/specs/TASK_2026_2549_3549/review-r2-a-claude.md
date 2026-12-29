# Code Logic Review (round 2, lane A) — `TASK_2026_2549_3549`

## Summary

| Metric              | Value          |
| ------------------- | -------------- |
| Overall score       | 4/10           |
| Assessment          | NEEDS_REVISION |
| Blocking issues     | 1              |
| Serious issues      | 1              |
| Moderate issues     | 0              |
| Failure modes found | 2              |

The permission and binding design holds. Two of the new features fail on normal use.

## Blocking: every `ptah.files.*` call in `execute_code` fails

- File: `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/native-tool-bridge.ts:392-414` (`path()` and `files`).
- Scenario: the model runs `return await ptah.files.read("package.json")`. `path()` returns `resolve(root, file)`, an absolute path. The real `files.read` rejects every absolute path (`namespace-builders/system-namespace.builders.ts:720-727`, "Absolute paths are not allowed").
- Impact: `read`, `readJson` and `list` never work. The model sees only a generic tool failure. Three of the six advertised functions are dead.
- Why tests pass: `native-tool-bridge.spec.ts:165` replaces `files.read` with a mock that accepts any path.
- Fix: after `validate`, return `relative(root, resolve(root, file)) || '.'`. Add one spec that uses the real `buildFilesNamespace`.

## Serious: a screenshot over 384 KiB fails the whole tool call

- File: `apps/ptah-electron/src/di/pi/pi-tools.ts` (`screenshotResult`), consumed by `pi-runtime.ts:785-790`, limits in `pi-images.ts:4,28-44,57-63`.
- Scenario: `fullPage: true`, `format: "png"`, or a large busy page gives an image over 384 KiB. `promptImages` throws, the catch at `pi-runtime.ts:826` sends `refused: Tool execution failed`.
- Impact: the model loses the image, the caption and the saved file path, although the capture (and any `saveTo` write) succeeded. A retry fails the same way.
- Fix: in `screenshotResult`, keep only images that pass `validImages`. Otherwise drop the image and add a text line: too large to attach, use `saveTo`, jpeg, a lower quality or `ptah_browser_content`. Add a spec with an oversized image. The rest of the fix needs no change outside `pi-tools.ts`.

## Answers to the six questions

1. Sandbox reach: the API object is an allow-list built from nothing (`native-tool-bridge.ts:399-437`). `route` and `cron` stubs only refuse. The dispatcher spreads this scoped object, not the host API (`protocol-dispatcher.ts:5069-5078`). The engine gives no `process` or `require`. I probed two escapes on Node 26 (patched `Promise.prototype.then`, stack overflow at a host call); neither reached the host. `node:vm` is still not a proven boundary (stated in the engine header), and the shell card with full code is the right treatment. The card shows the whole code. The description claims nothing false apart from the broken `files` functions above.
2. Binding: correct. Session id, root, profile and capability come from the host session. `browserApproval` is the same expression as for Claude (`sdk-query-options-builder.ts:2876`). The child/main policy kind and the real-profile card use the same guard. The browser `file:` roots are the open workspace folders, as for Claude.
3. Abort: stop, close and mode change reach `execute_code` (the gate's policy signal and the session signal are combined at `native-tool-bridge.ts:796`) and the real-profile approval wait. A sandbox browser action already in progress is not interrupted; that is the same as for Claude.
4. Other callers: correct. The only other use of the new kinds is the native catalog (`effective-tool-list.ts:284`), and `list()`, `prepareRequest` and the gate keep non-Pi sessions out. Subagents still exclude `execute_code` (`pi-subagent.ts:123`). The narrowed gate deny matches the catalog names.
5. Screenshots: text-only, error, saved-file and no-image-model cases are correct. Large images are not (above).
6. `file:` and redirects: no wider than for a Claude chat. The bridge check is stricter for a direct URL. Redirects and `window.location` are still limited by the browser's own check of the final page against the open folders.

## Not verified

- No app, real profile or model was run. No jest run.
- Whether the Pi call deadline or idle timer can expire while a real-profile approval card waits (the wait is not wrapped in `waitForUser`, `pi-runtime.ts:681`). Worth one check.

## Verdict

REVISE. Confidence HIGH for both findings (traced in code). Top risk: `execute_code` file access is broken and the mocked spec hides it.

## Coordinator response

- **File functions in `execute_code`:** confirmed and fixed. The bridge passes a relative path. A new test uses the real files API.
- **Large screenshot:** confirmed and fixed for every tool result with images (`fitToolImages`). The text stays, and a note tells the model which images were left out.
- **Deadline during a browser profile approval:** confirmed. A tool stopped after 90 seconds, but the approval can wait 5 minutes. Browser tools, `execute_code` and MCP tools get the long deadline in `pi-runtime.ts`.
