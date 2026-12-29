import { z } from 'zod';
import { MONITOR_ID_PATTERN } from '@ptah-extension/desktop-control';
import type { MCPToolDefinition } from '../types';

export const DESKTOP_CAPABILITIES_TOOL_NAME = 'ptah_desktop_capabilities';
export const DESKTOP_LIST_MONITORS_TOOL_NAME = 'ptah_desktop_list_monitors';
export const DESKTOP_CAPTURE_SCREEN_TOOL_NAME = 'ptah_desktop_capture_screen';
export const DESKTOP_CAPTURE_REGION_TOOL_NAME = 'ptah_desktop_capture_region';
export const DESKTOP_MOVE_POINTER_TOOL_NAME = 'ptah_desktop_move_pointer';
export const DESKTOP_CLICK_TOOL_NAME = 'ptah_desktop_click';
export const DESKTOP_SCROLL_TOOL_NAME = 'ptah_desktop_scroll';
export const DESKTOP_DRAG_TOOL_NAME = 'ptah_desktop_drag';
export const DESKTOP_PRESS_KEYS_TOOL_NAME = 'ptah_desktop_press_keys';
export const DESKTOP_TYPE_TEXT_TOOL_NAME = 'ptah_desktop_type_text';

export const DESKTOP_TOOL_NAMES = [
  DESKTOP_CAPABILITIES_TOOL_NAME,
  DESKTOP_LIST_MONITORS_TOOL_NAME,
  DESKTOP_CAPTURE_SCREEN_TOOL_NAME,
  DESKTOP_CAPTURE_REGION_TOOL_NAME,
  DESKTOP_MOVE_POINTER_TOOL_NAME,
  DESKTOP_CLICK_TOOL_NAME,
  DESKTOP_SCROLL_TOOL_NAME,
  DESKTOP_DRAG_TOOL_NAME,
  DESKTOP_PRESS_KEYS_TOOL_NAME,
  DESKTOP_TYPE_TEXT_TOOL_NAME,
] as const;

export type DesktopToolName = (typeof DESKTOP_TOOL_NAMES)[number];

const DESKTOP_TOOL_NAME_SET: ReadonlySet<string> = new Set(DESKTOP_TOOL_NAMES);

const COORDINATE_SPACE_NOTE =
  'Coordinates use global logical (DIP) pixels with origin (0, 0) at the ' +
  'top-left of the primary monitor (x grows right, y grows down; secondary ' +
  'monitors left or above primary may have negative coordinates).';

const MonitorIdSchema = z
  .string()
  .regex(MONITOR_ID_PATTERN)
  .describe(
    'Host-issued monitor id (m followed by 8 lowercase hex digits) from ptah_desktop_list_monitors.',
  );

const PointerButtonSchema = z.enum(['left', 'middle', 'right']);

const LogicalPointSchema = z.strictObject({
  x: z.number().finite().describe('Logical x coordinate in DIP pixels.'),
  y: z.number().finite().describe('Logical y coordinate in DIP pixels.'),
});

export const DesktopCapabilitiesInputSchema = z.strictObject({});
export const DesktopListMonitorsInputSchema = z.strictObject({});
export const DesktopCaptureScreenInputSchema = z.strictObject({
  monitorId: MonitorIdSchema,
});
export const DesktopCaptureRegionInputSchema = z.strictObject({
  monitorId: MonitorIdSchema,
  x: z.number().finite().describe('Left logical x coordinate in DIP pixels.'),
  y: z.number().finite().describe('Top logical y coordinate in DIP pixels.'),
  width: z
    .number()
    .finite()
    .positive()
    .describe('Region width in logical pixels (> 0).'),
  height: z
    .number()
    .finite()
    .positive()
    .describe('Region height in logical pixels (> 0).'),
});
export const DesktopMovePointerInputSchema = z.strictObject({
  x: z.number().finite().describe('Target logical x coordinate in DIP pixels.'),
  y: z.number().finite().describe('Target logical y coordinate in DIP pixels.'),
});
export const DesktopClickInputSchema = z.strictObject({
  button: PointerButtonSchema.default('left').describe(
    'Mouse button to click.',
  ),
  clickCount: z
    .number()
    .int()
    .min(1)
    .max(3)
    .default(1)
    .describe('Number of clicks (1-3).'),
});
export const DesktopScrollInputSchema = z
  .strictObject({
    deltaX: z
      .number()
      .finite()
      .min(-10_000)
      .max(10_000)
      .default(0)
      .describe('Horizontal logical scroll delta (-10000..10000).'),
    deltaY: z
      .number()
      .finite()
      .min(-10_000)
      .max(10_000)
      .default(0)
      .describe('Vertical logical scroll delta (-10000..10000).'),
  })
  .refine((value) => value.deltaX !== 0 || value.deltaY !== 0, {
    message: 'At least one of deltaX or deltaY must be non-zero.',
  });
