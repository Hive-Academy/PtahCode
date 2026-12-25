/**
 * Settings Components - Barrel Export
 *
 * The Advanced and Search & Voice tab children (system prompt, output style,
 * MCP port, VS Code LM, web search, voice and its panels) are deliberately NOT exported: they
 * load only inside the `@defer` blocks of `settings.component.html`, and a re-export here keeps
 * them in the eager bundle. Nothing outside this folder imports them.
 */

export { SettingsComponent } from './settings.component';
export { AgentOrchestrationConfigComponent } from './ptah-ai/agent-orchestration-config.component';
// Remote access (TASK_2026_2458 P1): the root store is an app-level message handler and the U5
// toast lives in the Electron shell, so both load eagerly. The settings section itself stays in
// the deferred Advanced tab.
export { RemoteAccessStore } from './advanced/remote-access/remote-access.store';
export { RemoteAccessToastComponent } from './advanced/remote-access/remote-access-toast.component';
