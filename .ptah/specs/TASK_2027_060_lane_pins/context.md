# Lane Pins Ignored by ptah_agent_spawn

**Task ID**: TASK_2027_060_lane_pins
**Type**: BUGFIX
**Priority**: High
**Estimate**: M

## Evidence (2 Jan 2027)

1. **Front desk pin ignored**: Front desk spawned with explicit `cli: 'grok'` and `pinReason`, but host returned routingWarnings code `pin-not-user-named` and started Codex instead.

2. **At-limit lane selected despite being over capacity**: Pi P2 child pinned `'codex'` but router started Antigravity (which was AT_LIMIT). Should never choose over-capacity lanes.

## Expected Behavior

- Explicit pin with `pinReason` is honored (or refused with clear error)
- At-limit lanes are never chosen by router
- `pin-not-user-named` warning should be an error, not a silent fallback

## Related Work

- Branch: `fix/child-session-provider` (child session fixing related provider settings)
- See CLAUDE.md agent spawn authorization rules
- See ptah_agent_spawn tool documentation

## Acceptance Criteria

- [ ] Lane pin is honored when spawn has explicit pin + pinReason
- [ ] At-limit lanes are never selected by router
- [ ] Clear error message when pin cannot be honored (instead of silent fallback)
- [ ] Routing warnings become errors when pins are involved
- [ ] Tests cover pin enforcement and at-limit scenarios

## Next Steps

1. Investigate ptah_agent_spawn routing logic
2. Check at-limit capacity checking in router
3. Trace why pin-not-user-named warning didn't block the spawn
4. Fix routing logic to honor pins or refuse explicitly
5. Add tests for pin enforcement

