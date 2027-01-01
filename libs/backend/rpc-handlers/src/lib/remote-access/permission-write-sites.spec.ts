import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ts from 'typescript';
import { FILE_BASED_SETTINGS_KEYS } from '@ptah-extension/platform-core';
import {
  PERMISSION_BEARING_METHODS,
  type PermissionBearingMethod,
} from './permission-evaluators';

const PERMISSION_STORED_KEYS = new Set([
  'autopilot.enabled',
  'autopilot.permissionLevel',
  'agentOrchestration.cliLaneDefaults',
  'agentOrchestration.codexSandboxMode',
  'agentOrchestration.codexAutoApprove',
  'mcp.externalCallerAccess',
]);

const PERMISSION_WRITER_HELPERS = {
  saveCliLaneDefaults:
    'handlers/agent-config/cli-lane-defaults-config.ts › saveCliLaneDefaults',
  setAgentCfg: 'handlers/agent-rpc.handlers.ts › AgentRpcHandlers.setAgentCfg',
};
type Helper = keyof typeof PERMISSION_WRITER_HELPERS;
type Review = { count: number } & (
  | { owner: PermissionBearingMethod }
  | { writerHelper: Helper }
  | { nonRpcCaller: string }
  | { reviewedSafe: string }
);
type Site = {
  key: string;
  location: string;
  declaration: string;
  evaluated?: Set<string>;
  calledByRpc: boolean;
  callee: string;
  receiver: string;
  input: string;
  rpc?: string;
  helper?: Helper;
  dynamic?: boolean;
};

const unconditional = new Set([
  'setPermission',
  'setPermissionLevel',
  'setSessionPermissionLevel',
  'applyExternalCallerAccess',
  'applyExplicitRestartLevel',
]);

function unwrap(node: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isSatisfiesExpression(node)
  )
    node = node.expression;
  return node;
}

function callee(call: ts.CallExpression): string | undefined {
  const expr = unwrap(call.expression);
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
  if (
    ts.isElementAccessExpression(expr) &&
    ts.isStringLiteralLike(expr.argumentExpression)
  )
    return expr.argumentExpression.text;
  return undefined;
}

// Resolve same-file constants lexically. A parameter or nonliteral binding
// shadows any outer literal, even when it occurs later in the block.
function initializerResolver(source: ts.SourceFile) {
  const scopes = new Map<ts.Node, Map<string, ts.Expression | undefined>>();
  function bind(scope: ts.Node, name: ts.BindingName, value?: ts.Expression) {
    if (!ts.isIdentifier(name)) {
      for (const element of name.elements)
        if (ts.isBindingElement(element)) bind(scope, element.name);
      return;
    }
    let bindings = scopes.get(scope);
    if (!bindings) {
      bindings = new Map();
      scopes.set(scope, bindings);
    }
    bindings.set(name.text, value);
  }
  function visit(node: ts.Node, scope: ts.Node) {
    if (
      ts.isBlock(node) ||
      ts.isFunctionLike(node) ||
      ts.isCatchClause(node) ||
      ts.isForOfStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isForStatement(node) ||
      ts.isCaseBlock(node) ||
      ts.isModuleBlock(node)
    )
      scope = node;
    if (ts.isVariableDeclaration(node)) {
      const value = node.initializer && unwrap(node.initializer);
      bind(
        scope,
        node.name,
        node.parent.flags & ts.NodeFlags.Const ? value : undefined,
      );
    } else if (ts.isParameter(node)) bind(scope, node.name);
    ts.forEachChild(node, (child) => visit(child, scope));
  }
  visit(source, source);
  return (arg?: ts.Expression): ts.Expression | undefined => {
    if (!arg) return undefined;
    const expr = unwrap(arg);
    if (ts.isIdentifier(expr)) {
      for (let n: ts.Node | undefined = expr.parent; n; n = n.parent) {
        const bindings = scopes.get(n);
        if (bindings?.has(expr.text)) return bindings.get(expr.text);
      }
    }
    return expr;
  };
}

function declarationName(node: ts.Node): string | undefined {
  if (ts.isConstructorDeclaration(node)) return 'constructor';
  if (
    ts.isClassLike(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isPropertyDeclaration(node) ||
    ts.isAccessor(node) ||
    ts.isFunctionDeclaration(node)
  )
    return node.name?.getText();
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    if (ts.isFunctionExpression(node) && node.name) return node.name.text;
    const parent = node.parent;
    if (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent))
      return parent.name.getText();
  }
  return undefined;
}

function collect(file: string, text: string): Site[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const resolve = initializerResolver(source);
  const literal = (arg?: ts.Expression) => {
    const expr = resolve(arg);
    return expr && ts.isStringLiteralLike(expr) ? expr.text : undefined;
  };
  const rpcCalls = new Set<string>();
  const forwarded: string[] = [];
  const sites: Site[] = [];
  // D32 receiver proofs depend on the binding as well as the call name.
  // Replacing a local or field Map with a settings object must invalidate them.
  function receiverProof(target: ts.Expression): string {
    const call = target.getText();
    if (!ts.isPropertyAccessExpression(target)) return call;
    const receiver = target.expression;
    let init: ts.Expression | undefined;
    if (ts.isIdentifier(receiver)) {
      init = resolve(receiver);
    } else if (
      ts.isPropertyAccessExpression(receiver) &&
      receiver.expression.kind === ts.SyntaxKind.ThisKeyword
    ) {
      const owner = ts.findAncestor(receiver, ts.isClassLike);
      const field = owner?.members.find(
        (member) => member.name?.getText() === receiver.name.text,
      );
      if (field && ts.isPropertyDeclaration(field)) init = field.initializer;
    }
    if (!init) return call;
    const value = ts.isNewExpression(init)
      ? 'new ' + init.expression.getText()
      : init.getText();
    return call + ' = ' + value;
  }
  function walk(
    node: ts.Node,
    path: string[],
    evaluated?: Set<string>,
    rpc?: string,
  ) {
    const name = declarationName(node);
    if (name) path = [...path, name];
    if (ts.isClassElement(node) && ts.isClassLike(node.parent))
      evaluated = new Set();
    if (ts.isCallExpression(node)) {
      const method = callee(node);
      const args = node.arguments;
      const target = unwrap(node.expression);
      if (rpc && method) {
        if (ts.isIdentifier(target)) rpcCalls.add(method);
        else if (
          ts.isPropertyAccessExpression(target) &&
          target.expression.kind === ts.SyntaxKind.ThisKeyword
        )
          rpcCalls.add(path[0] + '.' + method);
      }
      if (method === 'writeConfiguration') {
        forwarded.push(literal(args[0]) ?? args[0]?.getText() ?? '<missing>');
      }
      if (method === 'registerMethod') {
        const id = literal(args[0]) ?? '<dynamic RPC>';
        ts.forEachChild(node, (child) => {
          if (child === args[1]) walk(child, [...path, id], new Set(), id);
          else walk(child, path, evaluated, rpc);
        });
        return;
      }
      if (method === 'evaluate' && args[1] && ts.isStringLiteralLike(args[1]))
        evaluated?.add(args[1].text);
      const record = (sink: string, dynamic = false, helper?: Helper) => {
        const declaration = file + ' › ' + path.join('.');
        const line =
          source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        const argument = args[method === 'setConfiguration' ? 1 : 0];
        const input = (resolve(argument) ?? argument)?.getText() ?? '';
        sites.push({
          calledByRpc: false,
          callee: node.expression.getText(),
          receiver: receiverProof(target),
          input: node.expression.getText() + ' ' + input,
          key: declaration + ' › ' + sink,
          declaration,
          evaluated,
          rpc,
          helper,
          dynamic,
          location: file + ':' + line + ' ' + node.getText().split('\n')[0],
        });
      };
      if (
        method === 'set' ||
        method === 'update' ||
        method === 'setConfiguration' ||
        // S3: a persistence sink can also write through a resolver or a
        // settings-store port directly, bypassing configManager.set/update.
        method === 'write' ||
        method === 'writeGlobal'
      ) {
        for (const arg of args) {
          const value = literal(arg);
          if (value !== undefined && PERMISSION_STORED_KEYS.has(value))
            record(method + ':' + value);
        }
        const key = args[method === 'setConfiguration' ? 1 : 0];
        if (literal(key) === undefined) record(method + ':dynamic', true);
      } else if (method && unconditional.has(method)) {
        record(method);
      } else if (
        method &&
        Object.prototype.hasOwnProperty.call(PERMISSION_WRITER_HELPERS, method)
      ) {
        const helper = method as Helper;
        if (helper === 'setAgentCfg') {
          const field = literal(args[0]);
          const key = 'agentOrchestration.' + field;
          if (field === undefined)
            record('call:setAgentCfg:dynamic', true, helper);
          else if (PERMISSION_STORED_KEYS.has(key))
            record('call:setAgentCfg:' + key, false, helper);
        } else record('call:' + helper, false, helper);
      }
    }
    ts.forEachChild(node, (child) => walk(child, path, evaluated, rpc));
  }
  walk(source, []);
  for (const site of sites) {
    const path = site.declaration.slice(file.length + 3);
    site.calledByRpc = rpcCalls.has(path);
    if (path.endsWith('.writeConfiguration'))
      site.input += ' ' + forwarded.sort().join(' ');
  }
  return sites;
}

const root = join(__dirname, '..');
function* files(dir = ''): Generator<string> {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const path = dir + entry.name;
    if (entry.isDirectory()) yield* files(path + '/');
    else if (path.endsWith('.ts') && !path.endsWith('.spec.ts')) yield path;
  }
}

function read(file: string) {
  return readFileSync(join(root, file), 'utf8');
}

const tree = [...files()].flatMap((file) => collect(file, read(file)));

