import type { z } from 'zod';
import type {
  DesktopCapabilities,
  DesktopControlPort,
  DesktopErrorCode,
  DesktopOperation,
  DesktopPlatform,
  MonitorInfo,
  OperationCapability,
  Result,
  SessionHandle,
  UnsupportedCategory,
} from '@ptah-extension/desktop-control-contracts';
import {
  DESKTOP_OPERATIONS,
  MAX_MONITORS,
  MONITOR_ID_PATTERN,
  buildUnavailableCapabilities,
  formatUnsupportedReason,
  getErrorMessage,
  normalizePlatform,
} from '@ptah-extension/desktop-control';
import {
  DESKTOP_CAPABILITIES_TOOL_NAME,
  DESKTOP_CAPTURE_REGION_TOOL_NAME,
  DESKTOP_CAPTURE_SCREEN_TOOL_NAME,
  DESKTOP_CLICK_TOOL_NAME,
  DESKTOP_DRAG_TOOL_NAME,
  DESKTOP_LIST_MONITORS_TOOL_NAME,
  DESKTOP_MOVE_POINTER_TOOL_NAME,
  DESKTOP_PRESS_KEYS_TOOL_NAME,
  DESKTOP_SCROLL_TOOL_NAME,
  DESKTOP_TYPE_TEXT_TOOL_NAME,
  DesktopCapabilitiesInputSchema,
  DesktopCaptureRegionInputSchema,
  DesktopCaptureScreenInputSchema,
  DesktopClickInputSchema,
  DesktopDragInputSchema,
  DesktopListMonitorsInputSchema,
  DesktopMovePointerInputSchema,
  DesktopPressKeysInputSchema,
  DesktopScrollInputSchema,
  DesktopTypeTextInputSchema,
  isDesktopTool,
  type DesktopToolName,
} from './desktop-tools';

/**
 * Decision 13 tripwire: stays `false` in P1 until SDK history and replay
 * persistence are proven never to retain captured images.
 */
export const DESKTOP_CAPTURE_DELIVERY_VERIFIED = false as boolean;

export interface DesktopToolReply {
  readonly text: string;
  readonly isError: boolean;
}

type DesktopToolErrorOperation = DesktopOperation | 'getCapabilities';

const TOOL_OPERATIONS: Readonly<
  Record<DesktopToolName, DesktopToolErrorOperation>
> = {
  [DESKTOP_CAPABILITIES_TOOL_NAME]: 'getCapabilities',
  [DESKTOP_LIST_MONITORS_TOOL_NAME]: 'listMonitors',
  [DESKTOP_CAPTURE_SCREEN_TOOL_NAME]: 'captureScreen',
  [DESKTOP_CAPTURE_REGION_TOOL_NAME]: 'captureRegion',
  [DESKTOP_MOVE_POINTER_TOOL_NAME]: 'movePointer',
  [DESKTOP_CLICK_TOOL_NAME]: 'click',
  [DESKTOP_SCROLL_TOOL_NAME]: 'scroll',
  [DESKTOP_DRAG_TOOL_NAME]: 'drag',
  [DESKTOP_PRESS_KEYS_TOOL_NAME]: 'pressKeys',
  [DESKTOP_TYPE_TEXT_TOOL_NAME]: 'typeText',
};

// A Record keyed by DesktopErrorCode so a new contract code fails typecheck here
// instead of silently collapsing to 'backend-failure' in the tool result.
const KNOWN_ERROR_CODES: Readonly<Record<DesktopErrorCode, true>> = {
  unsupported: true,
  'invalid-argument': true,
  'monitor-not-found': true,
  'out-of-bounds': true,
  'consent-required': true,
  'session-invalid': true,
  'lease-held': true,
  revoked: true,
  expired: true,
  'paused-for-user': true,
  'input-not-consented': true,
  'stale-capture': true,
  'guard-missing': true,
  'backend-failure': true,
};

const VALID_ERROR_CODES: ReadonlySet<DesktopErrorCode> = new Set(
  Object.keys(KNOWN_ERROR_CODES) as DesktopErrorCode[],
);

const VALID_UNSUPPORTED_CATEGORIES: ReadonlySet<UnsupportedCategory> = new Set([
  'no-backend',
  'not-implemented',
  'prerequisite-missing',
  'backend-unavailable',
  'delivery-not-verified',
]);

const DESKTOP_PLATFORMS: readonly DesktopPlatform[] = [
  'linux',
  'win32',
  'darwin',
  'other',
];

const CLOSED_UNSUPPORTED_REASONS: ReadonlyMap<
  string,
  { readonly category: UnsupportedCategory; readonly platform: DesktopPlatform }
