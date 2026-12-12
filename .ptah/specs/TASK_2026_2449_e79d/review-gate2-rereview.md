# Gate 2 re-review · TASK_2026_2449_e79d

## Verdict

**REVISE** · 11 original findings resolved, 4 partly resolved. Hold P1. The most consequential gap is that Clear finished can target a session with a scheduled wake-up or a child that became active while another tab was awaiting confirmation.

Reviewed the 1,854-line revision of `implementation-plan.md`, including the D29 seam update in `revision-gate2.md:64–68`. Line references below are to that plan unless a file is named. This is a document and source review only. No tests, builds or visual checks ran.

## Finding status

| Finding # | Original severity | Resolved | Note |
|---|---|---|---|
| 1 | Serious | Yes | 331–359, 1109–1118, 1778 separate structural equality from live chips and resolution. The actual computed gets the identity, hint, name and FLIP assertions. |
| 2 | Serious | Partly | 484–540, 632–634, 1777 cover board indexing, the legacy relation bypass and production measurement. The needs-you path still scans across workspaces during aggregation. See issue 3. |
| 3 | Serious | Partly | 173–198, 278–288, 1775 cover failure, reset, retry, restart, self-exclusion and ties. The newly routed detach/rebind case is still marked deferred. See issue 4. |
| 4 | Serious | Partly | 1681–1693, 1786 add snapshots, request guards, rendered membership and real P/B/C cases. The hold starts late and the finalizer skips a fallback. See issue 5. |
| 5 | Serious | Yes | 856–886, 957–986, 1781 distinguish explicit requests from repair, use actual tree membership, retain the final narrow-mode request and test one announcement. |
| 6 | Serious | Yes | 761–806, 888–893, 1785 specify closest-row ownership, chord precedence, no-op isolation and Orchestra Escape tests. Interim typing is covered under issue 6. |
| 7 | Serious | Yes | 687–723, 808–854, 1786 cover owner restoration, draft and composition retention, single submit and stale completions in the real Rail. |
| 8 | Serious | Yes | 391–434, 557–582, 1780 separate orphan and board data and count running identities, duplicate tiles and off-board children independently. |
| 9 | Serious | Yes | 625–642, 1119, 1786 route actual row and action focus to tint and cover blur, reparent and successor cases. |
| 10 | Serious | Yes | 651–657, 677–678, 1785 include the denial field and actions, defaults for other hosts and forward/reverse Tab walks. |
| 11 | Moderate | Yes | 1171–1209, 1238–1248, 1754–1757, 1789 cover padding, own-row rings, both name paths and the dense capture. |
| 12 | Moderate | Yes | 923–955, 1760–1761, 1787 cover tile identity, carried blocks, reduced motion, permutation rejection before baselining and the 20-tile run. |
| 13 | Moderate | Yes | 994–1013, 1576, 1625, 1670–1673 migrate the original fixtures and helper imports. Extend the doubles for the added FA-13 contract in issue 2. |
| 14 | Moderate | Partly | 1377–1417, 1551, 1590–1591 preserve the push gate and integrated checks but leave competing start rules and an interim type gap. See issue 6. |
| 15 | Minor | Yes | 311–312, 1455–1456, 1505–1510, 1733–1737 give B1 four sources, B3 the constant and B7b the private grouping cleanup. |

## FA-13, D24, D28 check

**FA-13 / D25, D26, D29, D30.** B5 owns the item, predicate, confirm options, single close seam and formatter. B6 owns counts and forwarding. B7a owns confirmation, sequential closes, live output and focus. Placement directly above Close session, count, keyboard access, widths and existing dialog are specified. The service and options are exported at `chat/src/lib/services/index.ts:34–38`. The boolean confirm and Keep Open / Close error styling match `confirmation-dialog.service.ts:35–46` and `tab-manager.service.ts:1515–1523`. The sole FA-13 close call uses `CanvasStore.removeTile` (386–391), preserves refusal, accepts the future expected session id and imports no sibling service. No FA-13 RPC, backend or chat-state write is planned. Lines 1611–1616, 1659–1660, 1723–1726, 1758–1759 and 1792 cover the AC-13.7 categories, including reason fixtures and both Electron themes. Issues 1–2 and 7 address remaining gaps.

**D24.** The P1 write sets and focused verification targets are disjoint. B1 owns chat-types and chat-state, B2 owns chat-ui, chat and notification-center, and B3 owns canvas. B4 through B7b write and run lane checks only in canvas. B6 → B7a → B7b dependencies agree with the order table. The orchestrator owns renderer template checks after B5, B6 and B7a, deferred suites, integrated related tests, lint/typecheck and renderer templates. Lines 1394–1400 prohibit pushing until B7b acceptance and integrated success. Issue 6 covers the earlier dependencies.