// D30-D32 proofs apply to these inputs only. Pin conditional branches and
// private forwarding calls as well, since the sink count alone cannot detect
// a caller replacing a fixed setting with a user-supplied key.
const safeInputs: Record<string, string[]> = {
  'handlers/llm-rpc-app.handlers.ts › LlmRpcHandlers.registerSetDefaultModel.llm:setDefaultModel':
    ['configManager.set `llm.${settingsKey}.model`'],
  'handlers/llm-rpc-app.handlers.ts › LlmRpcHandlers.registerSetProviderBaseUrl.llm:setProviderBaseUrl':
    ['configManager.set `provider.${params.provider}.baseUrl`'],
  'handlers/llm-rpc-app.handlers.ts › LlmRpcHandlers.registerClearProviderBaseUrl.llm:clearProviderBaseUrl':
    ['configManager.set `provider.${params.provider}.baseUrl`'],
  'handlers/provider-rpc.handlers.ts › ProviderRpcHandlers.clearCustomProviderOverride':
    ['this.configManager.set `provider.${id}.baseUrl`'],
  'handlers/provider-rpc.handlers.ts › ProviderRpcHandlers.registerUpdateCustomEntry.provider:updateCustomEntry':
    ['this.customProviders.update validated.id'],
  'handlers/review-rpc.handlers.ts › ReviewRpcHandlers.register.review:updateSettings':
    ['this.laneSettings.update lanes'],
  'handlers/agent-rpc.handlers.ts › AgentRpcHandlers.applySetClaudeBuiltin': [
    "this.setAgentCfg kind === 'tool' ? 'enabledClaudeBuiltinTools' : 'enabledClaudeBuiltinSkills'",
  ],
  'handlers/memory-rpc.handlers.ts › MemoryRpcHandlers.register.memory:setTriggers':
    [
      'this.workspaceProvider.setConfiguration flatKey',
      'this.workspaceProvider.setConfiguration MEMORY_TRIGGER_KEYS.enabled',
    ],
  'handlers/tasks-rpc.handlers.ts › TasksRpcHandlers.registerSaveViews.tasks:saveViews':
    [
      'this.tasksSettings.savedViews.set [...views]',
      "this.tasksSettings.activeViewId.set views.some((view) => view.id === requested) ? requested : ''",
    ],
  'handlers/voice-rpc.handlers.ts › VoiceRpcHandlers.writeConfiguration': [
    'provider.setConfiguration key VOICE_KOKORO_CUSTOM_MODEL_KEY VOICE_KOKORO_MODEL_SOURCE_KEY ' +
      'VOICE_TTS_VOICE_KEY VOICE_WHISPER_CUSTOM_MODEL_KEY VOICE_WHISPER_MODEL_KEY ' +
      'VOICE_WHISPER_MODEL_SOURCE_KEY voice.elevenlabs.outputFormat voice.elevenlabs.sttModelId ' +
      'voice.elevenlabs.ttsModelId voice.elevenlabs.voiceId',
  ],
  'handlers/web-search-rpc.handlers.ts › WebSearchRpcHandlers.writeConfiguration':
    [
      'provider.setConfiguration key webSearch.maxResults webSearch.provider webSearch.providers',
    ],
};

// For these calls the receiver alone determines which store can be written.
const safeReceivers: Record<string, string[]> = {
  'handlers/config-rpc.handlers.ts › ConfigRpcHandlers.registerModelSwitch.config:model-switch':
    ['this.modelSettings.selectedModel.set'],
  'handlers/config-rpc.handlers.ts › ConfigRpcHandlers.registerEffortSet.config:effort-set':
    ['this.reasoningSettings.effort.set'],
  'handlers/cron-rpc.handlers.ts › CronRpcHandlers.register.cron:update': [
    'this.jobs.update',
  ],
  'handlers/autocomplete-rpc.handlers.ts › AutocompleteRpcHandlers.listAntigravityCommands':
    ['templatesByFolded.set = new Map'],
  'handlers/enhanced-prompts-rpc.handlers.ts › EnhancedPromptsRpcHandlers.registerRegenerate.enhancedPrompts:regenerate':
    ['this.regenerationsInFlight.set = new Map'],
  'handlers/indexing-rpc.handlers.ts › IndexingRpcHandlers.register.indexing:start':
    ['this.forcedFollowUps.set = new Map'],
  'handlers/knowledge-rpc.handlers.ts › KnowledgeRpcHandlers.start': [
    'this.runs.set = new Map',
  ],
  'harness/ai/new-project-facts.service.ts › applyQuoteGuard': [
    'stated.set = new Map',
  ],
  'handlers/plugin-rpc.handlers.ts › PluginRpcHandlers.registerReplaceKeptItems.plugins:replace-kept-items':
    ['byFamily.set = new Map', 'offered.set = new Map'],
  'handlers/review-rpc.handlers.ts › ReviewRpcHandlers.register.review:refresh':
    ['this.refreshPolls.set = new Map'],
  'handlers/session-rpc.handlers.ts › SessionRpcHandlers.registerSessionList.session:list':
    ['this.pendingSessionList.set = new Map'],
  'handlers/session-rpc.handlers.ts › SessionRpcHandlers.registerSessionStatsBatch.session:stats-batch':
    ['fromLedger.set = new Map'],
  'handlers/setup-rpc.handlers.ts › SetupRpcHandlers.registerInstallSkillsWithConsent.wizard:install-skills-with-consent':
    ['this.skillInstallRuns.set = new Map'],
  'handlers/skills-synthesis-rpc.handlers.ts › SkillsSynthesisRpcHandlers.registerSetAgentModel.skillSynthesis:setAgentModel':
    ['settings.update = this.requireAgentModelSettings()'],
  'chat/session/chat-session.service.ts › ChatSessionService.startHandoffSession':
    ['this.pendingChildHandoffs.set = new Map'],
  'chat/session/chat-session.service.ts › ChatSessionService.applyExplicitRestartLevel':
    ['this.restartLevels.set'],
};

// These private members are called from RPC callbacks. Pin the unrelated
// operation as well as its caller so a settings write replacing it fails.
const nonSettingCalls: Record<string, string[]> = {
  'bots/drafts/bot-drafts-bots.adapter.ts › BotDraftsBotsAdapter.update': [
    'this.deps.application.update',
  ],
  'handlers/bots-rpc.handlers.ts › BotsRpcHandlers.call': ['app.update'],
  'handlers/capability-rpc.handlers.ts › CapabilityRpcHandlers.handleSetEnabled':
    ['this.resolver.set'],
  'handlers/file-view-rpc.handlers.ts › FileViewRpcHandlers.viewContent': [
    "createHash('sha256').update",
  ],
  'handlers/provider-account-rpc.handlers.ts › ProviderAccountRpcHandlers.startSignIn':
    ['this.operations.set'],
  'handlers/workspace-rpc.handlers.ts › WorkspaceRpcHandlers.deferSessionImport':
    ['this.lastImportCompletedAt.set', 'this.lastImportFailedAt.set'],
};

