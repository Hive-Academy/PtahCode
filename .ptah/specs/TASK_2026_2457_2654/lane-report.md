# Hands-on refusal notice

The backend reports a deferred switch in either direction. The header explains which restrictions still apply to the message. A successful ordinary continuation or another toggle clears the hint.

## Files changed

- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts` — Compare requested and applied roles before the queue return and exclude native streamless runtimes.
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-continue-slash-before-resume.spec.ts` — Cover both refused switches, queued work, idle restarts and ordinary sessions.
- `libs/frontend/chat-types/src/lib/chat-types.ts` — Declare the optional runtime hint on TabState.
- `libs/frontend/chat-state/src/lib/tab-manager.service.ts` — Set the hint and clear it atomically when Hands-on changes.
- `libs/frontend/chat-state/src/lib/tab-persistence.ts` — Exclude pending feedback from persistence and clear it on restore.
- `libs/frontend/chat-state/src/lib/tab-restore-command-center.spec.ts` — Verify save and restore discard the hint.
- `libs/frontend/chat/src/lib/services/message-sender.service.ts` — Record successful direct and queued continuations independently of enforcement feedback.
- `libs/frontend/chat/src/lib/services/message-sender.command-center.spec.ts` — Check pending and normal responses across both paths.
- `libs/frontend/command-center/src/lib/components/command-center-header.component.ts` — Render the requested direction-specific notice using the provider warning styles.
- `libs/frontend/command-center/src/lib/components/command-center-header.component.spec.ts` — Check status copy, visibility, clearing and separation from the provider warning.
- `libs/frontend/command-center/src/lib/components/command-center-page.component.html` — Bind the selected Command Center tab’s pending hint to the header.

## Template changes

- In command-center-header.component.ts the inline template adds a conditional paragraph with role="status" and the existing warning classes. Hands-on selects the copy. The provider warning retains its separate condition.
- In command-center-page.component.html the header receives [rolePending]="commandTab()?.commandCenterRolePending === true".

## Decisions

- Keep the requested toggle state. Use the existing idle retry logic and tab setter, so the page TypeScript needs no change.
- Preserve the slash router, queue enforcement rules and provider warning semantics. Exclude streamless native providers because the live-stream helper also recognizes them.
- Use the existing Command Center design and signal inputs for both hosts. Both ui-ux-designer and angular-frontend-patterns were available.
- Ptah inspect, grep and read_symbol rejected the worktree root. Used absolute paths inside W. The dependency graph was unavailable.

## Focused checks

W is /home/<user>/projects/PtahCode/.claude-worktrees/hands-on-refusal-notice. Each line below ran separately. The first header run failed two assertions because the selector matched the existing session badge. Scoping it to the status paragraph fixed both.

```bash
cd "$W" && npx jest --config $W/libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath $W/libs/backend/rpc-handlers/src/lib/chat/session/chat-continue-slash-before-resume.spec.ts  # PASS 66
cd "$W" && npx jest --config $W/libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath $W/libs/frontend/chat/src/lib/services/message-sender.command-center.spec.ts  # PASS 15
cd "$W" && npx jest --config $W/libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath $W/libs/frontend/command-center/src/lib/components/command-center-header.component.spec.ts  # PASS 8
cd "$W" && npx jest --config $W/libs/frontend/chat-state/jest.config.ts --runInBand --coverage=false --runTestsByPath $W/libs/frontend/chat-state/src/lib/tab-restore-command-center.spec.ts  # PASS 7
cd "$W" && npx eslint $W/libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts $W/libs/backend/rpc-handlers/src/lib/chat/session/chat-continue-slash-before-resume.spec.ts $W/libs/frontend/chat-types/src/lib/chat-types.ts $W/libs/frontend/chat-state/src/lib/tab-manager.service.ts $W/libs/frontend/chat-state/src/lib/tab-persistence.ts $W/libs/frontend/chat-state/src/lib/tab-restore-command-center.spec.ts $W/libs/frontend/chat/src/lib/services/message-sender.service.ts $W/libs/frontend/chat/src/lib/services/message-sender.command-center.spec.ts $W/libs/frontend/command-center/src/lib/components/command-center-header.component.ts $W/libs/frontend/command-center/src/lib/components/command-center-header.component.spec.ts $W/libs/frontend/command-center/src/lib/components/command-center-page.component.html  # PASS with three max-lines warnings
cd "$W" && npx tsc --noEmit --project $W/libs/frontend/chat-types/tsconfig.lib.json  # PASS
cd "$W" && npx tsc --noEmit --project $W/libs/backend/rpc-handlers/tsconfig.spec.json  # PASS
cd "$W" && npx tsc --noEmit --project $W/libs/frontend/chat-state/tsconfig.spec.json  # FAIL
cd "$W" && npx tsc --noEmit --project $W/libs/frontend/chat/tsconfig.spec.json  # FAIL
cd "$W" && npx tsc --noEmit --project $W/libs/frontend/command-center/tsconfig.spec.json  # FAIL
```

