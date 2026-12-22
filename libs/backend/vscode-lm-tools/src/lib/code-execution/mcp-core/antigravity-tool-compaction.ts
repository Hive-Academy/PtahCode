import { isDeepStrictEqual } from 'node:util';

/**
 * Antigravity CLI caches each tool as JSON with `name`, `description`, and
 * `parameters`. In the 2026-12-03 live run (TASK_2026_2391_6671), the largest
 * declaration visible to the model was 1,520 B and the smallest omitted
 * declaration was 1,562 B. Leave headroom with a 1,400 B budget.
 */
export const ANTIGRAVITY_TOOL_DECLARATION_BUDGET = 1400;

/** The `cli` query marker Antigravity's Ptah MCP attachment is tagged with. */
export const ANTIGRAVITY_CALLER_CLI = 'antigravity';

/**
 * The tools an agy lane gets directly. In `agy acp`, a client's MCP tools
 * load lazily: the model sees only their names, must read a schema file, and
 * calls them through `call_mcp_tool`, so it falls back to its native tools.
 * agy loads a tool up front when its declaration carries
 * `_meta["antigravity/alwaysLoad"]`. Keep this to the frequent read tools:
 * each one costs up to the declaration budget in every prompt.
 */
const ANTIGRAVITY_EAGER_TOOLS: ReadonlySet<string> = new Set([
  'ptah_search_files',
  'ptah_grep',
  'ptah_read_symbol',
  'ptah_inspect',
]);

interface SizedToolDeclaration {
  name: string;
  description: string;
  inputSchema?: unknown;
  _meta?: Record<string, unknown>;
}

/** Mark the host's frequent read tools for up-front loading by agy. */
export function markAntigravityEagerTools(
  tools: readonly SizedToolDeclaration[],
): SizedToolDeclaration[] {
  return tools.map((tool) =>
    ANTIGRAVITY_EAGER_TOOLS.has(tool.name)
      ? { ...tool, _meta: { ...tool._meta, 'antigravity/alwaysLoad': true } }
      : tool,
  );
}

/** Approximate the Go cache size, including HTML and line-separator escapes. */
function goJsonSize(value: unknown): number {
  const json = JSON.stringify(value);
  return Buffer.byteLength(json, 'utf8')
    + (json.match(/[<>&]/g)?.length ?? 0) * 5
    + (json.match(/[\u2028\u2029]/g)?.length ?? 0) * 3;
}

function declarationSize({
  name,
  description,
  inputSchema,
}: SizedToolDeclaration): number {
  return goJsonSize({ name, description, parameters: inputSchema });
}

function firstMeaningfulChunk(description: string): string {
  const paragraphBreak = description.indexOf('\n\n');
  const paragraph =
    paragraphBreak === -1 ? description : description.slice(0, paragraphBreak);
  const sentenceMatch = /^[\s\S]*?[.!?](?=\s|$)/.exec(paragraph);
  return (sentenceMatch?.[0] ?? paragraph).trimEnd();
}

/** Bytes contributed by text inside a JSON string, excluding the quotes. */
function escapedSize(text: string): number {
  return goJsonSize(text) - 2;
}

function shortenDescription(description: string, budget: number): string {
  if (budget <= 0) return '';
  const chunk = firstMeaningfulChunk(description);
  if (escapedSize(chunk) <= budget) return chunk;

  const ellipsis = budget > escapedSize('…') ? '…' : '';
  let remaining = budget - escapedSize(ellipsis);
  let prefix = '';
  for (const character of chunk) {
    remaining -= escapedSize(character);
    if (remaining < 0) break;
    prefix += character;
  }
  return prefix.trimEnd() + ellipsis;
}