// Each row is fixed independently of the scan. Even unrelated Map.set and
// hash.update calls are counted by the name-based dynamic-key rule.
const reviewed: Record<string, Review> = {
  'handlers/config-rpc.handlers.ts › ConfigRpcHandlers.registerModelSwitch.config:model-switch › set:dynamic':
    {
      count: 1,
      reviewedSafe:
        'ModelSettings.selectedModel writes provider keys ending in .selectedModel (model-settings.ts:31-37). No permission key has this suffix.',
    },
  'handlers/config-rpc.handlers.ts › ConfigRpcHandlers.registerEffortSet.config:effort-set › set:dynamic':
    {
      count: 1,
      reviewedSafe:
        'ReasoningSettings.effort writes provider keys ending in .reasoningEffort (reasoning-settings.ts:31-37). No permission key has this suffix.',
    },
  'handlers/cron-rpc.handlers.ts › CronRpcHandlers.register.cron:update › update:dynamic':
    {
      count: 1,
      reviewedSafe:
        'CronJobService.update delegates to CronScheduler.update by job ID (cron-job.service.ts:492-552). It updates scheduled jobs only.',
    },
  'handlers/enhanced-prompts-rpc.handlers.ts › EnhancedPromptsRpcHandlers.registerRegenerate.enhancedPrompts:regenerate › set:dynamic':
    {
      count: 1,
      reviewedSafe:
        'regenerationsInFlight is a Map of workspace regeneration tokens and lock state (enhanced-prompts-rpc.handlers.ts:99-102).',
    },
  'handlers/indexing-rpc.handlers.ts › IndexingRpcHandlers.register.indexing:start › set:dynamic':
    {
      count: 1,
      reviewedSafe:
        'forcedFollowUps is a Map of pending indexing requests (indexing-rpc.handlers.ts:102).',
    },
  'handlers/knowledge-rpc.handlers.ts › KnowledgeRpcHandlers.start › set:dynamic':
    {
      count: 1,
      reviewedSafe:
        'runs is a Map of in-flight preparation runs keyed by knowledge_source.id, used to cancel one and to refuse a second run of the same source. It holds no permission key and is never read as one.',
    },
  'handlers/llm-rpc-app.handlers.ts › LlmRpcHandlers.registerSetDefaultModel.llm:setDefaultModel › set:dynamic':
    {
      count: 1,
      reviewedSafe:
        'D30/D32: llm.<id>.model always starts with llm. and ends with .model. No permission key has either boundary.',
    },
  'handlers/llm-rpc-app.handlers.ts › LlmRpcHandlers.registerSetProviderBaseUrl.llm:setProviderBaseUrl › set:dynamic':
    {
      count: 1,
      reviewedSafe:
        'D30: provider.<id>.baseUrl always starts with provider. and ends with .baseUrl. No permission key has either boundary.',
    },
  'handlers/llm-rpc-app.handlers.ts › LlmRpcHandlers.registerClearProviderBaseUrl.llm:clearProviderBaseUrl › set:dynamic':
    {
      count: 1,
      reviewedSafe:
        'D30: provider.<id>.baseUrl always starts with provider. and ends with .baseUrl. No permission key has either boundary.',
    },
  'handlers/plugin-rpc.handlers.ts › PluginRpcHandlers.registerReplaceKeptItems.plugins:replace-kept-items › set:dynamic':
    {
      count: 2,
      reviewedSafe:
        'byFamily and offered are local Maps of approval IDs and kept items (plugin-rpc.handlers.ts:1095-1096).',
    },
  'handlers/review-rpc.handlers.ts › ReviewRpcHandlers.register.review:refresh › set:dynamic':
    {
      count: 1,
      reviewedSafe:
        'refreshPolls is a Map of pending repository poll promises (review-rpc.handlers.ts:67).',
    },
  'handlers/session-rpc.handlers.ts › SessionRpcHandlers.registerSessionList.session:list › set:dynamic':
    {
      count: 1,
      reviewedSafe:
        'pendingSessionList is a Map of in-flight session list promises (session-rpc.handlers.ts:303).',
    },
  'handlers/session-rpc.handlers.ts › SessionRpcHandlers.registerSessionStatsBatch.session:stats-batch › set:dynamic':
    {
      count: 3,
      reviewedSafe:
        'All three writes target fromLedger, a local Map of session statistics for this request (session-rpc.handlers.ts:1776).',
    },
  'handlers/setup-rpc.handlers.ts › SetupRpcHandlers.registerInstallSkillsWithConsent.wizard:install-skills-with-consent › set:dynamic':
    {
      count: 1,
      reviewedSafe:
        'skillInstallRuns is a Map of AbortControllers for skill installation runs (setup-rpc.handlers.ts:335).',
    },
  'handlers/skills-synthesis-rpc.handlers.ts › SkillsSynthesisRpcHandlers.registerSetAgentModel.skillSynthesis:setAgentModel › update:dynamic':
    {
      count: 1,
      reviewedSafe:
        'AgentModelSettings.update writes only global or workspace-prefixed agentGeneration.models (agent-model-settings.ts:39,155-172). No permission key has this suffix.',
    },
  'bots/drafts/bot-drafts-bots.adapter.ts › BotDraftsBotsAdapter.update › update:dynamic':
    { count: 1, nonRpcCaller: 'BotDraftsBotsAdapter.update' },
  'handlers/bots-rpc.handlers.ts › BotsRpcHandlers.call › update:dynamic': {
    count: 1,
    nonRpcCaller: 'BotsRpcHandlers.call',
  },
  'handlers/capability-rpc.handlers.ts › CapabilityRpcHandlers.handleSetEnabled › set:dynamic':
    { count: 1, nonRpcCaller: 'CapabilityRpcHandlers.handleSetEnabled' },
  'handlers/file-view-rpc.handlers.ts › FileViewRpcHandlers.viewContent › update:dynamic':
    { count: 1, nonRpcCaller: 'FileViewRpcHandlers.viewContent' },
  'handlers/provider-account-rpc.handlers.ts › ProviderAccountRpcHandlers.startSignIn › set:dynamic':
    { count: 1, nonRpcCaller: 'ProviderAccountRpcHandlers.startSignIn' },
  'handlers/provider-rpc.handlers.ts › ProviderRpcHandlers.clearCustomProviderOverride › set:dynamic':
    {
      count: 1,
      reviewedSafe:
        'Writes only an empty provider.<id>.baseUrl. The caller holds the id of an entry that CustomProviderStore accepted or removed, so it has no dot and is never a permission key.',
    },
  'handlers/provider-rpc.handlers.ts › ProviderRpcHandlers.registerUpdateCustomEntry.provider:updateCustomEntry › update:dynamic':
    {
      count: 1,
      reviewedSafe:
        'CustomProviderStore.persist writes only provider.custom.entries (custom-provider-store.ts:52,247). The id selects a record within that setting, never a permission key.',
    },
  'handlers/review-rpc.handlers.ts › ReviewRpcHandlers.register.review:updateSettings › update:dynamic':
    {
      count: 1,
      reviewedSafe:
        'ReviewLaneSettingsStore.update writes only review.lanes.v1 (review-lane-settings.store.ts:28,70). The lanes object is the value, never a permission key.',
    },
  'handlers/workspace-activation.ts › BoundedActivationRecords.put › set:dynamic':
    { count: 1, nonRpcCaller: 'BoundedActivationRecords.put' },
  'handlers/workspace-rpc.handlers.ts › WorkspaceRpcHandlers.deferSessionImport › set:dynamic':
    { count: 2, nonRpcCaller: 'WorkspaceRpcHandlers.deferSessionImport' },
  'handlers/agent-config/cli-lane-defaults-config.ts › saveCliLaneDefaults › setConfiguration:dynamic':
    { count: 2, writerHelper: 'saveCliLaneDefaults' },
  'handlers/agent-rpc.handlers.ts › AgentRpcHandlers.applySetClaudeBuiltin › call:setAgentCfg:dynamic':
    {
      count: 1,
      reviewedSafe:
        'The kind conditional selects only agentOrchestration.enabledClaudeBuiltinTools or agentOrchestration.enabledClaudeBuiltinSkills. Neither is a permission key.',
    },
  'handlers/agent-rpc.handlers.ts › AgentRpcHandlers.applySetConfig › call:setAgentCfg:dynamic':
    { count: 1, owner: 'agent:setConfig' },
  'handlers/agent-rpc.handlers.ts › AgentRpcHandlers.applySetConfig › call:saveCliLaneDefaults':
    { count: 1, owner: 'agent:setConfig' },
  'handlers/agent-rpc.handlers.ts › AgentRpcHandlers.applySetConfig › setConfiguration:mcp.externalCallerAccess':
    { count: 1, owner: 'agent:setConfig' },
  'handlers/agent-rpc.handlers.ts › AgentRpcHandlers.applySetConfig › applyExternalCallerAccess':
    { count: 1, owner: 'agent:setConfig' },
  'handlers/agent-rpc.handlers.ts › AgentRpcHandlers.setAgentCfg › setConfiguration:dynamic':
    { count: 1, writerHelper: 'setAgentCfg' },
  'handlers/config-rpc.handlers.ts › ConfigRpcHandlers.registerModelSet.config:model-set.apply › set:dynamic':
    { count: 1, owner: 'config:model-set' },
  'handlers/config-rpc.handlers.ts › ConfigRpcHandlers.registerModelSet.config:model-set.apply › set:autopilot.enabled':
    { count: 1, owner: 'config:model-set' },
  'handlers/config-rpc.handlers.ts › ConfigRpcHandlers.applyAutopilotToggle › setPermission':
    { count: 3, owner: 'config:autopilot-toggle' },
  'handlers/config-rpc.handlers.ts › ConfigRpcHandlers.applyAutopilotToggle › set:autopilot.enabled':
    { count: 4, owner: 'config:autopilot-toggle' },
  'handlers/config-rpc.handlers.ts › ConfigRpcHandlers.applyAutopilotToggle › set:autopilot.permissionLevel':
    { count: 4, owner: 'config:autopilot-toggle' },
  'handlers/config-rpc.handlers.ts › ConfigRpcHandlers.applyAutopilotToggle › setSessionPermissionLevel':
    { count: 1, owner: 'config:autopilot-toggle' },
  'handlers/config-rpc.handlers.ts › ConfigRpcHandlers.applyAutopilotToggle › setPermissionLevel':
    { count: 1, owner: 'config:autopilot-toggle' },
  'handlers/config-rpc.handlers.ts › ConfigRpcHandlers.applyAutopilotToggle › applyExplicitRestartLevel':
    { count: 1, owner: 'config:autopilot-toggle' },
  'handlers/memory-rpc.handlers.ts › MemoryRpcHandlers.register.memory:setTriggers › setConfiguration:dynamic':
    {
      count: 2,
      reviewedSafe:
        'MemoryTriggersSchema and flattenMemoryTriggers allow only memory.triggers.{idleMs,turnThreshold,bootScan,userPromptSubmit.enabled,userPromptSubmit.cueList,userPromptSubmit.minPromptLength,postToolUse.enabled,turnComplete.enabled,episode.enabled,sessionEnd.enabled,maxCuratesPerHour}, memory.curatorProvider and memory.curatorModel. The separate switch is memory.enabled. None is a permission key.',
    },
  'handlers/settings-rpc.handlers.ts › SettingsRpcHandlers.registerSet.settings:set.apply › setConfiguration:dynamic':
    { count: 1, owner: 'settings:set' },
  'handlers/settings-rpc.handlers.ts › SettingsRpcHandlers.registerImport.settings:import › setConfiguration:dynamic':
    { count: 1, owner: 'settings:import' },
  'handlers/tasks-rpc.handlers.ts › TasksRpcHandlers.registerSaveViews.tasks:saveViews › set:dynamic':
    {
      count: 2,
      reviewedSafe:
        'TasksSettings binds the two handles only to tasks.savedViews and tasks.activeViewId (tasks-schema.ts). Neither is a permission key.',
    },
  'handlers/voice-rpc.handlers.ts › VoiceRpcHandlers.writeConfiguration › setConfiguration:dynamic':
    {
      count: 1,
      reviewedSafe:
        'setConfig, setTtsConfig and setProviderConfig pass only voice.{whisperModel,whisperModelSource,whisperCustomModel,ttsVoice,kokoroModelSource,kokoroCustomModel,elevenlabs.voiceId,elevenlabs.ttsModelId,elevenlabs.outputFormat,elevenlabs.sttModelId}. None is a permission key.',
    },
  'handlers/web-search-rpc.handlers.ts › WebSearchRpcHandlers.writeConfiguration › setConfiguration:dynamic':
    {
      count: 1,
      reviewedSafe:
        'registerSetConfig passes only webSearch.providers, webSearch.provider and webSearch.maxResults. None is a permission key.',
    },
  'bots/bot-catalog-adapter.ts › BotCatalogAdapter.read.providersTask.worker › set:dynamic':
    { count: 2, nonRpcCaller: 'BotCatalogAdapter.read.providersTask.worker' },
  'bots/bot-source-reader.ts › BotSourceReader.hash › update:dynamic': {
    count: 1,
    nonRpcCaller: 'BotSourceReader.hash',
  },
  'chat/change-set/turn-change-set-recorder.service.ts › TurnChangeSetRecorder.handlePromptSubmit › set:dynamic':
    { count: 1, nonRpcCaller: 'TurnChangeSetRecorder.handlePromptSubmit' },
  'chat/change-set/turn-change-set-recorder.service.ts › TurnChangeSetRecorder.takeSnapshot › set:dynamic':
    { count: 1, nonRpcCaller: 'TurnChangeSetRecorder.takeSnapshot' },
  'chat/change-set/turn-change-set-recorder.service.ts › groupRows › set:dynamic':
    { count: 1, nonRpcCaller: 'groupRows' },
  'chat/change-set/turn-change-set.store.ts › TurnChangeSetStore.remove › update:dynamic':
    { count: 1, nonRpcCaller: 'TurnChangeSetStore.remove' },
  'chat/change-set/turn-change-set.store.ts › TurnChangeSetStore.enqueue › set:dynamic':
    { count: 1, nonRpcCaller: 'TurnChangeSetStore.enqueue' },
  'chat/change-set/turn-change-set.store.ts › TurnChangeSetStore.write › update:dynamic':
    { count: 1, nonRpcCaller: 'TurnChangeSetStore.write' },
  'chat/codex-host/codex-chat-approval-presentation.ts › createCodexChatApprovalPresentation.gatewayPrompt › set:dynamic':
    {
      count: 1,
      nonRpcCaller: 'createCodexChatApprovalPresentation.gatewayPrompt',
    },
  'chat/codex-host/codex-chat-approval-presentation.ts › createCodexChatApprovalPresentation.present › set:dynamic':
    { count: 2, nonRpcCaller: 'createCodexChatApprovalPresentation.present' },
  'chat/codex-host/codex-chat-host-ports.ts › userMcpServers › set:dynamic': {
    count: 3,
    nonRpcCaller: 'userMcpServers',
  },
  'chat/codex-host/codex-chat-host-ports.ts › createCodexChatHostPorts.profile › set:dynamic':
    { count: 1, nonRpcCaller: 'createCodexChatHostPorts.profile' },
  'chat/codex-host/codex-session-settings-record.ts › createCodexSessionSettingsRecord.record › set:dynamic':
    { count: 1, nonRpcCaller: 'createCodexSessionSettingsRecord.record' },
  'chat/codex-host/native-session-controls.ts › persistence › set:dynamic': {
    count: 1,
    nonRpcCaller: 'persistence',
  },
  'chat/codex-host/native-session-controls.ts › persistence.save › set:dynamic':
    { count: 1, nonRpcCaller: 'persistence.save' },
  'chat/codex-host/native-session-controls.ts › createNativeSessionControls.change › set:dynamic':
    { count: 1, nonRpcCaller: 'createNativeSessionControls.change' },
  'chat/codex-host/native-session-controls.ts › createNativeSessionControls.change › update:dynamic':
    { count: 1, nonRpcCaller: 'createNativeSessionControls.change' },
  'chat/codex-host/native-session-controls.ts › createNativeSessionControls.setPermission.apply › setSessionPermissionLevel':
    {
      count: 1,
      nonRpcCaller: 'createNativeSessionControls.setPermission.apply',
    },
  'chat/follow-up/chat-follow-up-queue.service.ts › ChatFollowUpQueueService.beginProviderReplay › set:dynamic':
    {
      count: 1,
      nonRpcCaller: 'ChatFollowUpQueueService.beginProviderReplay',
    },
  'chat/follow-up/chat-follow-up-queue.service.ts › ChatFollowUpQueueService.trackSubmission › set:dynamic':
    { count: 1, nonRpcCaller: 'ChatFollowUpQueueService.trackSubmission' },
  'chat/follow-up/chat-follow-up-queue.service.ts › ChatFollowUpQueueService.advanceStopGeneration › set:dynamic':
    {
      count: 2,
      nonRpcCaller: 'ChatFollowUpQueueService.advanceStopGeneration',
    },
  'chat/follow-up/chat-follow-up-queue.service.ts › ChatFollowUpQueueService.markTerminal › set:dynamic':
    { count: 2, nonRpcCaller: 'ChatFollowUpQueueService.markTerminal' },
  'chat/follow-up/chat-follow-up-queue.service.ts › ChatFollowUpQueueService.abandonPending › set:dynamic':
    { count: 1, nonRpcCaller: 'ChatFollowUpQueueService.abandonPending' },
  'chat/follow-up/chat-follow-up-queue.service.ts › ChatFollowUpQueueService.commitAdmission › set:dynamic':
    { count: 1, nonRpcCaller: 'ChatFollowUpQueueService.commitAdmission' },
  'chat/follow-up/chat-follow-up-queue.service.ts › ChatFollowUpQueueService.noteTabSession › set:dynamic':
    { count: 1, nonRpcCaller: 'ChatFollowUpQueueService.noteTabSession' },
  'chat/follow-up/chat-follow-up-queue.service.ts › ChatFollowUpQueueService.beginAdmission › set:dynamic':
    { count: 4, nonRpcCaller: 'ChatFollowUpQueueService.beginAdmission' },
  'chat/follow-up/chat-follow-up-queue.service.ts › ChatFollowUpQueueService.endAdmission › set:dynamic':
    { count: 1, nonRpcCaller: 'ChatFollowUpQueueService.endAdmission' },
  'chat/follow-up/chat-follow-up-queue.service.ts › ChatFollowUpQueueService.acceptResumed › set:dynamic':
    { count: 2, nonRpcCaller: 'ChatFollowUpQueueService.acceptResumed' },
  'chat/follow-up/chat-follow-up-queue.service.ts › ChatFollowUpQueueService.rejectAdmission › set:dynamic':
    { count: 4, nonRpcCaller: 'ChatFollowUpQueueService.rejectAdmission' },
  'chat/follow-up/chat-follow-up-queue.service.ts › ChatFollowUpQueueService.bind › set:dynamic':
    { count: 4, nonRpcCaller: 'ChatFollowUpQueueService.bind' },
  'chat/follow-up/chat-follow-up-queue.service.ts › ChatFollowUpQueueService.runWhenClaimed › set:dynamic':
    { count: 2, nonRpcCaller: 'ChatFollowUpQueueService.runWhenClaimed' },
  'chat/follow-up/chat-follow-up-queue.service.ts › ChatFollowUpQueueService.onStateChange › set:dynamic':
    { count: 4, nonRpcCaller: 'ChatFollowUpQueueService.onStateChange' },
  'chat/follow-up/chat-follow-up-queue.service.ts › ChatFollowUpQueueService.adoptTab › set:dynamic':
    { count: 2, nonRpcCaller: 'ChatFollowUpQueueService.adoptTab' },
  'chat/host-routing/gate01-plan.ts › extractPhases › set:dynamic': {
    count: 1,
    nonRpcCaller: 'extractPhases',
  },
  'chat/host-routing/gate01-plan.ts › planHash › update:dynamic': {
    count: 1,
    nonRpcCaller: 'planHash',
  },
  'chat/host-routing/host-routing.coordinator.ts › HostRoutingCoordinator.startPreflight › set:dynamic':
    { count: 1, nonRpcCaller: 'HostRoutingCoordinator.startPreflight' },
  'chat/host-routing/host-routing.coordinator.ts › touch › set:dynamic': {
    count: 1,
    nonRpcCaller: 'touch',
  },
  'chat/provider-session-host/provider-session-approval-presentation.ts › createProviderSessionApprovalPresentation.present › set:dynamic':
    {
      count: 2,
      nonRpcCaller: 'createProviderSessionApprovalPresentation.present',
    },
  'chat/provider-session-host/provider-session-auth-status.ts › createProviderSessionAuthStatusProbe.probeOne › set:dynamic':
    { count: 2, nonRpcCaller: 'createProviderSessionAuthStatusProbe.probeOne' },
  'chat/provider-session-host/provider-session-chat-host-ports.ts › createProviderSessionChatHostPorts.acquire › set:dynamic':
    { count: 2, nonRpcCaller: 'createProviderSessionChatHostPorts.acquire' },
  // The tab map of a provider-session stream, not a setting.
  'chat/provider-session-host/provider-session-chat-host-ports.ts › createProviderSessionChatHostPorts.setTabId › set:dynamic':
    { count: 1, nonRpcCaller: 'createProviderSessionChatHostPorts.setTabId' },
  // A hash of the Pi open options, not a setting.
  'chat/provider-session-host/provider-session-open-request.ts › piPoolRequest › update:dynamic':
    { count: 1, nonRpcCaller: 'piPoolRequest' },
  'chat/provider-session-host/provider-session-open-request.ts › createProviderSessionOpenRequests.openOptionsKey › update:dynamic':
    {
      count: 1,
      nonRpcCaller: 'createProviderSessionOpenRequests.openOptionsKey',
    },
  'chat/provider-session-host/provider-session-open-request.ts › createProviderSessionOpenRequests.withChatOpen › set:dynamic':
    {
      count: 1,
      nonRpcCaller: 'createProviderSessionOpenRequests.withChatOpen',
    },
  'chat/provider-session-host/provider-session-open-request.ts › createProviderSessionOpenRequests.attachApprovals › set:dynamic':
    {
      count: 1,
      nonRpcCaller: 'createProviderSessionOpenRequests.attachApprovals',
    },
  'chat/provider-session-host/provider-session-pool.ts › ProviderSessionPool.openTracked › set:dynamic':
    { count: 1, nonRpcCaller: 'ProviderSessionPool.openTracked' },
  'chat/provider-session-host/provider-session-pool.ts › ProviderSessionPool.ledger › update:dynamic':
    { count: 1, nonRpcCaller: 'ProviderSessionPool.ledger' },
  'chat/provider-session-host/provider-session-pool.ts › ProviderSessionPool.touch › set:dynamic':
    { count: 1, nonRpcCaller: 'ProviderSessionPool.touch' },
  'chat/provider-session-host/provider-session-pool.ts › ProviderSessionPool.withLock › set:dynamic':
    { count: 1, nonRpcCaller: 'ProviderSessionPool.withLock' },
  'chat/ptah-cli/chat-ptah-cli.service.ts › ChatPtahCliService.handleStart › set:dynamic':
    { count: 1, nonRpcCaller: 'ChatPtahCliService.handleStart' },
  'chat/ptah-cli/chat-ptah-cli.service.ts › ChatPtahCliService.trackSession › set:dynamic':
    { count: 1, nonRpcCaller: 'ChatPtahCliService.trackSession' },
  'chat/ptah-cli/chat-ptah-cli.service.ts › ChatPtahCliService.setSdkSessionId › set:dynamic':
    { count: 1, nonRpcCaller: 'ChatPtahCliService.setSdkSessionId' },
  'chat/ptah-cli/chat-ptah-cli.service.ts › ChatPtahCliService.registerResumedSession › set:dynamic':
    { count: 2, nonRpcCaller: 'ChatPtahCliService.registerResumedSession' },
  'chat/session/chat-carry-over-visible-turns.ts › alignTurns › set:dynamic': {
    count: 1,
    nonRpcCaller: 'alignTurns',
  },
  'chat/session/chat-carry-over-visible-turns.ts › mergeVisibleTurns › set:dynamic':
    { count: 2, nonRpcCaller: 'mergeVisibleTurns' },
  'chat/session/chat-carry-over.service.ts › ChatCarryOverService.issueTicket › set:dynamic':
    { count: 1, nonRpcCaller: 'ChatCarryOverService.issueTicket' },
  'chat/session/chat-session.service.ts › ChatSessionService.recordQueryRole › set:dynamic':
    { count: 1, nonRpcCaller: 'ChatSessionService.recordQueryRole' },
  'chat/session/chat-session.service.ts › ChatSessionService.recordRecoveryRole › set:dynamic':
    { count: 1, nonRpcCaller: 'ChatSessionService.recordRecoveryRole' },
  'chat/session/chat-session.service.ts › ChatSessionService.launchSdkSession › set:dynamic':
    { count: 2, nonRpcCaller: 'ChatSessionService.launchSdkSession' },
  'chat/session/chat-session.service.ts › ChatSessionService.recoverCancelledContinuation › set:dynamic':
    {
      count: 1,
      nonRpcCaller: 'ChatSessionService.recoverCancelledContinuation',
    },
  'chat/session/chat-session.service.ts › ChatSessionService.recoverCancelledContinuationRun › set:dynamic':
    {
      count: 1,
      nonRpcCaller: 'ChatSessionService.recoverCancelledContinuationRun',
    },
  'chat/session/chat-session.service.ts › ChatSessionService.withRecoveryWatch › set:dynamic':
    { count: 1, nonRpcCaller: 'ChatSessionService.withRecoveryWatch' },
  'chat/session/chat-session.service.ts › ChatSessionService.beginUserIntent › set:dynamic':
    { count: 1, nonRpcCaller: 'ChatSessionService.beginUserIntent' },
  'chat/session/chat-session.service.ts › ChatSessionService.startHandoffSession › set:dynamic':
    {
      count: 1,
      reviewedSafe:
        'pendingChildHandoffs is a Map of pending child-handoff markers keyed by tabId; it records no permission or level.',
    },
  'chat/session/chat-session.service.ts › ChatSessionService.withActivationGate › set:dynamic':
    { count: 1, nonRpcCaller: 'ChatSessionService.withActivationGate' },
  'chat/session/chat-session.service.ts › ChatSessionService.autoResumeIfInactive › update:dynamic':
    { count: 1, nonRpcCaller: 'ChatSessionService.autoResumeIfInactive' },
  // Marks a child session that continues on another provider.
  'chat/session/chat-session.service.ts › ChatSessionService.startSession.beforeDispatch › set:dynamic':
    {
      count: 1,
      nonRpcCaller: 'ChatSessionService.startSession.beforeDispatch',
    },
  // Keeps the level of a chat whose slash relaunch failed until its next start.
  'chat/session/chat-session.service.ts › ChatSessionService.slashStartLevel.settle › set:dynamic':
    { count: 1, nonRpcCaller: 'ChatSessionService.slashStartLevel.settle' },
  // Keeps the level of a restarted query until its resume succeeds.
  'chat/session/chat-session.service.ts › ChatSessionService.autoResumeIfInactive › set:dynamic':
    { count: 1, nonRpcCaller: 'ChatSessionService.autoResumeIfInactive' },
  // Keeps the level of an ended query, a floor for its automatic resume.
  'chat/session/chat-session.service.ts › ChatSessionService.subscribeToSessionEnd › set:dynamic':
    { count: 1, nonRpcCaller: 'ChatSessionService.subscribeToSessionEnd' },
  // Stores the user's explicit level for a pending restart; guarded at config:autopilot-toggle.
  'chat/session/chat-session.service.ts › ChatSessionService.applyExplicitRestartLevel › set:dynamic':
    {
      count: 1,
      reviewedSafe:
        "restartLevels is an in-memory Map storing the user's explicit level for a pending restart and is guarded at the config:autopilot-toggle RPC caller.",
    },
  'chat/session/history-block-owners.ts › selectDeliveredBlockOwners › set:dynamic':
    { count: 2, nonRpcCaller: 'selectDeliveredBlockOwners' },
  'chat/session/session-driver-lock-coordinator.ts › SessionDriverLockCoordinator.constructor › set:dynamic':
    { count: 1, nonRpcCaller: 'SessionDriverLockCoordinator.constructor' },
  'chat/session/session-driver-lock-coordinator.ts › SessionDriverLockCoordinator.serial › set:dynamic':
    { count: 1, nonRpcCaller: 'SessionDriverLockCoordinator.serial' },
  'chat/session/session-driver-lock-coordinator.ts › SessionDriverLockCoordinator.ensure › set:dynamic':
    { count: 1, nonRpcCaller: 'SessionDriverLockCoordinator.ensure' },
  'chat/session/session-driver-lock-coordinator.ts › SessionDriverLockCoordinator.beginDrive › set:dynamic':
    { count: 1, nonRpcCaller: 'SessionDriverLockCoordinator.beginDrive' },
  'chat/session/session-driver-lock-coordinator.ts › SessionDriverLockCoordinator.bound › set:dynamic':
    { count: 1, nonRpcCaller: 'SessionDriverLockCoordinator.bound' },
  'chat/session/session-driver-lock-coordinator.ts › SessionDriverLockCoordinator.failRecord › set:dynamic':
    { count: 2, nonRpcCaller: 'SessionDriverLockCoordinator.failRecord' },
  'chat/session/session-mcp-status.registry.ts › mergeNotices › set:dynamic': {
    count: 2,
    nonRpcCaller: 'mergeNotices',
  },
  'chat/session/session-mcp-status.registry.ts › SessionMcpStatusRegistry.write › set:dynamic':
    { count: 1, nonRpcCaller: 'SessionMcpStatusRegistry.write' },
  'chat/session/surface-submit-turn.service.ts › SurfaceSubmitTurnService.dispatch › set:dynamic':
    { count: 1, nonRpcCaller: 'SurfaceSubmitTurnService.dispatch' },
  'chat/session/user-lane-submission-recorder.ts › UserLaneSubmissionRecorder.note › set:dynamic':
    { count: 2, nonRpcCaller: 'UserLaneSubmissionRecorder.note' },
  'chat/session/user-lane-submission-recorder.ts › UserLaneSubmissionRecorder.bind › set:dynamic':
    { count: 1, nonRpcCaller: 'UserLaneSubmissionRecorder.bind' },
  'chat/streaming/chat-stream-broadcaster.service.ts › ChatStreamBroadcaster.streamEventsToWebview › set:dynamic':
    { count: 5, nonRpcCaller: 'ChatStreamBroadcaster.streamEventsToWebview' },
  'chat/streaming/chat-stream-broadcaster.service.ts › ChatStreamBroadcaster.streamEventsToWebview › update:dynamic':
    { count: 1, nonRpcCaller: 'ChatStreamBroadcaster.streamEventsToWebview' },
  'chat/streaming/chat-stream-delivery-coordinator.service.ts › ChatStreamDeliveryCoordinator.getState › set:dynamic':
    { count: 1, nonRpcCaller: 'ChatStreamDeliveryCoordinator.getState' },
  'chat/streaming/chat-stream-delivery-coordinator.service.ts › ChatStreamDeliveryCoordinator.reveal › set:dynamic':
    { count: 1, nonRpcCaller: 'ChatStreamDeliveryCoordinator.reveal' },
  'chat/streaming/live-message-projection.ts › LiveMessageProjection.observe › set:dynamic':
    { count: 1, nonRpcCaller: 'LiveMessageProjection.observe' },
  'chat/streaming/stream-delta-coalescer.ts › StreamDeltaCoalescer.append › set:dynamic':
    { count: 1, nonRpcCaller: 'StreamDeltaCoalescer.append' },
  'handlers/agent-rpc.handlers.ts › AgentRpcHandlers.migrateAgentOrchestrationSettings › setConfiguration:dynamic':
    { count: 1, nonRpcCaller: 'AgentRpcHandlers.register startup migration' },
  'handlers/autocomplete-rpc.handlers.ts › AutocompleteRpcHandlers.listAntigravityCommands › set:dynamic':
    {
      count: 1,
      reviewedSafe:
        'templatesByFolded is a local Map of command templates keyed by folded name. It builds one menu answer and holds no permission key.',
    },
  'handlers/auth/auth-status-cache.ts › AuthStatusCache.compute › set:dynamic':
    { count: 2, nonRpcCaller: 'AuthStatusCache.compute' },
  'handlers/child-tab-close-coordinator.ts › ChildTabCloseCoordinator.closeBatch › set:dynamic':
    { count: 3, nonRpcCaller: 'ChildTabCloseCoordinator.closeBatch' },
  'handlers/child-tab-close-coordinator.ts › ChildTabCloseCoordinator.closeBatch.finish › set:dynamic':
    { count: 1, nonRpcCaller: 'ChildTabCloseCoordinator.closeBatch' },
  'handlers/config-rpc.handlers.ts › ConfigRpcHandlers.register › setPermissionLevel':
    {
      count: 1,
      nonRpcCaller: 'ConfigRpcHandlers.register startup initialization',
    },
  'handlers/config-runtime-controls.ts › configRuntimeControls.setPermission › setSessionPermissionLevel':
    { count: 1, nonRpcCaller: 'configRuntimeControls.setPermission' },
  'handlers/connection-check.ts › ConnectionChecker.check › set:dynamic': {
    count: 1,
    nonRpcCaller: 'ConnectionChecker.check',
  },
  'handlers/decision-model-writer.ts › DecisionModelWriter.writeKey › set:dynamic':
    { count: 1, nonRpcCaller: 'DecisionModelWriter.writeKey' },
  'handlers/diagnostics-consent-rpc.handlers.ts › workspaceHash › update:dynamic':
    { count: 1, nonRpcCaller: 'workspaceHash' },
  'handlers/external-plugin-mcp.service.ts › ExternalPluginMcpService.uninstall › set:dynamic':
    { count: 1, nonRpcCaller: 'ExternalPluginMcpService.uninstall' },
  'handlers/external-plugin-mcp.service.ts › ExternalPluginMcpService.findOccupiedKeys › set:dynamic':
    { count: 1, nonRpcCaller: 'ExternalPluginMcpService.findOccupiedKeys' },
  'handlers/file-edit-rpc.handlers.ts › sha256Hex › update:dynamic': {
    count: 1,
    nonRpcCaller: 'sha256Hex',
  },
  'handlers/git-root-resolver.ts › GitRootResolver.resolve › set:dynamic': {
    count: 1,
    nonRpcCaller: 'GitRootResolver.resolve',
  },
  'handlers/git-root-resolver.ts › GitRootResolver.mayRetry › set:dynamic': {
    count: 1,
    nonRpcCaller: 'GitRootResolver.mayRetry',
  },
  'handlers/git-root-resolver.ts › GitRootResolver.probeForRead › set:dynamic':
    { count: 1, nonRpcCaller: 'GitRootResolver.probeForRead' },
  'handlers/git-watch-rpc.handlers.ts › GitWatchRpcHandlers.start › set:dynamic':
    { count: 1, nonRpcCaller: 'GitWatchRpcHandlers.start' },
  'handlers/git-watch-rpc.handlers.ts › GitWatchRpcHandlers.commitLease › set:dynamic':
    { count: 1, nonRpcCaller: 'GitWatchRpcHandlers.commitLease' },
  'handlers/in-flight-coalescer.ts › InFlightCoalescer.run › set:dynamic': {
    count: 1,
    nonRpcCaller: 'InFlightCoalescer.run',
  },
  'handlers/marketplace/local-item-approvals.ts › LocalItemApprovals.register › set:dynamic':
    { count: 1, nonRpcCaller: 'LocalItemApprovals.register' },
  'handlers/persistence-rpc.handlers.ts › mintResetChallengeToken › set:dynamic':
    { count: 1, nonRpcCaller: 'mintResetChallengeToken' },
  'handlers/plugin-rpc.handlers.ts › PluginRpcHandlers.activeSkillOwners › set:dynamic':
    { count: 1, nonRpcCaller: 'PluginRpcHandlers.activeSkillOwners' },
  'handlers/provider-account-rpc.handlers.ts › ProviderAccountRpcHandlers.remember › set:dynamic':
    { count: 1, nonRpcCaller: 'ProviderAccountRpcHandlers.remember' },
  'handlers/review-finding-response.ts › ReviewFindingResponder.respond › set:dynamic':
    { count: 1, nonRpcCaller: 'ReviewFindingResponder.respond' },
  'handlers/routing-evidence-rpc.handlers.ts › RoutingEvidenceRpcHandlers.readPools › set:dynamic':
    { count: 1, nonRpcCaller: 'RoutingEvidenceRpcHandlers.readPools' },
  'handlers/session-handoff-closer.ts › SessionHandoffCloser.close › set:dynamic':
    { count: 1, nonRpcCaller: 'SessionHandoffCloser.close' },
  'handlers/session-message-count.ts › SessionMessageCounter.peekAndWarm › set:dynamic':
    { count: 1, nonRpcCaller: 'SessionMessageCounter.peekAndWarm' },
  'handlers/session-message-count.ts › SessionMessageCounter.remember › set:dynamic':
    { count: 1, nonRpcCaller: 'SessionMessageCounter.remember' },
  'handlers/session-rpc.handlers.ts › SessionRpcHandlers.resolveTranscriptDirectories › set:dynamic':
    {
      count: 1,
      nonRpcCaller: 'SessionRpcHandlers.resolveTranscriptDirectories',
    },
  'handlers/session-transcript-staging.ts › SessionFileLock.run › set:dynamic':
    { count: 1, nonRpcCaller: 'SessionFileLock.run' },
  'handlers/skill-synthesis/clone-provenance.resolver.ts › CloneProvenanceResolver.loadContext › set:dynamic':
    { count: 1, nonRpcCaller: 'CloneProvenanceResolver.loadContext' },
  'handlers/skill-synthesis/clone-provenance.resolver.ts › CloneProvenanceResolver.skillsShSource › set:dynamic':
    { count: 1, nonRpcCaller: 'CloneProvenanceResolver.skillsShSource' },
  'handlers/subagent-rpc.handlers.ts › SubagentRpcHandlers.nativeEvents › set:dynamic':
    { count: 3, nonRpcCaller: 'SubagentRpcHandlers.nativeEvents' },
  'handlers/wizard-generation/generation-preview.service.ts › GenerationPreviewService.store › set:dynamic':
    { count: 1, nonRpcCaller: 'GenerationPreviewService.store' },
  'handlers/wizard-generation/generation-preview.service.ts › GenerationPreviewService.revisionOf › update:dynamic':
    { count: 1, nonRpcCaller: 'GenerationPreviewService.revisionOf' },
  'harness/config/harness-proposal-store.service.ts › HarnessProposalStore.file › update:dynamic':
    { count: 1, nonRpcCaller: 'HarnessProposalStore.file' },
  'harness/config/harness-proposal-turn-attribution.service.ts › HarnessProposalTurnAttributionService.onPromptSubmit › set:dynamic':
    {
      count: 1,
      nonRpcCaller: 'HarnessProposalTurnAttributionService.onPromptSubmit',
    },
  'harness/ai/new-project-facts.service.ts › applyQuoteGuard › set:dynamic': {
    count: 1,
    reviewedSafe:
      'stated is a local Map of the facts that applyQuoteGuard extracts from one text (new-project-facts.service.ts). It has no settings, file or permission access, and no permission or approval key is a FactId.',
  },
  'harness/selection/skill-catalog.ts › claim › set:dynamic': {
    count: 1,
    nonRpcCaller: 'claim',
  },
  'host-profile/manifest.ts › assertManifestInvariants › set:dynamic': {
    count: 1,
    nonRpcCaller: 'assertManifestInvariants',
  },
  'host-profile/manifest.ts › assertHandlersNotSharedAcrossCapabilities › set:dynamic':
    { count: 1, nonRpcCaller: 'assertHandlersNotSharedAcrossCapabilities' },
  'install-scope/install-scope-migration.service.ts › InstallScopeMigrationService.reconcileWorkspaces › set:dynamic':
    {
      count: 1,
      nonRpcCaller: 'InstallScopeMigrationService.reconcileWorkspaces',
    },
  'install-scope/install-scope-migration.service.ts › InstallScopeMigrationService.knownWorkspaceRoots › set:dynamic':
    {
      count: 1,
      nonRpcCaller: 'InstallScopeMigrationService.knownWorkspaceRoots',
    },
  'install-scope/install-scope-migration.service.ts › keptPathRows › set:dynamic':
    { count: 1, nonRpcCaller: 'keptPathRows' },
  'remote-access/permission-fields.ts › toggleTransition › set:dynamic': {
    count: 2,
    nonRpcCaller: 'toggleTransition',
  },
  'remote-access/permission-fields.ts › laneFields › set:dynamic': {
    count: 1,
    nonRpcCaller: 'laneFields',
  },
  'remote-access/permission-fields.ts › laneTransition › set:dynamic': {
    count: 1,
    nonRpcCaller: 'laneTransition',
  },
  'remote-access/rpc-caller-context.ts › clientIdReference › update:dynamic': {
    count: 2,
    nonRpcCaller: 'clientIdReference',
  },
  'services/lane-model-listing.adapter.ts › LaneModelListingAdapter.sharedDiscovery › update:dynamic':
    { count: 1, nonRpcCaller: 'LaneModelListingAdapter.sharedDiscovery' },
  'services/lane-model-listing.adapter.ts › LaneModelListingAdapter.sharedDiscovery › set:dynamic':
    { count: 1, nonRpcCaller: 'LaneModelListingAdapter.sharedDiscovery' },
  'services/plan-limits-snapshot.service.ts › PlanLimitsSnapshotService.snapshot › set:dynamic':
    { count: 4, nonRpcCaller: 'PlanLimitsSnapshotService.snapshot' },
  'services/plan-limits-snapshot.service.ts › PlanLimitsSnapshotService.logSnapshot › update:dynamic':
    { count: 1, nonRpcCaller: 'PlanLimitsSnapshotService.logSnapshot' },
  'services/recent-workspaces.service.ts › RecentWorkspacesService.recordNow › update:dynamic':
    { count: 1, nonRpcCaller: 'RecentWorkspacesService.recordNow' },
  'skills-sh/services/skill-consent.service.ts › SkillConsentService.computeContentHash › update:dynamic':
    { count: 2, nonRpcCaller: 'SkillConsentService.computeContentHash' },
  'skills-sh/services/skill-judge.service.ts › prepareItems › set:dynamic': {
    count: 1,
    nonRpcCaller: 'prepareItems',
  },
  'skills-sh/services/skill-judge.service.ts › recordRejections › set:dynamic':
    { count: 1, nonRpcCaller: 'recordRejections' },
  'skills-sh/services/skill-judge.service.ts › validateNormalItems › set:dynamic':
    { count: 1, nonRpcCaller: 'validateNormalItems' },
  'skills-sh/services/skill-judge.service.ts › collectProposals › set:dynamic':
    { count: 2, nonRpcCaller: 'collectProposals' },
  'skills-sh/services/skill-recommendation.service.ts › assignStableItemIds › set:dynamic':
    { count: 1, nonRpcCaller: 'assignStableItemIds' },
  'skills-sh/services/skill-recommendation.service.ts › buildInstallRecommendations › set:dynamic':
    { count: 1, nonRpcCaller: 'buildInstallRecommendations' },
  'skills-sh/services/skill-recommendation.service.ts › buildHeuristicRecommendations › set:dynamic':
    { count: 3, nonRpcCaller: 'buildHeuristicRecommendations' },
  'skills-sh/services/skill-recommendation.service.ts › SkillRecommendationService.recommendAnalysis › set:dynamic':
    { count: 3, nonRpcCaller: 'SkillRecommendationService.recommendAnalysis' },
  'skills-sh/services/skill-recommendation.service.ts › SkillRecommendationService.recommend › set:dynamic':
    { count: 2, nonRpcCaller: 'SkillRecommendationService.recommend' },
  'skills-sh/skills-sh-source-root.ts › hashRegularFile › update:dynamic': {
    count: 1,
    nonRpcCaller: 'hashRegularFile',
  },
  'utils/connection-check-recorder.ts › ConnectionCheckRecorder.complete › set:dynamic':
    { count: 1, nonRpcCaller: 'ConnectionCheckRecorder.complete' },
  'utils/connection-check-recorder.ts › ConnectionCheckRecorder.clear › set:dynamic':
    { count: 1, nonRpcCaller: 'ConnectionCheckRecorder.clear' },
  // S3: savePermission (native-session-controls.ts) writes through the
  // resolver and the store port directly, not configManager.set. Both calls
  // index a runtime [key, value] pair from an array built by the caller, so
  // the key is never a literal the walker can resolve.
  'chat/codex-host/native-session-controls.ts › persistence.save › write:dynamic':
    { count: 1, nonRpcCaller: 'persistence.save' },
  'chat/codex-host/native-session-controls.ts › persistence.save › writeGlobal:dynamic':
    { count: 1, nonRpcCaller: 'persistence.save' },
  // The remaining write() sinks below surfaced once the walker learned to
  // treat `write` as a sink name (S3). None stores a permission key: each
  // writes an in-memory Map, a blob, or a file keyed by session id or path.
  'chat/change-set/turn-change-set.store.ts › TurnChangeSetStore.append › write:dynamic':
    { count: 1, nonRpcCaller: 'TurnChangeSetStore.append' },
  'chat/change-set/turn-change-set.store.ts › TurnChangeSetStore.write › write:dynamic':
    { count: 1, nonRpcCaller: 'TurnChangeSetStore.write' },
  'chat/session/session-mcp-status.registry.ts › SessionMcpStatusRegistry.recordServers › write:dynamic':
    { count: 1, nonRpcCaller: 'SessionMcpStatusRegistry.recordServers' },
  'chat/session/session-mcp-status.registry.ts › SessionMcpStatusRegistry.recordNotice › write:dynamic':
    { count: 1, nonRpcCaller: 'SessionMcpStatusRegistry.recordNotice' },
  'chat/session/session-mcp-status.registry.ts › SessionMcpStatusRegistry.rekey › write:dynamic':
    { count: 2, nonRpcCaller: 'SessionMcpStatusRegistry.rekey' },
  'harness/config/harness-proposal-store.service.ts › HarnessProposalStore.save › write:dynamic':
    { count: 1, nonRpcCaller: 'HarnessProposalStore.save' },
  // decisionModelWriter.write stores a decision-model API key selection, not
  // a permission key. It runs inside applySetConfig after the same
  // agent:setConfig guard evaluation that covers this method's other writes.
  'handlers/agent-rpc.handlers.ts › AgentRpcHandlers.applySetConfig › write:dynamic':
    { count: 1, owner: 'agent:setConfig' },
  // Bots phase 2b: all calls below write an in-memory Map keyed by message,
  // session, tab, or conversation id (assistant text buffer, last emitted
  // terminal revision, pending revision retirements, active rollover summaries).
  // None stores a permission key; the bot permission level comes from the policy.
  'bots/bot-session-host-helpers.ts › extractLastAssistantText › set:dynamic': {
    count: 1,
    nonRpcCaller: 'extractLastAssistantText',
  },
  'bots/bot-session-host.adapter.ts › BotSessionHostAdapter.emitTerminalTurnState › set:dynamic':
    { count: 1, nonRpcCaller: 'BotSessionHostAdapter.emitTerminalTurnState' },
  'bots/bot-session-host.adapter.ts › BotSessionHostAdapter.incrementActiveRolloverSummary › set:dynamic':
    {
      count: 1,
      nonRpcCaller: 'BotSessionHostAdapter.incrementActiveRolloverSummary',
    },
  'bots/bot-session-host.adapter.ts › BotSessionHostAdapter.decrementActiveRolloverSummary › set:dynamic':
    {
      count: 1,
      nonRpcCaller: 'BotSessionHostAdapter.decrementActiveRolloverSummary',
    },
  'bots/bot-session-host.adapter.ts › BotSessionHostAdapter.recordPendingRetirement › set:dynamic':
    {
      count: 1,
      nonRpcCaller: 'BotSessionHostAdapter.recordPendingRetirement',
    },
  // Size-capped insert into the in-memory turnRunBySession Map: a session id maps to
  // the run bound at turn dispatch (run id, turn-end floor, skip flag). Called from the
  // stream dispatch hook and the upstream subscriptions, never from an RPC callback.
  'bots/bot-session-host.adapter.ts › setCapped › set:dynamic': {
    count: 1,
    nonRpcCaller: 'setCapped',
  },
  // Size-capped insert into the in-memory runTabs Map: a bot run id maps to the
  // tab id the host started or continued it in. Called only from
  // BotSessionHostAdapter.start and .send (pump dispatch), never from an RPC callback.
  'bots/bot-run-attendance.registry.ts › BotRunAttendanceRegistry.bindRun › set:dynamic':
    {
      count: 1,
      nonRpcCaller: 'BotRunAttendanceRegistry.bindRun',
    },
  // Cancel handlers for a rollover summary, keyed by session id. In-memory only.
  'bots/bot-session-host.adapter.ts › BotSessionHostAdapter.registerSummaryCancel › set:dynamic':
    {
      count: 1,
      nonRpcCaller: 'BotSessionHostAdapter.registerSummaryCancel',
    },
  // bots:transcript reader: local Maps keyed by message, run and session ids while it
  // folds history events into turns. Read only; none stores a permission key.
  // alignSessionRunsToTurns has three: two `matched.set(run.id, ...)` and one
  // `turnIndicesByClientId.set(clientMessageId, ...)`. All three write Maps that are
  // local to the call and die with it (run id and client message id keys).
  'bots/bot-transcript-reader.ts › extractSessionTurns › set:dynamic': {
    count: 2,
    nonRpcCaller: 'extractSessionTurns',
  },
  'bots/bot-transcript-reader.ts › alignSessionRunsToTurns › set:dynamic': {
    count: 3,
    nonRpcCaller: 'alignSessionRunsToTurns',
  },
  'bots/bot-transcript-reader.ts › BotTranscriptReader.readConversation › set:dynamic':
    { count: 1, nonRpcCaller: 'BotTranscriptReader.readConversation' },
  'bots/bot-transcript-reader.ts › BotTranscriptReader.readTurnsBySession › set:dynamic':
    { count: 1, nonRpcCaller: 'BotTranscriptReader.readTurnsBySession' },
  // Delegation caller limits (G26-1). The caller-end watcher keeps one timer per ended
  // caller id in a local Map (in memory, never a permission key), and the caller limit
  // provider keeps the stored phase of a live session record in a WeakMap-like store.
  // Neither is called from an RPC callback: the watcher runs on a lifecycle event and the
  // provider on a delegated tool call.
  'bots/bot-delegation-caller-end.ts › stopDelegationsWhenCallerEnds.schedule › set:dynamic':
    {
      count: 1,
      nonRpcCaller: 'stopDelegationsWhenCallerEnds.schedule',
    },
  'bots/chat-session-caller-cap.provider.ts › ChatSessionCallerCapProvider.loadStoredPhase › set:dynamic':
    {
      count: 2,
      nonRpcCaller: 'ChatSessionCallerCapProvider.loadStoredPhase',
    },
  // continueBotSession is called only by the bot session host (no RPC). It applies
  // the permission level that the bot run policy computed for the live query.
  'chat/session/chat-session.service.ts › ChatSessionService.continueBotSession › setSessionPermissionLevel':
    {
      count: 1,
      nonRpcCaller: 'ChatSessionService.continueBotSession',
    },
};