export const DesktopDragInputSchema = z.strictObject({
  path: z
    .array(LogicalPointSchema)
    .min(2)
    .max(256)
    .describe('Ordered drag path of 2..256 logical points.'),
  button: PointerButtonSchema.default('left').describe(
    'Mouse button held during drag.',
  ),
});
export const DesktopPressKeysInputSchema = z.strictObject({
  keys: z
    .array(z.string().min(1).max(32))
    .min(1)
    .max(8)
    .refine((keys) => new Set(keys).size === keys.length, {
      message: 'Keys must be unique.',
    })
    .describe('1..8 unique W3C KeyboardEvent.key values.'),
});
export const DesktopTypeTextInputSchema = z.strictObject({
  text: z
    .string()
    .min(1)
    .max(10_000)
    .refine((text) => !text.includes('\0'), {
      message: 'Text must not contain NUL bytes.',
    })
    .describe('Text to type (1..10000 characters, no NUL).'),
});

/** True when `name` is one of the ten `ptah_desktop_*` host tools. */
export function isDesktopTool(name: string): name is DesktopToolName {
  return DESKTOP_TOOL_NAME_SET.has(name);
}

/**
 * Single gating predicate for listing and calling `ptah_desktop_*` tools.
 * Requires explicit opt-in (`desktopControlEnabled === true`) and that
 * `'desktop'` is not in `disabledMcpNamespaces`.
 */
export function isDesktopGroupEnabled(deps: {
  readonly desktopControlEnabled?: boolean;
  readonly disabledMcpNamespaces?: readonly string[];
}): boolean {
  return (
    deps.desktopControlEnabled === true &&
    !(deps.disabledMcpNamespaces ?? []).includes('desktop')
  );
}

function inputSchema(schema: z.ZodType): MCPToolDefinition['inputSchema'] {
  const generated = z.toJSONSchema(schema, {
    target: 'draft-7',
    io: 'input',
  }) as {
    properties?: Record<string, unknown>;
    required?: string[];
  };
  return {
    type: 'object',
    properties: generated.properties ?? {},
    ...(generated.required !== undefined
      ? { required: generated.required }
      : {}),
    additionalProperties: false,
  };
}

const READ_ONLY_ANNOTATIONS = { readOnlyHint: true } as const;
const DESTRUCTIVE_ANNOTATIONS = { destructiveHint: true } as const;

/** Build the ten `ptah_desktop_*` MCP tool definitions in canonical order. */
export function buildDesktopTools(): MCPToolDefinition[] {
  return [
    {
      name: DESKTOP_CAPABILITIES_TOOL_NAME,
      description:
        'Query supported desktop control operations and reasons for the current host platform.',
      inputSchema: inputSchema(DesktopCapabilitiesInputSchema),
      annotations: READ_ONLY_ANNOTATIONS,
    },
    {
      name: DESKTOP_LIST_MONITORS_TOOL_NAME,
      description:
        'List connected monitors with host-issued ids (m followed by 8 lowercase hex digits), logical bounds, physical sizes, and scale factors. ' +
        COORDINATE_SPACE_NOTE,
      inputSchema: inputSchema(DesktopListMonitorsInputSchema),
      annotations: READ_ONLY_ANNOTATIONS,
    },
    {
      name: DESKTOP_CAPTURE_SCREEN_TOOL_NAME,
      description:
        'Capture the full screen of a monitor identified by its host-issued monitorId.',
      inputSchema: inputSchema(DesktopCaptureScreenInputSchema),
      annotations: READ_ONLY_ANNOTATIONS,
    },
    {
      name: DESKTOP_CAPTURE_REGION_TOOL_NAME,
      description:
        'Capture a logical rectangle within a monitor identified by monitorId. ' +
        COORDINATE_SPACE_NOTE,
      inputSchema: inputSchema(DesktopCaptureRegionInputSchema),
      annotations: READ_ONLY_ANNOTATIONS,
    },
    {
      name: DESKTOP_MOVE_POINTER_TOOL_NAME,
      description:
        'Move the desktop pointer to global logical coordinates (x, y). ' +
        COORDINATE_SPACE_NOTE,
      inputSchema: inputSchema(DesktopMovePointerInputSchema),
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    {
      name: DESKTOP_CLICK_TOOL_NAME,
      description: 'Click a mouse button at the current pointer position.',
      inputSchema: inputSchema(DesktopClickInputSchema),
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    {
      name: DESKTOP_SCROLL_TOOL_NAME,
      description:
        'Scroll horizontally and/or vertically in logical pixels at the current pointer position.',
      inputSchema: inputSchema(DesktopScrollInputSchema),
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    {
      name: DESKTOP_DRAG_TOOL_NAME,
      description:
        'Press and drag the pointer along a sequence of global logical points. ' +
        COORDINATE_SPACE_NOTE,
      inputSchema: inputSchema(DesktopDragInputSchema),
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    {
      name: DESKTOP_PRESS_KEYS_TOOL_NAME,
      description:
        'Press a combination of W3C KeyboardEvent.key values in order and release them in reverse. ' +
        'Never put secrets into keys: verified Ptah sinks mask the value, ' +
        'but the raw SDK transcript may keep the text that the model writes.',
      inputSchema: inputSchema(DesktopPressKeysInputSchema),
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    {
      name: DESKTOP_TYPE_TEXT_TOOL_NAME,
      description:
        'Type UTF-8 text into the currently focused desktop target. ' +
        'Never put secrets into text: verified Ptah sinks mask the value, ' +
        'but the raw SDK transcript may keep the text that the model writes.',
      inputSchema: inputSchema(DesktopTypeTextInputSchema),
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
  ];
}
