import { z } from 'zod';
import type {
  AgentProcessManager,
  PiInstruction,
} from '@ptah-extension/cli-agent-runtime';
import type {
  MCPToolDefinition,
  NativeToolBridge,
} from '@ptah-extension/vscode-lm-tools';
import {
  NativeToolFailure,
  nativeToolDefinition,
  nativeToolKind,
  validateNativeArguments,
} from '@ptah-extension/vscode-lm-tools';
import { PiGateRefusal, type PiHostOperation } from './pi-gate';
import type { PiCheckpoint } from './pi-checkpoints';
import type { PiToolImage } from './pi-runtime';
import {
  piQuestionOperation,
  piQuestionTool,
  type PiAskQuestion,
} from './pi-question';
import { piFetchOperation, piFetchTool } from './pi-fetch';
import { piPlanOperation, piPlanTool, type PiPlanPorts } from './pi-plan';
import { piTodoOperation, piTodoTool } from './pi-todo';
import { createPiNativeOperations } from './pi-operations';

import {
  PI_SMALL_EDIT_SCHEMA,
  piPropertyName,
  validPiCatalogEntry,
} from './pi-protocol';
export { PI_SMALL_EDIT_SCHEMA };

const refusal = {
  disabled:
    'Tools are disabled in this chat. Answer using the available context.',
  unavailable:
    'This tool is not available in this chat. Use tool_search to find an available tool.',
  fields:
    'Use the field names and types in the current tool declaration. Include only tool arguments.',
  edit: 'Send path, oldText and newText. Use a nonempty oldText that matches exactly once.',
  search:
    'Send a query of 1 to 512 characters and an optional integer limit from 1 to 16.',
  childStart:
    'To start a child, provide a task and branch in an open Git workspace, use a chat mode other than plan, and select an available child provider with a confirmed model.',
  child:
    'Use a child owned by this chat. Messages are delivered only when the child is idle.',
  preview:
    'For a new lane, supply cli or ptahCliId, permission and network from a supported lane. For a resume or message, use a target owned by this chat.',
  failed:
    'The tool failed. Check its arguments and the current workspace state before retrying.',
} as const;

class PiToolRefusal extends Error {
  constructor(code: keyof typeof refusal) {
    super(refusal[code]);
  }
}

/** Forward public bridge failures and host refusal messages only. */
export function piToolRefusalReason(error: unknown): string {
  if (error instanceof PiGateRefusal) return error.message;
  if (error instanceof PiToolRefusal) return error.message;
  if (error instanceof NativeToolFailure) return error.message;
  return refusal.failed;
}

const direct = new Map([
  ['ptah_workspace_analyze', 'Show the project structure.'],
  ['ptah_read_symbol', 'Read a named declaration or line range.'],
  ['ptah_grep', 'Find text across files.'],
  ['ptah_agent_read', 'Read a lane result.'],
  ['ptah_agent_list', 'Find available lanes.'],
]);
type Fields = Record<string, unknown>;
function object(value: unknown): value is Fields {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
const search = z
  .object({
    query: z.string().trim().min(1).max(512),
    limit: z.number().int().min(1).max(16).optional(),
  })
  .strict();

/** Translate only schema properties, required references, and their argument keys. */
function translate(
  schema: unknown,
  compact: boolean,
): { schema: unknown; decode: (value: unknown) => unknown } {
  if (!object(schema)) return { schema, decode: (value) => value };
  const result = { ...schema };
  const description = result['description'];
  if (
    compact &&
    typeof description === 'string' &&
    description.length > 24 &&
    !/\b(must|required|only|cannot)\b/i.test(description)
  )
    delete result['description'];
  const properties = schema['properties'];
  const aliases = new Map<string, string>();
  const children = new Map<string, ReturnType<typeof translate>>();
  if (object(properties)) {
    let suffix = 0;
    for (const [name, child] of Object.entries(properties)) {
      let safe = name;
      if (!piPropertyName.test(safe)) {
        do {
          safe = 'pi_field_' + suffix++;
        } while (Object.hasOwn(properties, safe) || aliases.has(safe));
      }
      aliases.set(safe, name);
      children.set(safe, translate(child, compact));
    }
    result['properties'] = Object.fromEntries(
      [...children].map(([key, child]) => [key, child.schema]),
    );
    if (Array.isArray(schema['required'])) {
      const forward = new Map([...aliases].map(([safe, name]) => [name, safe]));
      result['required'] = schema['required'].map(
        (key) => forward.get(key) ?? key,
      );
    }
  }
  const items =
    schema['items'] === undefined
      ? undefined
      : translate(schema['items'], compact);
  if (items) result['items'] = items.schema;
  return {
    schema: result,
    decode(value) {
      if (items && Array.isArray(value)) return value.map(items.decode);
      if (!object(value) || !object(properties)) return value;
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => {
          if (!aliases.has(key) && Object.hasOwn(properties, key))
            throw new PiToolRefusal('fields');
          return [
            aliases.get(key) ?? key,
            children.get(key)?.decode(item) ?? item,
          ];
        }),
      );
    },
  };
}