function checkStoredKeys(keys: Iterable<string>) {
  for (const key of keys) {
    if (!FILE_BASED_SETTINGS_KEYS.has(key))
      throw new Error('not a file-based settings key: ' + key);
  }
}

function audit(sites: Site[], map: Record<string, Review>): string[] {
  const errors: string[] = [];
  const counts = new Map<string, number>();
  const called = new Set<Helper>();
  const methods: ReadonlySet<string> = new Set(PERMISSION_BEARING_METHODS);
  for (const site of sites) {
    const { key, helper, rpc, evaluated } = site;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (helper) called.add(helper);
    const entry = map[key];
    const fail = (message: string) =>
      errors.push(message + ': ' + key + ' at ' + site.location);
    if (!entry) {
      fail('unmapped write site');
    } else if ('owner' in entry) {
      if (!methods.has(entry.owner)) fail('unknown permission owner');
      if (
        !evaluated?.has(entry.owner) ||
        (rpc !== undefined && rpc !== entry.owner)
      )
        fail('missing local evaluate for ' + entry.owner);
    } else if ('writerHelper' in entry) {
      if (
        rpc !== undefined ||
        site.declaration !== PERMISSION_WRITER_HELPERS[entry.writerHelper] ||
        entry.writerHelper === helper
      )
        fail('not inside declared writer helper');
    } else if ('nonRpcCaller' in entry) {
      const operations = nonSettingCalls[site.declaration];
      if (
        !entry.nonRpcCaller.trim() ||
        rpc !== undefined ||
        (site.calledByRpc && !operations) ||
        (operations && (!site.dynamic || !operations.includes(site.callee)))
      )
        fail('invalid non-RPC caller');
    } else if ('reviewedSafe' in entry) {
      const matchesProof =
        safeInputs[site.declaration]?.includes(
          site.input.replace(/\s+/g, ' '),
        ) || safeReceivers[site.declaration]?.includes(site.receiver);
      if (
        !site.dynamic ||
        !matchesProof ||
        !entry.reviewedSafe.trim() ||
        /[\r\n]/.test(entry.reviewedSafe) ||
        Object.values(PERMISSION_WRITER_HELPERS).includes(site.declaration) ||
        (rpc !== undefined && methods.has(rpc)) ||
        [...(evaluated ?? [])].some((method) => methods.has(method))
      )
        fail('invalid reviewedSafe proof for ' + site.input);
    } else {
      fail('unclassified write site');
    }
  }
  for (const [key, entry] of Object.entries(map)) {
    const actual = counts.get(key);
    if (actual === undefined) errors.push('stale write site: ' + key);
    else if (entry.count !== actual)
      errors.push(
        'count mismatch: ' +
          key +
          ' expected ' +
          entry.count +
          ', got ' +
          actual,
      );
  }
  for (const helper of Object.keys(PERMISSION_WRITER_HELPERS) as Helper[])
    if (!called.has(helper)) errors.push('no collected calls to ' + helper);
  return errors;
}