**D28.** Lines 1401–1410 and 1428–1436 stay within the original method, file and spec limits. The agent-adoption spec is verification-only. No later batch writes chat-state. The supplied brief allowed a pending residual. The live decision log now records option A in `decisions.md:35` as D32. This supersedes only that residual. See issue 4.

## New issues

1. **Serious · 226–229, 1020–1029, 1087–1093, 1792, 1839. Finished can include live work.** `compact-session-card.component.ts:692–708` can emit done for a tab with messages. `chat-types.ts:502–517` and `tab-manager.service.ts:1991–2003` distinguish sleeping with session crons from pending tasks. An empty task array does not establish completion. Even `closeTab:1505–1512` treats sleeping and awaiting-background as active work. Require present facts, done and an idle terminal status (`loaded`), retaining all request, queue and work guards. Test both excluded statuses with messages and empty tasks, missing facts and positive done/stopped/handoff cases. Freeze the confirm-time candidate identities and denominator. Before each dispatch recheck workspace, parent membership, session identity and eligibility. Skip changed candidates with a reason. Test a second child going live or rebinding while the first per-tab dialog is open. Preserve existing per-tab confirmations.

2. **Serious · 997–1006, 1075–1093, 1625, 1670, 1704–1706. Board cannot obtain the specified current set through its view contract.** The event carries only the parent id. The structural tree lacks session ids, title, needs and eligibility. Rail owns those inputs. Add a Rail view method returning the current parent title and ordered eligible tab/session pairs, using the same indexed data as the menu count. Read it on open, confirmation and per-dispatch validation. Expose a scoped trigger-focus method that invokes the originating Card's trigger on cancel per D30. Update B4's token, B6's Rail and CardStub (count and output), and B7a's doubles and real-rail specs. Assert the exact kebab regains focus on Escape with no close or announcement.

3. **Serious · 1080–1082, 1116, 1132–1146, 1777. The production lookup budget excludes a path used by the roll-up.** `canvas-rail.component.ts:371–376,430–438` routes session-only notifications through an ordered tile scan and `findTabByIdAcrossWorkspaces`. Repeated `needsFor` calls feed attention counts and FA-13. Build one per-tile needs index using the existing facts map, exact tiled tab id first, then first ordered tile per SDK id, preserving workspace filtering and request order. Use it for summaries and finished counts. Include a session-only notification and duplicate SDK tiles in the 50-tile production test. Assert correct assignment and zero cross-partition calls through both aggregations.

4. **Serious · 180–195, 1401–1410, 1431–1453, 1816, 1837, 1845–1851. The plan records the opposite disposition to D32.** Replace the accepted follow-up with the two authorized one-line lineage-only helper calls in `detachSessionAndMarkLoaded` and `attachSession`. Add the lost-file → unrelated bind → old children no longer adopted regression in `tab-manager.handoff-adoption.spec.ts`. Keep first/same binding intact. Remove AD15's suggestion that `applyResumingSession` clears lineage. Leave that method, message-sender and every other unlisted hunk untouched.

5. **Serious · 1001–1002, 1110–1111, 1546–1550, 1681–1693. Close repair can still consume stale visibility.** `pendingClose` starts after removal. Board's computed first-tile fallback and passive writes (`canvas-rail-board.component.ts:403–409,546–588`) can already have run. Input membership can also advance while AD14 holds the previous tree. Arm the request before dispatch, suppress competing repair for the removal, release on cancellation, failure or invalidation, and finalize only once the rendered projection excludes the id. Guard a null neighbor. For lost rail focus use neighbor, folded toggle, then empty-board New session per AC-9.5. Test an intervening render, held projection and folded-only survivors.

6. **Moderate · 803–806, 1381–1383, 1411–1416, 1551, 1590–1591, 1736, 1841. Make the D24 barrier explicit.** Require all P1 acceptances before B4, then B1–B4 before B5. Remove the superseded D27 bypass. Keep B6, B7a, B7b and the push gate as written. Make the new outer `focusRow` and `focusEscapeTarget` callbacks optional with guarded fallback through B7a, then required in B7b. Making only the old field optional cannot satisfy existing callers such as `orchestra-canvas.component.ts:203–218`. Keep full compiler results.

7. **Moderate · 1058–1065, 1080–1083, 1659–1660, 1792. Resolve two FA-13 edge cases explicitly.** Design §5 line 123 excludes orphans, while the plan excludes only childless orphans. Apply the design exclusion to orphan X even with finished child Y, retain X's roll-up per finding 8 and test that combination. For a partial result containing only closed and already-gone tabs, keep the confirm-time denominator and omit the skipped suffix when no skipped reasons exist. Assert the bare partial text and avoid announcing “0 skipped” with an empty list.
