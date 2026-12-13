Verdict: APPROVED

## Gate 1.7 round 3 disposition

| Round 2 finding | Disposition | Revision 3 evidence |
| --- | --- | --- |
| 1. Quit and loopback revocation | Resolved | DS-7, S13 and §3.4 distinguish tailnet pairing from loopback pairing. U1 retains the all-device disable warning (lines 558–561). P1L explicitly requires pairing again after quit or listener stop in both the spec (line 334) and U2 (line 98). Restart still checks trust. This satisfies R-P1-02, R-P1-17, R-P1-28, R-P1-34, D-06 and D-42. |
| 2. Startup failures without optional fields | Resolved | §§7–7.1 use the enable result or retained startup notice. S11 names the configured local port and returns the switch to off. S9A/B preserve Funnel inspection even without the offending port. S9C explains root refusal. S15A gives the store path and opens S14R for confirmed replacement. These fallbacks satisfy R-P1-04, R-P1-26, R-P1-28, R-P1-30, SEC-14 and SEC-21. |

No new blocker appeared in the changed text. This final pass covered the two outstanding items and revision 3 edits only. The ten earlier resolutions stand.

## Implementation notes (non-blocking)

- **Startup and status.** Keep the startup cause available to the desktop until read. Supply the configured local port even after a failed bind, without presenting a listening URL. Use the instance’s tailnet port in the combined Funnel warning in place of the example 8443. Treat S1 as transient while the cause arrives. Keep §7 fields optional, avoid promising connectivity when freshness is unknown and end S2 on a terminal local-only result as revised.
- **Manual setup.** Wire the U1 demo’s enabled confirmation to S5 in production. Reset the nested R2 confirmation on Back and every recheck. Withhold removal commands when recheck data is missing. Bind each offer and confirmation to the checked port and target, including manual 443 and the separate dev ports. Use full host validation. The demo strips a trailing slash and misses abbreviated numeric IP addresses.
- **Pairing.** Treat the prototype as a state gallery. The simulated submit always refocuses the code field. Follow §5.5 for banner focus in F7, F13 and F15. A pause should leave the code field free of validation errors. Retain the revised F16 “Try opening Ptah again” wording. A timeout leaves token validity unknown. RT-04 returns only expired, revoked or invalid as 401 reasons.
- **Components and accessibility.** Earlier source checks confirmed the Advanced insertion point at lines 191–195, setting-row status slot at line 46, neutral badge tone and danger tokens. Preserve the DS-9 contrasting edge when shared button CSS resets the border on hover. Verify 360 px layout, 200% zoom, visible focus, dialog containment and theme contrast in Electron under R-P1-27.
- **Remote boundary.** Keep X1 static and exclude admin data from batched remote pushes. U5 stays desktop-only. U6–U10 remain outside P1. D8 permits prompts in a desktop-selected yolo session while R-P1-21 forbids remote selection.
- **Verification scope.** This review used source inspection and earlier contrast calculations. Rendered behavior, production CSP and runtime secret handling remain for the build batches. No builds or tests ran.