export function buildPiCatalog(
  tools: readonly MCPToolDefinition[],
  profile: 'small' | 'full',
  chatTools = true,
) {
  const decoders = new Map<string, (input: unknown) => unknown>();
  const skipped: string[] = [];
  const entries = tools
    .filter((tool) => nativeToolKind(tool.name))
    .flatMap((definition) => {
      try {
        const tool = nativeToolDefinition(definition);
        const schema =
          tool.name === 'execute_code'
            ? {
                ...tool.inputSchema,
                properties: {
                  ...tool.inputSchema.properties,
                  code: { type: 'string' },
                },
              }
            : tool.inputSchema;
        const mapped = translate(schema, profile === 'small');
        if (!validPiCatalogEntry(tool.name, mapped.schema, decoders))
          throw Error('Invalid native catalog entry');
        const entry = {
          name: tool.name,
          description:
            (tool.name === 'execute_code'
              ? 'Run JavaScript with await and return. Only ptah.workspace.getInfo/analyze, ptah.files.read/readJson/list and ptah.search.findFiles are available. Use separate tools for effects.'
              : undefined) ??
            direct.get(tool.name) ??
            tool.description
              .split(/(?<!\b(?:e\.g|i\.e)\.)(?<=\.)\s/i)[0]
              .slice(0, 320),
          parameters: z.record(z.string(), z.json()).parse(mapped.schema),
          deferred: !direct.has(tool.name),
        };
        decoders.set(tool.name, mapped.decode);
        return entry;
      } catch {
        // degradation-audit: reported — buildPiCatalog returns skipped names for the warning in pi-composition describe().
        skipped.push(definition.name);
        return [];
      }
    });
  return {
    entries: chatTools
      ? [...entries, piQuestionTool, piTodoTool, piFetchTool, piPlanTool]
      : entries,
    skipped,
    profile,
    decode(name: string, input: unknown) {
      const decoder = decoders.get(name);
      if (!decoder) throw new PiToolRefusal('unavailable');
      const args = decoder(input);
      try {
        validateNativeArguments(args);
      } catch (error) {
        if (error instanceof NativeToolFailure) throw error;
        throw new PiToolRefusal('fields');
      }
      return args;
    },
  };
}

const textResult = z.object({
  content: z
    .array(z.object({ type: z.literal('text'), text: z.string() }))
    .min(1),
});
/** The model and the chat read a tool's own text, not its MCP envelope. */
function plainText(result: unknown): unknown {
  const parsed = textResult.safeParse(result);
  return parsed.success
    ? parsed.data.content.map((part) => part.text).join('\n')
    : result;
}

export interface PiScreenshotResult {
  output: string;
  images?: PiToolImage[];
}

const screenshot = z.object({
  content: z.array(
    z.discriminatedUnion('type', [
      z.object({ type: z.literal('text'), text: z.string() }),
      z.object({
        type: z.literal('image'),
        mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
        data: z.string().min(1),
      }),
    ]),
  ),
});
function screenshotResult(
  result: unknown,
  acceptsImages: boolean,
): PiScreenshotResult {
  const parsed = screenshot.safeParse(result);
  if (!parsed.success) throw new PiToolRefusal('failed');
  const text: string[] = [];
  const images: PiToolImage[] = [];
  for (const part of parsed.data.content) {
    if (part.type === 'text') text.push(part.text);
    else images.push({ mimeType: part.mimeType, data: part.data });
  }
  if (images.length && !acceptsImages)
    text.push(
      'This model cannot view screenshots. Use ptah_browser_content to read the page.',
    );
  return {
    output: text.join('\n'),
    ...(images.length && acceptsImages ? { images } : {}),
  };
}

interface ResolverOptions {
  acceptsImages?: boolean;
  /** Records what an approved change replaces, so that a rewind can restore it. */
  checkpoint?: (change: PiCheckpoint) => void;
  askQuestion?: PiAskQuestion;
  plan?: PiPlanPorts;
  catalog: ReturnType<typeof buildPiCatalog>;
  bridge: Pick<NativeToolBridge, 'validate' | 'call' | 'previewLane'> &
    Partial<Pick<NativeToolBridge, 'previewChild'>>;
  children?: Parameters<NativeToolBridge['previewChild']>[3];
  turnId: string;
  workspaceRoots: readonly string[];
  toolProfile: 'coding' | 'apps' | 'disabled';
  /** Host routing and ownership lookup, required for each outbound instruction. */
  agentProcessManager: Pick<AgentProcessManager, 'previewPiLane'>;
}