> = (() => {
  const map = new Map<
    string,
    {
      readonly category: UnsupportedCategory;
      readonly platform: DesktopPlatform;
    }
  >();
  for (const category of VALID_UNSUPPORTED_CATEGORIES) {
    for (const platform of DESKTOP_PLATFORMS) {
      map.set(formatUnsupportedReason(category, platform), {
        category,
        platform,
      });
    }
  }
  return map;
})();

function buildFixedErrorReply(
  code: DesktopErrorCode,
  operation: DesktopToolErrorOperation | 'unknown',
  message: string = getErrorMessage(code),
): DesktopToolReply {
  return {
    text: JSON.stringify({
      ok: false,
      error: { code, operation, message },
    }),
    isError: true,
  };
}

const FALLBACK_ERROR_REPLIES: Readonly<
  Record<DesktopToolErrorOperation, DesktopToolReply>
> = {
  getCapabilities: buildFixedErrorReply('backend-failure', 'getCapabilities'),
  listMonitors: buildFixedErrorReply('backend-failure', 'listMonitors'),
  captureScreen: buildFixedErrorReply('backend-failure', 'captureScreen'),
  captureRegion: buildFixedErrorReply('backend-failure', 'captureRegion'),
  movePointer: buildFixedErrorReply('backend-failure', 'movePointer'),
  click: buildFixedErrorReply('backend-failure', 'click'),
  scroll: buildFixedErrorReply('backend-failure', 'scroll'),
  drag: buildFixedErrorReply('backend-failure', 'drag'),
  pressKeys: buildFixedErrorReply('backend-failure', 'pressKeys'),
  typeText: buildFixedErrorReply('backend-failure', 'typeText'),
};

const UNKNOWN_TOOL_FALLBACK_REPLY: DesktopToolReply = buildFixedErrorReply(
  'backend-failure',
  'unknown',
);

const DELIVERY_NOT_VERIFIED_REASON = formatUnsupportedReason(
  'delivery-not-verified',
  'other',
);

function hostPlatform(): DesktopPlatform {
  const raw = process.platform;
  if (raw === 'linux' || raw === 'win32' || raw === 'darwin') {
    return normalizePlatform(raw);
  }
  return 'other';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function fixedErrorReply(
  code: DesktopErrorCode,
  operation: DesktopToolErrorOperation,
  message: string = getErrorMessage(code),
): DesktopToolReply {
  return buildFixedErrorReply(code, operation, message);
}

function voidSuccessReply(): DesktopToolReply {
  return {
    text: JSON.stringify({ ok: true }),
    isError: false,
  };
}

function valueSuccessReply(value: unknown): DesktopToolReply {
  return {
    text: JSON.stringify({ ok: true, value }),
    isError: false,
  };
}

const SAFE_ERROR_PATH_SEGMENTS: ReadonlySet<string> = new Set([
  'monitorId',
  'x',
  'y',
  'width',
  'height',
  'button',
  'clickCount',
  'deltaX',
  'deltaY',
  'path',
  'keys',
  'text',
  'entry',
]);

function formatSchemaPath(pathSegments: readonly PropertyKey[]): string {
  const safeSegments = pathSegments
    .filter(
      (segment): segment is string | number =>
        typeof segment === 'string' || typeof segment === 'number',
    )
    .map((segment) => {
      if (typeof segment === 'number') return String(segment);
      return SAFE_ERROR_PATH_SEGMENTS.has(segment) ? segment : '<key>';
    });
  return safeSegments.length > 0 ? safeSegments.join('.') : '(root)';
}

function formatZodError(
  operation: DesktopToolErrorOperation,
  zodError: z.ZodError,
): DesktopToolReply {
  const first = zodError.issues[0];
  const path = first ? formatSchemaPath(first.path) : '(root)';
  const suffix =
    first?.code === 'unrecognized_keys'
      ? ` (path: ${path}; unrecognized key)`
      : ` (path: ${path})`;
  return fixedErrorReply(
    'invalid-argument',
    operation,
    `${getErrorMessage('invalid-argument')}${suffix}`,
  );
}

function parseArgs<T>(
  schema: z.ZodType<T>,
  input: unknown,
  operation: DesktopToolErrorOperation,
):
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly reply: DesktopToolReply } {
  const parsed = schema.safeParse(input === undefined ? {} : input);
  if (!parsed.success) {
    return { ok: false, reply: formatZodError(operation, parsed.error) };
  }
  return { ok: true, data: parsed.data };
}