const agent = 'handlers/agent-rpc.handlers.ts';
const config = 'handlers/config-rpc.handlers.ts';
const native = 'chat/codex-host/native-session-controls.ts';

// Reparse only the mutated file. Check the precise diagnostic, so an
// unrelated failure elsewhere in the tree cannot satisfy a negative test.
function mutate(file: string, anchor: string, insertion: string) {
  const original = read(file);
  expect(original.split(anchor)).toHaveLength(2);
  const changed = original.replace(anchor, () => insertion + '\n' + anchor);
  return audit(
    [
      ...tree.filter((site) => !site.key.startsWith(file + ' › ')),
      ...collect(file, changed),
    ],
    reviewed,
  );
}

describe('permission write sites', () => {
  it('uses the six real file-based settings keys', () => {
    expect(PERMISSION_STORED_KEYS.size).toBe(6);
    checkStoredKeys(PERMISSION_STORED_KEYS);
  });

  it('matches the reviewed counts and ownership across src/lib', () => {
    expect(audit(tree, reviewed)).toEqual([]);
  });

  const other = (method: string, body: string) =>
    "this.rpcHandler.registerMethod('" +
    method +
    "', async () => { " +
    body +
    ' });';

  it('a: rejects a literal write in a second agent RPC', () => {
    const errors = mutate(
      agent,
      'this.registerSetClaudeBuiltin();',
      other(
        'agent:other',
        "this.workspace.setConfiguration('ptah', 'autopilot.enabled', true);",
      ),
    );
    expect(errors).toContainEqual(
      expect.stringMatching(
        /unmapped write site: .*AgentRpcHandlers.register.agent:other › setConfiguration:autopilot.enabled /,
      ),
    );
  });

  it('a2: rejects a duplicate literal write in the same agent member', () => {
    // Duplicate applySetConfig's actual MCP sink (P2-D30).
    const errors = mutate(
      agent,
      'if (params.mcpExternalCallerAccess !== undefined) {',
      "this.workspace.setConfiguration('ptah', 'mcp.externalCallerAccess', params.mcpExternalCallerAccess);",
    );
    expect(errors).toContain(
      'count mismatch: ' +
        agent +
        ' › AgentRpcHandlers.applySetConfig › setConfiguration:mcp.externalCallerAccess expected 1, got 2',
    );
  });

  it('b: rejects a second RPC calling the lane writer', () => {
    const errors = mutate(
      agent,
      'this.registerSetClaudeBuiltin();',
      other(
        'agent:other',
        'await saveCliLaneDefaults(this.workspace, patch, mode, capabilities);',
      ),
    );
    expect(errors).toContainEqual(
      expect.stringMatching(
        /unmapped write site: .*agent:other › call:saveCliLaneDefaults /,
      ),
    );
  });

  it('c: resolves the stored key of a new setAgentCfg caller', () => {
    const errors = mutate(
      agent,
      'private registerSetClaudeBuiltin()',
      "private other() { this.setAgentCfg('codexAutoApprove', true); }",
    );
    expect(errors).toContainEqual(
      expect.stringMatching(
        /unmapped write site: .*AgentRpcHandlers.other › call:setAgentCfg:agentOrchestration.codexAutoApprove /,
      ),
    );
  });

  it('d: rejects a second config RPC writing autopilot', () => {
    const errors = mutate(
      config,
      'this.registerModelSwitch();',
      other(
        'config:other',
        "this.configManager.set('autopilot.enabled', true);",
      ),
    );
    expect(errors).toContainEqual(
      expect.stringMatching(
        /unmapped write site: .*config:other › set:autopilot.enabled /,
      ),
    );
  });

  it('d: counts duplicate writes inside applyAutopilotToggle', () => {
    const errors = mutate(
      config,
      'let checkedTarget: SessionId | undefined;',
      "this.configManager.set('autopilot.permissionLevel', 'ask');",
    );
    expect(errors).toContain(
      'count mismatch: ' +
        config +
        ' › ConfigRpcHandlers.applyAutopilotToggle › set:autopilot.permissionLevel expected 4, got 5',
    );
  });

  it('d: rejects an unreviewed dynamic write in a new method', () => {
    const errors = mutate(
      config,
      'private registerModelSet()',
      'private other(key: string, v: unknown) { this.configManager.set(key, v); }',
    );
    expect(errors).toContainEqual(
      expect.stringMatching(
        /unmapped write site: .*ConfigRpcHandlers.other › set:dynamic /,
      ),
    );
  });

  it('f: rejects a new persistence sink writing through a resolver or a store port directly', () => {
    const viaResolver = mutate(
      native,
      'const persistenceQueues = new WeakMap',
      'function debugWrite(resolver: { write(key: string, value: unknown): Promise<void> }) { ' +
        "resolver.write('autopilot.enabled', true); }",
    );
    expect(viaResolver).toContainEqual(
      expect.stringMatching(
        /unmapped write site: .*debugWrite › write:autopilot.enabled /,
      ),
    );

    const viaStore = mutate(
      native,
      'const persistenceQueues = new WeakMap',
      'function debugWriteGlobal(store: ISettingsStore) { ' +
        "store.writeGlobal('autopilot.enabled', true); }",
    );
    expect(viaStore).toContainEqual(
      expect.stringMatching(
        /unmapped write site: .*debugWriteGlobal › writeGlobal:autopilot.enabled /,
      ),
    );
  });

  it('e: rejects the RPC spelling of a stored key', () => {
    const keys = [...PERMISSION_STORED_KEYS].map((key) =>
      key === 'mcp.externalCallerAccess' ? 'mcpExternalCallerAccess' : key,
    );
    expect(() => checkStoredKeys(keys)).toThrow(
      'not a file-based settings key: mcpExternalCallerAccess',
    );
  });
});

