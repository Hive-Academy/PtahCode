# Lane Pins Ignored by ptah_agent_spawn

**Task ID**: TASK_2027_060_lane_pins
**Type**: BUGFIX
**Priority**: High
**Estimate**: M

## Evidence (2 Jan 2027)

1. **Front desk pin ignored**: Front desk spawned with explicit `cli: 'grok'` and `pinReason`, but host returned routingWarnings code `pin-not-user-named` and started Codex instead.

2. **Child cannot pin at all**: Pi P2 child spawned with `cli: 'codex'` + pinReason → returned `pin-not-user-named` warning and routed to Antigravity (which was AT_LIMIT, over capacity).

3. **At-limit lane selected**: Router chose Antigravity despite being at capacity. Should never select over-capacity lanes, especially for child sessions inheriting from parent context.

4. **Front desk Codex pin also ignored**: Front desk pinned `cli: 'codex'` with `pinReason`, but routed to Ollama "llama code" lane instead (another pin-not-user-named case).

## Expected Behavior

- Explicit pin with `pinReason` is honored (or refused with clear error)
- At-limit lanes are never chosen by router
- `pin-not-user-named` warning should be an error, not a silent fallback

## Related Work

- **TASK_2027_052_cb3e** – Child sessions use global provider settings (branch: `fix/child-session-provider`)
- Related issue: child sessions may inherit wrong routing context or provider defaults
- See CLAUDE.md agent spawn authorization rules
- See ptah_agent_spawn tool documentation

## Acceptance Criteria

- [ ] Front desk pin with `cli: 'grok'` is honored or refused with clear error
- [ ] Child session spawn with `cli: 'codex'` is honored or refused with clear error
- [ ] At-limit lanes are never selected by router (capacity checking)
- [ ] `pin-not-user-named` warning becomes error when pin is explicit
- [ ] Child inherits parent's verified lane choices or at worst gets capacity-available lanes
- [ ] Tests cover: pin enforcement, at-limit checking, child session routing, capacity verification

## Next Steps

1. Investigate ptah_agent_spawn routing logic
2. Check at-limit capacity checking in router
3. Trace why pin-not-user-named warning didn't block the spawn
4. Fix routing logic to honor pins or refuse explicitly
5. Add tests for pin enforcement