function normalizeUnsupportedMessage(
  rawError: Record<string, unknown>,
): string {
  const rawCategory = rawError['unsupportedCategory'] ?? rawError['category'];
  const rawPlatform = rawError['platform'];
  if (
    typeof rawCategory === 'string' &&
    VALID_UNSUPPORTED_CATEGORIES.has(rawCategory as UnsupportedCategory)
  ) {
    const platform: DesktopPlatform =
      rawPlatform === 'linux' ||
      rawPlatform === 'win32' ||
      rawPlatform === 'darwin' ||
      rawPlatform === 'other'
        ? rawPlatform
        : hostPlatform();
    return formatUnsupportedReason(
      rawCategory as UnsupportedCategory,
      platform,
    );
  }

  const rawMessage = rawError['message'];
  if (typeof rawMessage === 'string') {
    const matched = CLOSED_UNSUPPORTED_REASONS.get(rawMessage);
    if (matched) {
      return formatUnsupportedReason(matched.category, matched.platform);
    }
  }

  return getErrorMessage('unsupported');
}

function normalizeErrorResult(
  raw: unknown,
  operation: DesktopOperation,
): DesktopToolReply {
  if (!isRecord(raw) || !isRecord(raw['error'])) {
    return fixedErrorReply('backend-failure', operation);
  }
  const rawCode = raw['error']['code'];
  const code: DesktopErrorCode =
    typeof rawCode === 'string' &&
    VALID_ERROR_CODES.has(rawCode as DesktopErrorCode)
      ? (rawCode as DesktopErrorCode)
      : 'backend-failure';
  if (code === 'unsupported') {
    return fixedErrorReply(
      code,
      operation,
      normalizeUnsupportedMessage(raw['error']),
    );
  }
  return fixedErrorReply(code, operation);
}

function copyAndFormatMonitor(raw: unknown): MonitorInfo | undefined {
  if (!isRecord(raw)) return undefined;
  const id = raw['id'];
  const isPrimary = raw['isPrimary'];
  const scaleFactor = raw['scaleFactor'];
  const bounds = raw['bounds'];
  const physicalSize = raw['physicalSize'];
  if (
    typeof id !== 'string' ||
    !MONITOR_ID_PATTERN.test(id) ||
    typeof isPrimary !== 'boolean' ||
    !isFiniteNumber(scaleFactor) ||
    scaleFactor <= 0 ||
    !isRecord(bounds) ||
    !isRecord(physicalSize)
  ) {
    return undefined;
  }
  const bx = bounds['x'];
  const by = bounds['y'];
  const bw = bounds['width'];
  const bh = bounds['height'];
  const pw = physicalSize['width'];
  const ph = physicalSize['height'];
  if (
    !isFiniteNumber(bx) ||
    !isFiniteNumber(by) ||
    !isFiniteNumber(bw) ||
    !isFiniteNumber(bh) ||
    bw <= 0 ||
    bh <= 0 ||
    !isFiniteNumber(pw) ||
    !isFiniteNumber(ph) ||
    pw <= 0 ||
    ph <= 0
  ) {
    return undefined;
  }
  const roundedX = round3(bx);
  const roundedY = round3(by);
  const roundedWidth = round3(bw);
  const roundedHeight = round3(bh);
  const roundedPhysicalWidth = Math.round(pw);
  const roundedPhysicalHeight = Math.round(ph);
  const roundedScaleFactor = round3(scaleFactor);

  if (
    !Number.isFinite(roundedX) ||
    !Number.isFinite(roundedY) ||
    !Number.isFinite(roundedWidth) ||
    !Number.isFinite(roundedHeight) ||
    !Number.isFinite(roundedPhysicalWidth) ||
    !Number.isFinite(roundedPhysicalHeight) ||
    !Number.isFinite(roundedScaleFactor) ||
    roundedWidth <= 0 ||
    roundedHeight <= 0 ||
    roundedPhysicalWidth <= 0 ||
    roundedPhysicalHeight <= 0 ||
    roundedScaleFactor <= 0
  ) {
    return undefined;
  }

  return {
    id,
    isPrimary,
    bounds: {
      x: roundedX,
      y: roundedY,
      width: roundedWidth,
      height: roundedHeight,
    },
    physicalSize: {
      width: roundedPhysicalWidth,
      height: roundedPhysicalHeight,
    },
    scaleFactor: roundedScaleFactor,
  };
}