```bash
cd "$W" && npx tsc --noEmit --project $W/libs/frontend/chat-state/tsconfig.lib.json  # PASS
cd "$W" && npx tsc --noEmit --project $W/libs/frontend/chat/tsconfig.lib.json  # PASS
cd "$W" && npx tsc --noEmit --project $W/libs/frontend/command-center/tsconfig.lib.json  # PASS
```

The three frontend spec type-checks failed. A diagnostic-filtered rerun of each found no errors in changed files. Chat-state reported 29 errors including session-identity.spec.ts:195. Chat reported 395 including resize-handle.component.spec.ts:7. Command-center reported 20 including command-center-page.component.spec.ts:952. These projects also reported BigInt target errors outside the task scope.

## Limits

ESLint skipped @nx/enforce-module-boundaries because the project graph was uncached. Angular TestBed rendered the header in Jest. No Electron visual check or full template compilation was run under the focused lane rules. tsc does not check Angular templates. No changes to shared types or task.md by this lane. No commit or push.


## Fix round 1

1. In chat-session.service.ts pending orchestrator limits now require a live Claude lifecycle query. chat-continue-slash-before-resume.spec.ts covers busy Codex and provider-session streams started without a role.
2. In message-sender.service.ts direct and queued sends pass the prompt to recordContinueRole. A slash prompt preserves the hint unless pending is explicit, covered in message-sender.command-center.spec.ts.
3. Both setting and clearing the hint require commandCenterOrigin. The sender spec checks that ordinary tabs receive neither update.
4. A successful Command Center chat:start clears pending feedback. The sender spec verifies that an ordinary start leaves it alone.
5. The inline template in command-center-header.component.ts and its spec now say the switch applies to the next message after current work finishes. Both directions retain the exact access explanation. No other template changed this round.

### Decisions

A slash response lacks a reliable indication that the query changed, so all slash prompts without an explicit pending flag preserve the notice until a normal successful send, a successful new start or another toggle. Leading whitespace is ignored.

### Results

All 101 focused tests passed. ESLint returned zero errors and three max-lines warnings. All four requested TypeScript checks passed. Header rendering was tested in Angular TestBed. No Electron visual run or full Angular template check was performed.

```bash
W=/home/<user>/projects/PtahCode/.claude-worktrees/hands-on-refusal-notice
cd "$W" && npx jest --config $W/libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath $W/libs/backend/rpc-handlers/src/lib/chat/session/chat-continue-slash-before-resume.spec.ts  # PASS 68 tests
cd "$W" && npx jest --config $W/libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath $W/libs/frontend/chat/src/lib/services/message-sender.command-center.spec.ts  # PASS 18 tests
cd "$W" && npx jest --config $W/libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath $W/libs/frontend/command-center/src/lib/components/command-center-header.component.spec.ts  # PASS 8 tests
cd "$W" && npx jest --config $W/libs/frontend/chat-state/jest.config.ts --runInBand --coverage=false --runTestsByPath $W/libs/frontend/chat-state/src/lib/tab-restore-command-center.spec.ts  # PASS 7 tests
cd "$W" && npx eslint $W/libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts $W/libs/backend/rpc-handlers/src/lib/chat/session/chat-continue-slash-before-resume.spec.ts $W/libs/frontend/chat/src/lib/services/message-sender.service.ts $W/libs/frontend/chat/src/lib/services/message-sender.command-center.spec.ts $W/libs/frontend/command-center/src/lib/components/command-center-header.component.ts $W/libs/frontend/command-center/src/lib/components/command-center-header.component.spec.ts $W/libs/frontend/chat-state/src/lib/tab-restore-command-center.spec.ts $W/libs/frontend/chat-types/src/lib/chat-types.ts $W/libs/frontend/chat-state/src/lib/tab-manager.service.ts $W/libs/frontend/chat-state/src/lib/tab-persistence.ts $W/libs/frontend/command-center/src/lib/components/command-center-page.component.html  # PASS with 3 warnings
cd "$W" && npx tsc --noEmit --project $W/libs/backend/rpc-handlers/tsconfig.spec.json  # PASS
cd "$W" && npx tsc --noEmit --project $W/libs/frontend/chat/tsconfig.lib.json  # PASS
cd "$W" && npx tsc --noEmit --project $W/libs/frontend/chat-state/tsconfig.lib.json  # PASS
cd "$W" && npx tsc --noEmit --project $W/libs/frontend/command-center/tsconfig.lib.json  # PASS
```