export function createPiToolResolver(
  options: ResolverOptions,
): (name: string) => PiHostOperation<unknown> | undefined {
  const native =
    options.toolProfile === 'coding'
      ? createPiNativeOperations(options.workspaceRoots, options.checkpoint)
      : undefined;
  const names = new Set(options.catalog.entries.map((entry) => entry.name));
  return (name) => {
    if (options.toolProfile === 'disabled') throw new PiToolRefusal('disabled');
    if (name === piFetchTool.name && names.has(name)) return piFetchOperation;
    if (name === piTodoTool.name && names.has(name)) return piTodoOperation;
    if (name === piPlanTool.name && names.has(name)) {
      if (!options.plan) throw new PiToolRefusal('unavailable');
      return piPlanOperation(options.plan);
    }
    if (name === piQuestionTool.name) {
      if (!options.askQuestion || !names.has(name))
        throw new PiToolRefusal('unavailable');
      return piQuestionOperation(options.askQuestion);
    }
    if (name === 'edit' && native && options.catalog.profile === 'small') {
      const edit = native('edit');
      if (!edit) throw new PiToolRefusal('unavailable');
      return {
        kind: edit.kind,
        prepare(input, check) {
          const parsed = z
            .object({
              path: z.string(),
              oldText: z.string().min(1),
              newText: z.string(),
            })
            .strict()
            .safeParse(input);
          if (!parsed.success) throw new PiToolRefusal('edit');
          const { path, oldText, newText } = parsed.data;
          return edit.prepare({ path, edits: [{ oldText, newText }] }, check);
        },
      };
    }
    if (['read', 'bash', 'edit', 'write'].includes(name)) {
      const operation = native?.(name);
      if (!operation) throw new PiToolRefusal('unavailable');
      return operation;
    }
    if (name === 'tool_search')
      return {
        kind: 'read',
        async prepare(input, check) {
          const parsed = search.safeParse(input);
          if (!parsed.success) throw new PiToolRefusal('search');
          const card = parsed.data;
          check();
          return {
            card,
            async execute(recheck, signal) {
              signal.throwIfAborted();
              recheck();
              return card;
            },
          };
        },
      };
    const kind: PiHostOperation<unknown>['kind'] | undefined =
      nativeToolKind(name);
    if (!kind || !names.has(name)) throw new PiToolRefusal('unavailable');
    return {
      kind,
      async prepare(input, check) {
        check();
        const args = options.catalog.decode(name, input);
        let approved: (PiInstruction & Fields) | undefined;
        if (kind === 'session') {
          if (!options.children || !options.bridge.previewChild)
            throw new PiToolRefusal('unavailable');
          if (name === 'ptah_session_send') {
            if (args['mode'] !== undefined && args['mode'] !== 'if-idle')
              throw new PiToolRefusal('child');
            args['mode'] = 'if-idle';
          }
          try {
            const preview = await options.bridge.previewChild(
              options.turnId,
              name,
              args,
              options.children,
            );
            if (name !== 'ptah_session_' + preview.action)
              throw new PiToolRefusal('child');
            approved = Object.freeze(preview) as PiInstruction & Fields;
          } catch (error) {
            if (error instanceof NativeToolFailure) throw error;
            throw new PiToolRefusal(
              name === 'ptah_session_start' ? 'childStart' : 'child',
            );
          }
        } else if (kind === 'lane') {
          try {
            approved = Object.freeze({
              ...(await options.bridge.previewLane(
                options.turnId,
                name,
                args,
                options.agentProcessManager,
              )),
            });
          } catch (error) {
            if (error instanceof NativeToolFailure) throw error;
            throw new PiToolRefusal('preview');
          }
        } else {
          options.bridge.validate(options.turnId, name, args);
        }
        check();
        let used = false;
        return {
          card:
            approved ??
            (name === 'execute_code'
              ? { tool: name, ...args }
              : { tool: name, arguments: args }),
          // The host resolves the file of these tools, so always ask.
          confirm: kind === 'file',
          execute: async (recheck, signal, lease) => {
            if (used) throw new PiToolRefusal('unavailable');
            used = true;
            const result = await options.bridge.call(
              options.turnId,
              name,
              args,
              signal,
              recheck,
              approved,
              lease,
            );
            return name === 'ptah_browser_screenshot'
              ? screenshotResult(result, options.acceptsImages === true)
              : plainText(result);
          },
        };
      },
    };
  };
}