function copyCapabilities(raw: unknown): DesktopCapabilities | undefined {
  if (!isRecord(raw) || !isRecord(raw['operations'])) return undefined;
  const rawPlatform = raw['platform'];
  const platform: DesktopPlatform =
    rawPlatform === 'linux' ||
    rawPlatform === 'win32' ||
    rawPlatform === 'darwin' ||
    rawPlatform === 'other'
      ? rawPlatform
      : hostPlatform();
  const rawOps = raw['operations'];
  const operations: Partial<Record<DesktopOperation, OperationCapability>> = {};

  for (const op of DESKTOP_OPERATIONS) {
    if (
      !DESKTOP_CAPTURE_DELIVERY_VERIFIED &&
      (op === 'captureScreen' || op === 'captureRegion')
    ) {
      operations[op] = {
        supported: false,
        category: 'delivery-not-verified',
        reason: DELIVERY_NOT_VERIFIED_REASON,
      };
      continue;
    }
    const entry = rawOps[op];
    if (!isRecord(entry) || typeof entry['supported'] !== 'boolean') {
      return undefined;
    }
    if (entry['supported']) {
      operations[op] = { supported: true };
    } else {
      const cat = entry['category'];
      if (
        typeof cat !== 'string' ||
        !VALID_UNSUPPORTED_CATEGORIES.has(cat as UnsupportedCategory)
      ) {
        return undefined;
      }
      const category = cat as UnsupportedCategory;
      operations[op] = {
        supported: false,
        category,
        reason: formatUnsupportedReason(category, platform),
      };
    }
  }

  return {
    platform,
    operations: operations as Readonly<
      Record<DesktopOperation, OperationCapability>
    >,
  };
}

function capMonitorsKeepingPrimary(
  monitors: readonly MonitorInfo[],
): readonly MonitorInfo[] {
  if (monitors.length <= MAX_MONITORS) {
    return monitors;
  }
  const primaryIndex = monitors.findIndex((monitor) => monitor.isPrimary);
  if (primaryIndex < 0 || primaryIndex < MAX_MONITORS) {
    return monitors.slice(0, MAX_MONITORS);
  }
  return [...monitors.slice(0, MAX_MONITORS - 1), monitors[primaryIndex]];
}

function handleCaptureNotVerified(
  schema: z.ZodType,
  args: unknown,
  operation: 'captureScreen' | 'captureRegion',
): DesktopToolReply {
  const parsed = parseArgs(schema, args, operation);
  if (!parsed.ok) return parsed.reply;
  if (!DESKTOP_CAPTURE_DELIVERY_VERIFIED) {
    return fixedErrorReply(
      'unsupported',
      operation,
      DELIVERY_NOT_VERIFIED_REASON,
    );
  }
  return fixedErrorReply(
    'unsupported',
    operation,
    DELIVERY_NOT_VERIFIED_REASON,
  );
}
async function handleVoidCall(
  operation: DesktopOperation,
  call: () => Promise<Result<void>>,
): Promise<DesktopToolReply> {
  const result = await call();
  if (!isRecord(result) || result['ok'] !== true) {
    return normalizeErrorResult(result, operation);
  }
  return voidSuccessReply();
}