const SCHEMA_ANNOTATIONS = new Set([
  'description', 'examples', 'default', 'title', '$comment',
]);
const SCHEMA_MAPS = new Set([
  'properties', 'patternProperties', 'definitions', '$defs', 'dependencies', 'dependentSchemas',
]);
const SUBSCHEMAS = new Set([
  'additionalProperties', 'unevaluatedProperties', 'propertyNames', 'items',
  'additionalItems', 'unevaluatedItems', 'prefixItems', 'contains',
  'anyOf', 'oneOf', 'allOf', 'not', 'if', 'then', 'else', 'contentSchema',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isArrayType(type: unknown): boolean {
  return type === 'array' || (Array.isArray(type) && type.includes('array'));
}

function projectTupleItems(entries: readonly unknown[]): unknown {
  const [first] = entries;
  if (
    isRecord(first) && first['type'] !== undefined &&
    entries.every((entry) => isRecord(entry) && isDeepStrictEqual(entry['type'], first['type']))
  ) {
    return first;
  }

  const distinct: unknown[] = [];
  for (const entry of entries) {
    if (!distinct.some((previous) => isDeepStrictEqual(previous, entry))) {
      distinct.push(entry);
    }
  }
  // Antigravity accepts an item schema but cannot express the positions of tuple entries.
  return distinct.length > 1 ? { anyOf: distinct } : distinct[0];
}

function projectSchema(schema: unknown, stripAnnotations: boolean): unknown {
  if (!isRecord(schema)) return schema;
  const projected = Object.fromEntries(
    Object.entries(schema)
      .filter(([key]) => !stripAnnotations || !SCHEMA_ANNOTATIONS.has(key))
      .map(([key, value]) => {
        if (SCHEMA_MAPS.has(key) && isRecord(value)) {
          // Map keys are property or definition names, even when named "description".
          const children = Object.entries(value).map(([name, child]) => [
            name,
            projectSchema(child, stripAnnotations),
          ]);
          return [key, Object.fromEntries(children)];
        }
        if (SUBSCHEMAS.has(key)) {
          const projected = Array.isArray(value)
            ? value.map((child) => projectSchema(child, stripAnnotations))
            : projectSchema(value, stripAnnotations);
          return [key, projected];
        }
        return [key, value];
      }),
  );
  if (isArrayType(projected['type'])) {
    const { items, prefixItems, additionalItems } = projected;
    const tuple: readonly unknown[] | undefined = Array.isArray(prefixItems)
      ? prefixItems
      : Array.isArray(items) ? items : undefined;
    if (tuple) {
      const closed = Array.isArray(prefixItems) ? items === false : additionalItems === false;
      if (closed) {
        projected['minItems'] ??= tuple.length;
        projected['maxItems'] ??= tuple.length;
      }
      const fallbackItems = Array.isArray(items) ? undefined : items;
      projected['items'] = projectTupleItems(tuple) ?? fallbackItems ?? { type: 'object' };
      delete projected['prefixItems'];
      delete projected['additionalItems'];
    } else {
      projected['items'] = items ?? { type: 'object' };
    }
  }
  return projected;
}

const NESTED_VALIDATION_HINT =
  'Nested fields are validated by the host. If validation fails, read the error and retry.';

function collapseProperty(schema: unknown, hostValidated: boolean): Record<string, unknown> | undefined {
  if (!isRecord(schema)) return undefined;
  const { type, items, minItems, maxItems } = schema;
  if (type === 'object') return { type };
  if (!isArrayType(type)) return undefined;
  // Host validators can describe omitted item constraints in their retry errors.
  // Gateway callers rely on the advertised item schema to match the upstream.
  const itemSchema = hostValidated && isRecord(items) && items['type'] !== undefined && !isArrayType(items['type'])
    ? { type: items['type'] }
    : items;
  return {
    type,
    items: itemSchema,
    ...(minItems !== undefined && { minItems }),
    ...(maxItems !== undefined && { maxItems }),
  };
}

function collapseNestedFields(
  tool: SizedToolDeclaration,
  hostValidated: boolean,
): SizedToolDeclaration | undefined {
  const schema = tool.inputSchema;
  if (!isRecord(schema) || !isRecord(schema['properties'])) return undefined;

  const properties = { ...schema['properties'] };
  const collapsed = {
    ...tool,
    description: NESTED_VALIDATION_HINT,
    inputSchema: { ...schema, properties },
  };
  const candidates = Object.entries(properties).flatMap(([name, value]) => {
    const replacement = collapseProperty(value, hostValidated);
    if (!replacement) return [];
    const savedBytes = goJsonSize(value) - goJsonSize(replacement);
    return savedBytes > 0 ? [{ name, replacement, savedBytes }] : [];
  });
  if (candidates.length === 0) return undefined;

  // Collapse the largest fields first so smaller fields can keep their shape.
  candidates.sort((a, b) => b.savedBytes - a.savedBytes);
  for (const { name, replacement } of candidates) {
    properties[name] = replacement;
    if (declarationSize(collapsed) <= ANTIGRAVITY_TOOL_DECLARATION_BUDGET) break;
  }

  const description = shortenDescription(
    tool.description,
    ANTIGRAVITY_TOOL_DECLARATION_BUDGET - declarationSize(collapsed) - 1,
  );
  return {
    ...collapsed,
    description: description
      ? `${description} ${NESTED_VALIDATION_HINT}`
      : NESTED_VALIDATION_HINT,
  };
}

/**
 * Compact only the advertised declarations. The dispatcher's canonical validators
 * continue to check complete arguments. Keep tools whose declarations still exceed
 * the budget so their names and required arguments remain intact.
 */
export function compactToolsForAntigravity(
  tools: readonly SizedToolDeclaration[],
  onOversized?: (name: string, bytes: number) => void,
  { hostValidated = false }: { hostValidated?: boolean } = {},
): SizedToolDeclaration[] {
  return tools.map((declaration) => {
    const tool = { ...declaration, inputSchema: projectSchema(declaration.inputSchema, false) };
    const budget = ANTIGRAVITY_TOOL_DECLARATION_BUDGET;
    if (declarationSize(tool) <= budget) return tool;

    const emptyDescription = { ...tool, description: '' };
    const descriptionBudget = budget - declarationSize(emptyDescription);
    if (descriptionBudget >= 0) {
      return { ...tool, description: shortenDescription(tool.description, descriptionBudget) };
    }

    const projected = {
      ...emptyDescription,
      inputSchema: projectSchema(declaration.inputSchema, true),
    };
    const projectedBudget = budget - declarationSize(projected);
    if (projectedBudget >= 0) {
      return { ...projected, description: shortenDescription(tool.description, projectedBudget) };
    }
    const compacted =
      collapseNestedFields({ ...projected, description: tool.description }, hostValidated) ??
      { ...projected, description: shortenDescription(tool.description, escapedSize(NESTED_VALIDATION_HINT)) };
    const bytes = declarationSize(compacted);
    if (bytes > budget) onOversized?.(compacted.name, bytes);
    return compacted;
  });
}
