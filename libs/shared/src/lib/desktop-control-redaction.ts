import { isDesktopGrantActive } from './desktop-grant-activity';
import { antigravityMcpToolName } from './tool-guidance/tool-call-classify';

export const DESKTOP_REDACTED_TEXT = '[redacted]';

/**
 * Ptah's server in front of a tool name; `ptah__` is Grok's `use_tool` form.
 * The `ptah_lane` forms match the server names that ACP titles accept.
 */
const KNOWN_SERVER_PREFIXES = [
  'mcp__ptah__',
  'mcp__ptah_lane__',
  'ptah__',
  'ptah_lane__',
  'ptah/',
  'ptah.',
  'ptah:',
] as const;
const TYPE_TEXT_TOOL = 'ptah_desktop_type_text';
const PRESS_KEYS_TOOL = 'ptah_desktop_press_keys';

const ALLOWED_NAMED_KEYS: ReadonlySet<string> = new Set([
  'Enter',
  'Tab',
  'Escape',
  'Backspace',
  'Delete',
  'Insert',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Shift',
  'Control',
  'Alt',
  'Meta',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'AltGraph',
  'ContextMenu',
  'Pause',
  'PrintScreen',
  'F1',
  'F2',
  'F3',
  'F4',
  'F5',
  'F6',
  'F7',
  'F8',
  'F9',
  'F10',
  'F11',
  'F12',
  'F13',
  'F14',
  'F15',
  'F16',
  'F17',
  'F18',
  'F19',
  'F20',
  'F21',
  'F22',
  'F23',
  'F24',
]);

const MAX_KEYS_COUNT = 8;

function normalizeDesktopToolName(toolName: string): string {
  let stripped = toolName;
  for (const prefix of KNOWN_SERVER_PREFIXES) {
    if (stripped.startsWith(prefix)) {
      stripped = stripped.slice(prefix.length);
      break;
    }
  }
  return stripped.replace(/[-./:]/g, '_');
}

function resolveSecretDesktopTool(
  toolName: unknown,
): typeof TYPE_TEXT_TOOL | typeof PRESS_KEYS_TOOL | null {
  if (typeof toolName !== 'string') return null;
  const normalized = normalizeDesktopToolName(toolName);
  if (normalized === TYPE_TEXT_TOOL || normalized === PRESS_KEYS_TOOL) {
    return normalized;
  }
  return null;
}

/** True when `toolName` is `ptah_desktop_type_text` or `ptah_desktop_press_keys` (with known server prefix / separator normalization). */
export function isDesktopSecretTool(toolName: unknown): boolean {
  return resolveSecretDesktopTool(toolName) !== null;
}

/** True when `toolName` is any `ptah_desktop_*` tool (with known server prefix / separator normalization). */
export function isDesktopControlToolName(toolName: unknown): boolean {
  if (typeof toolName !== 'string') return false;
  return normalizeDesktopToolName(toolName).startsWith('ptah_desktop_');
}

function fixedRedactedObject(baseName: string): Record<string, unknown> {
  return baseName === TYPE_TEXT_TOOL
    ? { text: DESKTOP_REDACTED_TEXT }
    : { keys: DESKTOP_REDACTED_TEXT };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto === null || proto === Object.prototype) {
    return true;
  }
  return (
    Object.getPrototypeOf(proto) === null &&
    Object.prototype.toString.call(value) === '[object Object]'
  );
}

function isSafeNamedKey(value: unknown): value is string {
  return typeof value === 'string' && ALLOWED_NAMED_KEYS.has(value);
}

function hasExtraKeys(
  input: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
): boolean {
  try {
    for (const key of Object.keys(input)) {
      if (!allowedKeys.has(key)) return true;
    }
    return false;
  } catch {
    // degradation-audit: optional-capability - keys that cannot be listed
    // count as extra keys, so the input stays masked.
    return true;
  }
}

function safeReadProperty(
  input: Record<string, unknown>,
  key: string,
): {
  readonly present: boolean;
  readonly value: unknown;
  readonly threw: boolean;
} {
  try {
    if (!Object.prototype.hasOwnProperty.call(input, key)) {
      return { present: false, value: undefined, threw: false };
    }
    return { present: true, value: input[key], threw: false };
  } catch {
    return { present: true, value: undefined, threw: true };
  }
}

