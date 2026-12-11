# Provider parity follow-up decisions

- Routing: BUGFIX, Partial. `ptah_route_decide` returned model confidence 0.8629 for type and 0.7917 for depth, overall 0.7917; no fallback. This was called after the first live probe, a workflow miss acknowledged to the user.
- Authored skills: keep the workspace skill-selection gate. Creation now reconciles and verifies that each detected Claude/Codex/Antigravity native copy is owned by the new source. A selected-out skill returns a projection failure with the retained source path.
- Grok connector: retain caller permissions and gateway routing. Same-build Codex reached `parity_echo`; Grok saw Ptah built-ins but not the connector. Grok's documented MCP catalog rejects a second `__` delimiter, which Ptah's gateway names contain. Tag Grok's Ptah URL and return a reversible Grok-safe alias; calls still route to the original gateway name.
- Grok guidance: include root and ancestor `AGENTS.md` files in the fresh lane's bounded first prompt. The generated-prompt guidance service does not supply this fixture's marker, and Grok did not load `AGENTS.md` natively.
- Picker: audit found that `autocomplete:commands` always returns Claude built-ins and `.claude` files. A provider-aware native catalog requires a separate host/renderer contract; no directory-only approximation was made.
- Live retest: the changed Electron build passed, but launching Ptah Dev in this environment failed because no X server or DISPLAY is available. The build and test fixture worktrees remain untouched.