async function dispatchDesktopOperation(
  name: DesktopToolName,
  args: unknown,
  session: SessionHandle,
  desktop: DesktopControlPort | undefined,
): Promise<DesktopToolReply> {
  switch (name) {
    case DESKTOP_CAPABILITIES_TOOL_NAME: {
      const parsed = parseArgs(
        DesktopCapabilitiesInputSchema,
        args,
        'getCapabilities',
      );
      if (!parsed.ok) return parsed.reply;
      try {
        if (!desktop || typeof desktop.getCapabilities !== 'function') {
          return valueSuccessReply(
            buildUnavailableCapabilities(hostPlatform()),
          );
        }
        const copied = copyCapabilities(await desktop.getCapabilities());
        return valueSuccessReply(
          copied ?? buildUnavailableCapabilities(hostPlatform()),
        );
      } catch {
        return valueSuccessReply(buildUnavailableCapabilities(hostPlatform()));
      }
    }

    case DESKTOP_LIST_MONITORS_TOOL_NAME: {
      const operation = 'listMonitors';
      const parsed = parseArgs(DesktopListMonitorsInputSchema, args, operation);
      if (!parsed.ok) return parsed.reply;
      if (!desktop || typeof desktop.listMonitors !== 'function') {
        return fixedErrorReply('backend-failure', operation);
      }
      const result = await desktop.listMonitors(session);
      if (!isRecord(result) || result['ok'] !== true) {
        return normalizeErrorResult(result, operation);
      }
      if (!Array.isArray(result['value'])) {
        return fixedErrorReply('backend-failure', operation);
      }
      const formatted: MonitorInfo[] = [];
      const seenIds = new Set<string>();
      for (const rawMonitor of result['value']) {
        const monitor = copyAndFormatMonitor(rawMonitor);
        if (!monitor || seenIds.has(monitor.id)) {
          return fixedErrorReply('backend-failure', operation);
        }
        seenIds.add(monitor.id);
        formatted.push(monitor);
      }
      return valueSuccessReply(capMonitorsKeepingPrimary(formatted));
    }

    case DESKTOP_CAPTURE_SCREEN_TOOL_NAME:
      return handleCaptureNotVerified(
        DesktopCaptureScreenInputSchema,
        args,
        'captureScreen',
      );

    case DESKTOP_CAPTURE_REGION_TOOL_NAME:
      return handleCaptureNotVerified(
        DesktopCaptureRegionInputSchema,
        args,
        'captureRegion',
      );

    case DESKTOP_MOVE_POINTER_TOOL_NAME: {
      const operation = 'movePointer';
      const parsed = parseArgs(DesktopMovePointerInputSchema, args, operation);
      if (!parsed.ok) return parsed.reply;
      if (!desktop || typeof desktop.movePointer !== 'function') {
        return fixedErrorReply('backend-failure', operation);
      }
      return handleVoidCall(operation, () =>
        desktop.movePointer(session, {
          point: { x: parsed.data.x, y: parsed.data.y },
        }),
      );
    }

    case DESKTOP_CLICK_TOOL_NAME: {
      const operation = 'click';
      const parsed = parseArgs(DesktopClickInputSchema, args, operation);
      if (!parsed.ok) return parsed.reply;
      if (!desktop || typeof desktop.click !== 'function') {
        return fixedErrorReply('backend-failure', operation);
      }
      return handleVoidCall(operation, () =>
        desktop.click(session, {
          button: parsed.data.button,
          clickCount: parsed.data.clickCount,
        }),
      );
    }

    case DESKTOP_SCROLL_TOOL_NAME: {
      const operation = 'scroll';
      const parsed = parseArgs(DesktopScrollInputSchema, args, operation);
      if (!parsed.ok) return parsed.reply;
      if (!desktop || typeof desktop.scroll !== 'function') {
        return fixedErrorReply('backend-failure', operation);
      }
      return handleVoidCall(operation, () =>
        desktop.scroll(session, {
          deltaX: parsed.data.deltaX,
          deltaY: parsed.data.deltaY,
        }),
      );
    }

    case DESKTOP_DRAG_TOOL_NAME: {
      const operation = 'drag';
      const parsed = parseArgs(DesktopDragInputSchema, args, operation);
      if (!parsed.ok) return parsed.reply;
      if (!desktop || typeof desktop.drag !== 'function') {
        return fixedErrorReply('backend-failure', operation);
      }
      return handleVoidCall(operation, () =>
        desktop.drag(session, {
          button: parsed.data.button,
          path: parsed.data.path.map((point) => ({ x: point.x, y: point.y })),
        }),
      );
    }

    case DESKTOP_PRESS_KEYS_TOOL_NAME: {
      const operation = 'pressKeys';
      const parsed = parseArgs(DesktopPressKeysInputSchema, args, operation);
      if (!parsed.ok) return parsed.reply;
      if (!desktop || typeof desktop.pressKeys !== 'function') {
        return fixedErrorReply('backend-failure', operation);
      }
      return handleVoidCall(operation, () =>
        desktop.pressKeys(session, {
          keys: [...parsed.data.keys],
        }),
      );
    }

    case DESKTOP_TYPE_TEXT_TOOL_NAME: {
      const operation = 'typeText';
      const parsed = parseArgs(DesktopTypeTextInputSchema, args, operation);
      if (!parsed.ok) return parsed.reply;
      if (!desktop || typeof desktop.typeText !== 'function') {
        return fixedErrorReply('backend-failure', operation);
      }
      return handleVoidCall(operation, () =>
        desktop.typeText(session, { text: parsed.data.text }),
      );
    }
  }
}

/**
 * Execute one `ptah_desktop_*` MCP tool call with strict Zod parsing,
 * capture-delivery tripwire, fixed-text envelopes, and a catch-all boundary
 * that never throws and never inspects thrown values.
 */
export async function handleDesktopToolCall(
  name: string,
  args: unknown,
  session: SessionHandle,
  desktop: DesktopControlPort | undefined,
): Promise<DesktopToolReply> {
  if (!isDesktopTool(name)) {
    return UNKNOWN_TOOL_FALLBACK_REPLY;
  }
  const operation = TOOL_OPERATIONS[name];
  try {
    return await dispatchDesktopOperation(name, args, session, desktop);
  } catch {
    return FALLBACK_ERROR_REPLIES[operation];
  }
}
