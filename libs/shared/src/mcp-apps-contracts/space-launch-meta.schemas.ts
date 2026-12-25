/**
 * Spaces (issue 2016): launch tool metadata and tool visibility
 * (`implementation-plan.md` 4.3; MCP Apps spec 2026-01-26 lines 320-345,
 * 395-402).
 *
 * A launch tool has `_meta["ptah.live/space"] = { version: 1, manifestTool }`,
 * `_meta.ui.resourceUri` that starts with `ui://`, and a visibility that
 * includes "app".
 */
import { z } from 'zod';

export const SPACE_META_KEY = 'ptah.live/space';
export const SPACE_META_VERSION = 1;

export type McpAppToolVisibility = 'model' | 'app';

/** The parts of an MCP `Tool` that this file reads. */
export interface SpaceToolLike {
  readonly name: string;
  readonly _meta?: unknown;
}

/** MCP tool names: 1-128 characters of letters, digits, `_`, `-` and `.`. */
export const McpToolNameSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_.-]+$/);

const VisibilitySchema = z.array(z.enum(['model', 'app'])).min(1);

const UiToolMetaSchema = z.looseObject({
  resourceUri: z.string().max(2048).startsWith('ui://').optional(),
  visibility: z.unknown().optional(),
});

export const SpaceLaunchMetaSchema = z.looseObject({
  version: z.literal(SPACE_META_VERSION),
  manifestTool: McpToolNameSchema,
});

const DEFAULT_VISIBILITY: readonly McpAppToolVisibility[] = ['model', 'app'];

function metaRecord(tool: SpaceToolLike): Record<string, unknown> | undefined {
  const meta = tool._meta;
  return meta !== null && typeof meta === 'object' && !Array.isArray(meta)
    ? (meta as Record<string, unknown>)
    : undefined;
}

function uiMeta(tool: SpaceToolLike): unknown {
  return metaRecord(tool)?.['ui'];
}

/**
 * The visibility of a tool. A missing list means `["model", "app"]` (spec line
 * 397). A malformed list gives `[]`, so the tool is visible to nobody.
 */
export function toolVisibility(
  tool: SpaceToolLike,
): readonly McpAppToolVisibility[] {
  const ui = uiMeta(tool);
  if (ui === undefined) return DEFAULT_VISIBILITY;
  if (ui === null || typeof ui !== 'object' || Array.isArray(ui)) return [];
  const visibility = (ui as Record<string, unknown>)['visibility'];
  if (visibility === undefined) return DEFAULT_VISIBILITY;
  const parsed = VisibilitySchema.safeParse(visibility);
  return parsed.success ? parsed.data : [];
}

/** True when the app may call the tool (spec line 401). */
export function isAppVisibleTool(tool: SpaceToolLike): boolean {
  return toolVisibility(tool).includes('app');
}

export type SpaceLaunchToolParse =
  | {
      readonly kind: 'launch';
      readonly toolName: string;
      readonly manifestTool: string;
      readonly resourceUri: string;
    }
  | { readonly kind: 'unsupported-version'; readonly toolName: string }
  | { readonly kind: 'invalid'; readonly toolName: string };

/**
 * Reads the Space launch metadata of a tool. Returns null when the tool has
 * no `ptah.live/space` metadata, so it is an ordinary tool.
 */
export function parseSpaceLaunchTool(
  tool: SpaceToolLike,
): SpaceLaunchToolParse | null {
  const spaceMeta = metaRecord(tool)?.[SPACE_META_KEY];
  if (spaceMeta === undefined) return null;
  const toolName = tool.name;

  const version =
    spaceMeta !== null && typeof spaceMeta === 'object'
      ? (spaceMeta as Record<string, unknown>)['version']
      : undefined;
  if (version !== SPACE_META_VERSION) {
    return typeof version === 'number'
      ? { kind: 'unsupported-version', toolName }
      : { kind: 'invalid', toolName };
  }

  const launch = SpaceLaunchMetaSchema.safeParse(spaceMeta);
  const ui = UiToolMetaSchema.safeParse(uiMeta(tool));
  if (
    !launch.success ||
    !ui.success ||
    !ui.data.resourceUri ||
    !isAppVisibleTool(tool)
  ) {
    return { kind: 'invalid', toolName };
  }
  return {
    kind: 'launch',
    toolName,
    manifestTool: launch.data.manifestTool,
    resourceUri: ui.data.resourceUri,
  };
}