describe('census invariants', () => {
  it('resolves scoped constants, templates and dynamic key positions', () => {
    const sites = collect(
      'example.ts',
      [
        "const name = 'autopilot.enabled' as const;",
        "function f() { store.update('other', name); }",
        'function g(name: string) { store.set(name, true); }',
        "store.setConfiguration('ptah', `mcp.externalCallerAccess`, false);",
        'store.update(`a.${suffix}`, value);',
      ].join('\n'),
    );
    expect(sites.map((site) => site.key)).toEqual([
      'example.ts › f › update:autopilot.enabled',
      'example.ts › g › set:dynamic',
      'example.ts ›  › setConfiguration:mcp.externalCallerAccess',
      'example.ts ›  › update:dynamic',
    ]);
  });

  it('rejects stale entries, missing helper calls and unknown owners', () => {
    const [site] = collect(
      'example.ts',
      'function write() { setPermission(); }',
    );
    expect(
      audit([site], {
        obsolete: { count: 1, nonRpcCaller: 'startup' },
        [site.key]: {
          count: 1,
          owner: 'agent:other' as PermissionBearingMethod,
        },
      }),
    ).toEqual(
      expect.arrayContaining([
        'stale write site: obsolete',
        'no collected calls to saveCliLaneDefaults',
        'no collected calls to setAgentCfg',
        expect.stringContaining('unknown permission owner'),
      ]),
    );
  });

  it('cannot borrow evaluation from another member or a sibling callback', () => {
    const sites = collect(
      'example.ts',
      `
      class Example {
        check() { evaluate(tx, 'settings:set', input); }
        write() { setPermission(); }
        register() {
          registerMethod('other', () => evaluate(tx, 'settings:set', input));
          registerMethod('settings:set', () => setPermission());
        }
      }
    `,
    );
    const entry: Review = { count: 1, owner: 'settings:set' };
    const problems = audit(sites, {
      [sites[0].key]: entry,
      [sites[1].key]: entry,
    });
    expect(
      problems.filter((problem) => problem.includes('missing local evaluate')),
    ).toHaveLength(2);
  });

  it('rejects false helper bodies, empty caller names and RPC exemptions', () => {
    const [site] = collect(
      agent,
      `
      registerMethod('other', () => saveCliLaneDefaults(workspace));
    `,
    );
    for (const entry of [
      { writerHelper: 'setAgentCfg' },
      { nonRpcCaller: 'startup' },
      { reviewedSafe: 'safe' },
    ] as const) {
      expect(
        audit([site], { [site.key]: { count: 1, ...entry } }),
      ).toContainEqual(expect.stringContaining(site.key));
    }
    const [outside] = collect(agent, 'function init() { setPermission(); }');
    expect(
      audit([outside], { [outside.key]: { count: 1, nonRpcCaller: ' ' } }),
    ).toContainEqual(expect.stringContaining('invalid non-RPC caller'));
  });

  it('rejects a settings write replacing a private cache operation at the same count', () => {
    const file = 'handlers/provider-account-rpc.handlers.ts';
    const changed = read(file).replace(
      'this.operations.set(params.profileId,',
      'this.configManager.set(params.profileId,',
    );
    expect(audit(collect(file, changed), reviewed)).toContainEqual(
      expect.stringContaining('invalid non-RPC caller: ' + file),
    );
  });

  it('rejects removing the fixed parts of a reviewed LLM key at the same count', () => {
    const file = 'handlers/llm-rpc-app.handlers.ts';
    const changed = read(file).replace(
      '`llm.${settingsKey}.model`',
      'settingsKey',
    );
    expect(audit(collect(file, changed), reviewed)).toContainEqual(
      expect.stringContaining(
        'invalid reviewedSafe proof for configManager.set',
      ),
    );
  });

  it('rejects replacing a reviewed Map with a settings receiver under the same name', () => {
    const file = 'handlers/session-rpc.handlers.ts';
    const changed = read(file).replace(
      'new Map<string, SessionStatsReadEntry>()',
      'this.configManager',
    );
    expect(audit(collect(file, changed), reviewed)).toContainEqual(
      expect.stringContaining('invalid reviewedSafe proof for fromLedger.set'),
    );
  });

  it('rejects replacing the fact guard Map with a settings receiver under the same name', () => {
    const file = 'harness/ai/new-project-facts.service.ts';
    const changed = read(file).replace(
      'new Map<FactId, ProjectFact>()',
      'this.configManager',
    );
    expect(audit(collect(file, changed), reviewed)).toContainEqual(
      expect.stringContaining('invalid reviewedSafe proof for stated.set'),
    );
  });

  it('rejects opening a reviewed conditional to arbitrary input at the same count', () => {
    const changed = read(agent).replace(
      "? 'enabledClaudeBuiltinTools'",
      '? params.key',
    );
    expect(audit(collect(agent, changed), reviewed)).toContainEqual(
      expect.stringContaining(
        'invalid reviewedSafe proof for this.setAgentCfg',
      ),
    );
  });
});