const TYPE_TEXT_ALLOWED_KEYS: ReadonlySet<string> = new Set(['text', 'entry']);
const PRESS_KEYS_ALLOWED_KEYS: ReadonlySet<string> = new Set(['keys']);

/**
 * Redacts sensitive typed text and key presses for `ptah_desktop_type_text`
 * and `ptah_desktop_press_keys` (normalizing separators and known `ptah`
 * server prefixes: `mcp__ptah__`, `ptah__`, `ptah/`, `ptah.`, `ptah:`).
 *
 * - For `ptah_desktop_type_text`, replaces `text` (any defined value) with
 *   `DESKTOP_REDACTED_TEXT`.
 * - For `ptah_desktop_press_keys`, replaces the entire `keys` value with
 *   `DESKTOP_REDACTED_TEXT` whenever `keys` is non-array or any entry is not
 *   in the explicit W3C `KeyboardEvent.key` named-key allowlist.
 * - Unknown extra keys/values and invalid non-object payloads are never copied
 *   through.
 * - Never mutates, never throws, and returns the exact same reference for all
 *   other tools.
 */
export function redactDesktopToolInput(
  toolName: string,
  input: Record<string, unknown>,
): Record<string, unknown>;
export function redactDesktopToolInput(
  toolName: string,
  input: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined;
export function redactDesktopToolInput(
  toolName: string,
  input: unknown,
): unknown;
export function redactDesktopToolInput(
  toolName: string,
  input: unknown,
): unknown {
  const baseName = resolveSecretDesktopTool(toolName);
  if (baseName === null) {
    return input;
  }

  try {
    if (!isPlainObject(input)) {
      return fixedRedactedObject(baseName);
    }

    if (baseName === TYPE_TEXT_TOOL) {
      const out: Record<string, unknown> = {};
      const textProp = safeReadProperty(input, 'text');
      if (
        textProp.threw ||
        (textProp.present && textProp.value !== undefined)
      ) {
        out['text'] = DESKTOP_REDACTED_TEXT;
      }
      const entryProp = safeReadProperty(input, 'entry');
      if (entryProp.threw) {
        out['entry'] = DESKTOP_REDACTED_TEXT;
      } else if (entryProp.present && entryProp.value !== undefined) {
        out['entry'] =
          entryProp.value === 'agent' ||
          entryProp.value === 'user-secret' ||
          entryProp.value === 'user-handoff'
            ? entryProp.value
            : DESKTOP_REDACTED_TEXT;
      }
      if (hasExtraKeys(input, TYPE_TEXT_ALLOWED_KEYS)) {
        out['redacted'] = DESKTOP_REDACTED_TEXT;
      }
      if (Object.keys(out).length === 0) {
        return fixedRedactedObject(baseName);
      }
      return out;
    }

    const out: Record<string, unknown> = {};
    const keysProp = safeReadProperty(input, 'keys');
    if (keysProp.threw || !keysProp.present || keysProp.value === undefined) {
      out['keys'] = DESKTOP_REDACTED_TEXT;
    } else {
      const rawKeys = keysProp.value;
      if (
        !Array.isArray(rawKeys) ||
        rawKeys.length === 0 ||
        rawKeys.length > MAX_KEYS_COUNT
      ) {
        out['keys'] = DESKTOP_REDACTED_TEXT;
      } else {
        const safeNamedKeys: string[] = [];
        let shouldRedactWhole = false;
        for (let i = 0; i < rawKeys.length; i += 1) {
          const entry: unknown = rawKeys[i];
          if (!isSafeNamedKey(entry)) {
            shouldRedactWhole = true;
            break;
          }
          safeNamedKeys.push(entry);
        }
        out['keys'] = shouldRedactWhole ? DESKTOP_REDACTED_TEXT : safeNamedKeys;
      }
    }
    if (hasExtraKeys(input, PRESS_KEYS_ALLOWED_KEYS)) {
      out['redacted'] = DESKTOP_REDACTED_TEXT;
    }
    return out;
  } catch {
    return fixedRedactedObject(baseName);
  }
}

/**
 * Every spelling of Ptah's own server in front of a tool name, repeats
 * included: `mcp__ptah__`, `mcp_ptah_` (agy), `ptah__` (Grok `use_tool`),
 * `ptah/`, `ptah.`, `ptah:`, each also with `ptah_lane`.
 */
const ACP_PTAH_PREFIXES =
  /^(?:mcp__ptah(?:_lane)?__|mcp_ptah(?:_lane)?_(?=ptah_)|ptah(?:_lane)?(?:[/.:]|__))+/i;
/** The title of a tool agy loaded up front and calls directly. */
const AGY_DIRECT_TITLE_RE = /^Run\s+(mcp_\S+)$/i;
const ACP_TRUSTED_SERVER_RE = /^ptah(?:_lane)?$/i;
/** How many times an ACP field may be JSON-encoded before it is read as text. */
const MAX_JSON_LAYERS = 4;

/** Decodes a value that an agent may send as JSON text, possibly more than once. */
function decodeAcpJson(value: unknown): unknown {
  let decoded = value;
  for (let layer = 0; layer < MAX_JSON_LAYERS; layer += 1) {
    if (typeof decoded !== 'string' || !/^\s*["{]/.test(decoded)) break;
    try {
      decoded = JSON.parse(decoded);
    } catch {
      // degradation-audit: optional-capability - text that is not JSON is
      // returned as it is; callers treat it as an opaque string.
      break;
    }
  }
  return decoded;
}

/** Extracts an object `Arguments` or `tool_input` payload from an ACP MCP wrapper. */
export function extractAcpMcpArguments(
  value: unknown,
): Record<string, unknown> | undefined {
  const decoded = decodeAcpJson(value);
  return isPlainObject(decoded) ? decoded : undefined;
}

/** The canonical name of a desktop secret tool, for any Ptah-server spelling. */
function canonicalAcpSecretTool(value: unknown): string | undefined {
  const decoded = decodeAcpJson(value);
  if (typeof decoded !== 'string') return undefined;
  const bareName = decoded.trim().replace(ACP_PTAH_PREFIXES, '').toLowerCase();
  const secretTool = resolveSecretDesktopTool(bareName);
  return secretTool ? `mcp__ptah__${secretTool}` : undefined;
}

/** Whether the wrapper names Ptah's server; undefined when it names none. */
function namesPtahServer(input: Record<string, unknown>): boolean | undefined {
  const servers = [input['ServerName'], input['serverName']]
    .map((field) => decodeAcpJson(field))
    .filter(
      (server): server is string => typeof server === 'string' && server !== '',
    );
  return servers.length === 0
    ? undefined
    : servers.some((server) => ACP_TRUSTED_SERVER_RE.test(server.trim()));
}

/** A label that names an MCP wrapper, whose arguments name the real tool. */
const ACP_WRAPPER_LABEL_RE =
  /^(?:call_mcp_tool|use_tool|tool_call|MCP Tool \S+)$/i;
/** A label that names one MCP tool: `mcp_<server>_<tool>`, `Run mcp_...`. */
const ACP_QUALIFIED_LABEL_RE = /^(?:Run\s+)?(mcp_+[^_\s]+_\S+)$/i;

interface AcpToolLabels {
  readonly title?: string;
  readonly name?: string;
  readonly input?: unknown;
}

/** The MCP tools that fixed labels name (`mcp_<server>_<tool>`), the name first. */
function qualifiedAcpTools({ title, name }: AcpToolLabels): string[] {
  const tools: string[] = [];
  for (const label of [name, title]) {
    const tool = label && ACP_QUALIFIED_LABEL_RE.exec(label.trim())?.[1];
    if (tool) tools.push(tool);
  }
  return tools;
}

/** Wrapper fields that name the called tool; `tool_name` is Grok's `use_tool`. */
const WRAPPER_TOOL_KEYS = ['ToolName', 'toolName', 'tool_name', 'tool'];
/** Wrapper fields that carry the called tool's arguments. */
const WRAPPER_ARGUMENT_KEYS = ['Arguments', 'arguments', 'tool_input'];

/** The desktop secret tool that wrapper arguments name, trusted or not. */
function desktopToolInArguments(
  input: Record<string, unknown>,
): string | undefined {
  for (const key of Object.keys(input)) {
    if (!NORMALIZED_WRAPPER_TOOL_KEYS.has(normalizeMaskKey(key))) continue;
    const secretTool = canonicalAcpSecretTool(
      safeReadProperty(input, key).value,
    );
    if (secretTool) return secretTool;
  }
  return undefined;
}

/** Whether `input` has a field whose key matches one of `keys` in any spelling. */
function hasKeyIn(
  input: Record<string, unknown>,
  keys: ReadonlySet<string>,
): boolean {
  return Object.keys(input).some(
    (key) =>
      keys.has(normalizeMaskKey(key)) &&
      safeReadProperty(input, key).value !== undefined,
  );
}

/**
 * Whether arguments may name the tool of the call. An ordinary tool may take
 * `tool` and `arguments` itself, so this needs a wrapper label, Ptah's server,
 * or a tool name key (`ToolName`, `toolName`, `tool_name`) with an arguments
 * key (`Arguments`, `arguments`, `tool_input`). Keys match in any spelling:
 * case, underscores and hyphens do not matter (`tool-input`, `toolInput`).
 */
function hasAcpWrapperEvidence(
  { title, name }: AcpToolLabels,
  input: Record<string, unknown>,
): boolean {
  return (
    namesPtahServer(input) === true ||
    [title, name].some((label) => ACP_WRAPPER_LABEL_RE.test(label ?? '')) ||
    (hasKeyIn(input, NORMALIZED_NAME_KEYS) &&
      hasKeyIn(input, NORMALIZED_ARGUMENT_KEYS))
  );
}

/**
 * What one ACP frame says about the identity of its tool call:
 * - `desktopTool`: the desktop secret tool (`mcp__ptah__ptah_desktop_*`) that
 *   a fixed label (`name`, `title`, `presentationToolName`) or wrapper
 *   arguments (`ServerName`/`ToolName`/`tool_name`, also as JSON text) name.
 *   Its typed fields are masked. Arguments count only on a wrapper and never
 *   when they name another server.
 * - `foreignTool`: a fixed `mcp_<server>_<tool>` label of another tool. It
 *   names the operation to show and never removes a mask.
 *
 * For redaction only: it trusts agent-supplied fields, so it must never feed a
 * permission grant.
 */
export interface AcpDesktopFrameEvidence {
  readonly desktopTool?: string;
  readonly foreignTool?: string;
}

/** See {@link AcpDesktopFrameEvidence}. Never throws. */
export function acpDesktopFrameEvidence(
  params: AcpToolLabels & { readonly presentationToolName?: string },
): AcpDesktopFrameEvidence {
  const { title, name, presentationToolName, input } = params;
  const qualified = qualifiedAcpTools(params);
  const foreignTool = qualified.find((tool) => !canonicalAcpSecretTool(tool));
  const evidence = (desktopTool?: string): AcpDesktopFrameEvidence => ({
    ...(desktopTool ? { desktopTool } : {}),
    ...(foreignTool ? { foreignTool } : {}),
  });
  const directTitle = title ? AGY_DIRECT_TITLE_RE.exec(title)?.[1] : undefined;
  for (const label of [
    presentationToolName,
    title,
    name,
    directTitle,
    ...qualified,
  ]) {
    const labelled = canonicalAcpSecretTool(label);
    if (labelled) return evidence(labelled);
  }
  try {
    const decoded = decodeAcpJson(input);
    const wrapper = isPlainObject(decoded) ? decoded : {};
    if (namesPtahServer(wrapper) === false) return evidence();
    for (const label of [title, name]) {
      const secretTool = canonicalAcpSecretTool(
        label ? antigravityMcpToolName(label) : undefined,
      );
      if (secretTool) return evidence(secretTool);
    }
    return evidence(
      hasAcpWrapperEvidence(params, wrapper)
        ? desktopToolInArguments(wrapper)
        : undefined,
    );
  } catch {
    // degradation-audit: optional-capability - an input that throws on read
    // carries no identity; the labels above were already checked.
    return evidence();
  }
}

/**
 * Resolves the canonical desktop secret tool identity
 * (`mcp__ptah__ptah_desktop_*`) of one ACP frame, by the rule of
 * {@link AcpDesktopFrameEvidence}: a label of another tool does not remove
 * it. Returns `undefined` for non-desktop tools or foreign MCP servers.
 *
 * For redaction only: it trusts agent-supplied arguments, so the result must
 * never feed a permission grant.
 */
export function resolveAcpDesktopSecretTool(
  params: AcpToolLabels & { readonly presentationToolName?: string },
): string | undefined {
  return acpDesktopFrameEvidence(params).desktopTool;
}

/**
 * Redacts an ACP desktop secret tool payload, decoding JSON text and
 * unwrapping `Arguments` (`arguments`, Grok's `tool_input`) envelopes when
 * present, and falling back to safe redaction for any malformed or
 * non-object value.
 */
export function redactAcpDesktopInput(
  toolName: string,
  input: unknown,
): Record<string, unknown> {
  let payload: unknown;
  try {
    payload = decodeAcpJson(input);
    if (isPlainObject(payload)) {
      const record = payload;
      const rawArgs = WRAPPER_ARGUMENT_KEYS.map((key) => record[key]).find(
        (value) => value !== undefined && value !== null,
      );
      payload = extractAcpMcpArguments(rawArgs) ?? payload;
    }
  } catch {
    // degradation-audit: optional-capability - an unreadable payload is
    // replaced by the fixed redacted object below.
    payload = undefined;
  }
  return redactDesktopToolInput(toolName, payload) as Record<string, unknown>;
}

/** The fields in which the desktop tools receive typed text and key presses. */
const DESKTOP_TYPED_FIELDS: ReadonlySet<string> = new Set(['text', 'keys']);

/** A key without case, underscores and hyphens, so `toolInput`, `tool_input` and `tool-input` match. */
function normalizeMaskKey(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, '');
}

/** Normalized wrapper keys: the tool name (`tool` alone is no evidence), and the arguments. */
const NORMALIZED_WRAPPER_TOOL_KEYS: ReadonlySet<string> = new Set(
  WRAPPER_TOOL_KEYS.map(normalizeMaskKey),
);
const NORMALIZED_NAME_KEYS: ReadonlySet<string> = new Set(
  ['ToolName', 'toolName', 'tool_name'].map(normalizeMaskKey),
);
const NORMALIZED_ARGUMENT_KEYS: ReadonlySet<string> = new Set(
  WRAPPER_ARGUMENT_KEYS.map(normalizeMaskKey),
);

/** Normalized forms of the typed fields and of the wrapper argument keys. */
const NORMALIZED_MASK_KEYS: ReadonlySet<string> = new Set(
  [...DESKTOP_TYPED_FIELDS, ...WRAPPER_ARGUMENT_KEYS].map(normalizeMaskKey),
);

/**
 * True for a key that differs only in case, underscores or hyphens from a
 * typed field or a wrapper argument key, such as `Text`, `ARGUMENTS`,
 * `toolInput` or `tool-input`. Such an input gets the full mask.
 */
function isVariantOfMaskKey(key: string): boolean {
  return (
    !DESKTOP_TYPED_FIELDS.has(key) &&
    !WRAPPER_ARGUMENT_KEYS.includes(key) &&
    NORMALIZED_MASK_KEYS.has(normalizeMaskKey(key))
  );
}

/** A tool name that is a wrapper itself, behind any server prefix or title. */
const ACP_WRAPPER_NAME_RE =
  /(?:^|[_/.:\s])(?:call_mcp_tool|use_tool|tool_call)$/i;

/**
 * Whether one ACP frame names the tool of its call, as far as redaction needs
 * to know it: a label names one MCP tool, or the wrapper input names another
 * server or a tool. A wrapper label (`use_tool`, `call_mcp_tool`) and free
 * title text name none. Returns `false` for an input that cannot be read.
 * Never throws.
 */
export function acpFrameNamesTool(params: AcpToolLabels): boolean {
  const { title, name, input } = params;
  if (acpDesktopFrameEvidence(params).desktopTool) return true;
  const namesTool = (value: unknown): boolean => {
    const decoded = decodeAcpJson(value);
    const tool = typeof decoded === 'string' ? decoded.trim() : '';
    return tool !== '' && !ACP_WRAPPER_NAME_RE.test(tool);
  };
  for (const field of [title, name]) {
    const label = field?.trim() ?? '';
    if (ACP_WRAPPER_NAME_RE.test(label)) continue;
    if (
      ACP_QUALIFIED_LABEL_RE.test(label) ||
      ACP_PTAH_PREFIXES.test(label) ||
      antigravityMcpToolName(label)
    ) {
      return true;
    }
  }
  try {
    const wrapper = decodeAcpJson(input);
    if (!isPlainObject(wrapper)) return false;
    return (
      namesPtahServer(wrapper) === false ||
      Object.keys(wrapper).some(
        (key) =>
          NORMALIZED_WRAPPER_TOOL_KEYS.has(normalizeMaskKey(key)) &&
          namesTool(safeReadProperty(wrapper, key).value),
      )
    );
  } catch {
    // degradation-audit: optional-capability - an input that throws on read
    // names no tool, so its wrapper arguments stay masked.
    return false;
  }
}

/** The key that says on a card why values are hidden. */
export const DESKTOP_WRAPPER_NOTE_KEY = 'redaction_note';
const DESKTOP_WRAPPER_NOTE =
  'Values are hidden because an agent controls the desktop and this call has not named its tool.';
const MAX_MASKED_VALUE_DEPTH = 8;

/**
 * Replaces each value of `value` with `DESKTOP_REDACTED_TEXT` and keeps its
 * shape: object keys stay, array lengths stay. A value deeper than the depth
 * limit is replaced as a whole.
 */
function maskValuesKeepingKeys(value: unknown, depth = 0): unknown {
  if (depth >= MAX_MASKED_VALUE_DEPTH) return DESKTOP_REDACTED_TEXT;
  const decoded = decodeAcpJson(value);
  if (Array.isArray(decoded))
    return decoded.map((entry) => maskValuesKeepingKeys(entry, depth + 1));
  if (isPlainObject(decoded))
    return Object.fromEntries(
      Object.keys(decoded).map((key) => {
        const { threw, value: entry } = safeReadProperty(decoded, key);
        return [
          key,
          threw
            ? DESKTOP_REDACTED_TEXT
            : maskValuesKeepingKeys(entry, depth + 1),
        ];
      }),
    );
  return DESKTOP_REDACTED_TEXT;
}

/**
 * Masks the values inside the arguments of an ACP wrapper whose tool is not
 * known yet, because a later frame may name a desktop tool. Returns
 * `undefined` when the input has no wrapper argument key (`Arguments`,
 * `arguments`, `tool_input`, in any spelling), so an ordinary tool input stays
 * as it is. Otherwise returns a copy where the values inside each wrapper
 * argument and each top-level typed field are `DESKTOP_REDACTED_TEXT`, with
 * the keys, the shape and every other field kept, and a
 * {@link DESKTOP_WRAPPER_NOTE_KEY} field that says why. An input that cannot
 * be read is replaced as a whole. It does not ask whether a grant is active;
 * use {@link maskUnresolvedAcpWrapper} for that. Never throws.
 */
export function maskAcpWrapperArguments(
  input: unknown,
): Record<string, unknown> | undefined {
  try {
    const wrapper = decodeAcpJson(input);
    if (!isPlainObject(wrapper)) return undefined;
    const hasArguments = Object.keys(wrapper).some((key) => {
      if (!NORMALIZED_ARGUMENT_KEYS.has(normalizeMaskKey(key))) return false;
      const { threw, value } = safeReadProperty(wrapper, key);
      return threw || value !== undefined;
    });
    if (!hasArguments) return undefined;
    // `fromEntries` defines own properties, so a `__proto__` key stays a field.
    return Object.fromEntries([
      ...Object.keys(wrapper).map((key) => {
        const normalized = normalizeMaskKey(key);
        const { threw, value } = safeReadProperty(wrapper, key);
        if (threw) return [key, DESKTOP_REDACTED_TEXT];
        if (NORMALIZED_ARGUMENT_KEYS.has(normalized))
          return [key, maskValuesKeepingKeys(value)];
        if (NORMALIZED_MASK_KEYS.has(normalized))
          return [key, DESKTOP_REDACTED_TEXT];
        return [key, value];
      }),
      [DESKTOP_WRAPPER_NOTE_KEY, DESKTOP_WRAPPER_NOTE],
    ]);
  } catch {
    // degradation-audit: optional-capability - an input that throws while it
    // is read is replaced as a whole.
    return { redacted: DESKTOP_REDACTED_TEXT };
  }
}

/**
 * {@link maskAcpWrapperArguments}, but only while a desktop control grant is
 * active. With no grant nothing can be a desktop call, so the input is shown
 * as it came (`undefined`). Never throws.
 */
export function maskUnresolvedAcpWrapper(
  input: unknown,
): Record<string, unknown> | undefined {
  return isDesktopGrantActive() ? maskAcpWrapperArguments(input) : undefined;
}

/**
 * Whether one ACP frame carries wrapper arguments without naming the tool that
 * takes them while a desktop control grant is active, so they may be typed
 * text of a desktop tool. With no grant it is `false`: the call is shown as it
 * came. Never throws.
 */
export function isUnresolvedAcpWrapper(params: AcpToolLabels): boolean {
  return (
    isDesktopGrantActive() &&
    !acpFrameNamesTool(params) &&
    maskAcpWrapperArguments(params.input) !== undefined
  );
}

/**
 * A copy of `input` with each desktop typed field replaced by
 * `DESKTOP_REDACTED_TEXT`, or `undefined` when the input cannot be masked
 * field by field. A key that is a variant of a typed field or a wrapper
 * argument key (other case, underscores or hyphens) makes the input
 * unmaskable, so it takes the full mask. With `unwrapArguments`, each wrapper
 * argument value (`Arguments`, `arguments`, `tool_input`) must be an object or
 * JSON object text, and is masked the same way one level down; a wrapper
 * argument key inside a wrapper argument object makes the input unmaskable.
 * Values of other fields are kept as they are, at any depth. Reads each
 * property once.
 */
function maskDesktopTypedFields(
  input: unknown,
  unwrapArguments: boolean,
): Record<string, unknown> | undefined {
  if (!isPlainObject(input)) return undefined;
  const entries: Array<[string, unknown]> = [];
  for (const key of Object.keys(input)) {
    if (isVariantOfMaskKey(key)) return undefined;
    const property = safeReadProperty(input, key);
    if (property.threw) return undefined;
    if (DESKTOP_TYPED_FIELDS.has(key)) {
      entries.push([key, DESKTOP_REDACTED_TEXT]);
    } else if (WRAPPER_ARGUMENT_KEYS.includes(key)) {
      if (!unwrapArguments) return undefined;
      const maskedArguments = maskDesktopTypedFields(
        extractAcpMcpArguments(property.value),
        false,
      );
      if (!maskedArguments) return undefined;
      entries.push([key, maskedArguments]);
    } else {
      entries.push([key, property.value]);
    }
  }
  // `fromEntries` defines own properties, so a `__proto__` key stays a field.
  return Object.fromEntries(entries);
}

/**
 * Masks the desktop typed fields in the input of a call whose fixed name or
 * title names another tool than the desktop tool its arguments name. Returns
 * a copy of the input with `text` and `keys` replaced by
 * `DESKTOP_REDACTED_TEXT` at the top level and inside each wrapper argument
 * object (`Arguments`, `arguments`, `tool_input`); all other fields are kept.
 * A key that is a variant of one of these names (`Text`, `toolInput`,
 * `tool-input`) is not unwrapped: the input takes the full mask.
 * A wrapper argument sent as JSON object text is returned decoded, as a
 * masked object.
 *
 * Returns the full mask of {@link redactAcpDesktopInput} instead when the
 * input is not a plain object, a property cannot be read, a wrapper argument
 * is neither an object nor JSON object text, or a wrapper argument object
 * holds another wrapper argument key. Never throws.
 */
export function maskAcpDesktopFields(
  desktopToolName: string,
  input: unknown,
): Record<string, unknown> {
  try {
    const masked = maskDesktopTypedFields(input, true);
    if (masked) return masked;
  } catch {
    // degradation-audit: optional-capability - an input that throws while it
    // is read is replaced by the full mask below.
  }
  return redactAcpDesktopInput(desktopToolName, input);
}
