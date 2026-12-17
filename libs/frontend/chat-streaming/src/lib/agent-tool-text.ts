import type {
  CliOutputSegment,
  FlatStreamEventUnion,
} from '@ptah-extension/shared';

// IPC can deserialize the same text twice. Keep the event's string in both
// representations. Never substitute by call id alone (errors and previews
// can differ), and never retain a lookup table beyond this batch.
const MIN_SHARED_CHARS = 4096;

function largeText(value: unknown): value is string {
  return typeof value === 'string' && value.length >= MIN_SHARED_CHARS;
}

function reviewDiff(input: Record<string, unknown> | undefined): unknown {
  const changes = input?.['changes'];
  if (!Array.isArray(changes) || changes.length !== 1) return undefined;
  const change: unknown = changes[0];
  return change && typeof change === 'object' && 'diff' in change
    ? change.diff
    : undefined;
}

function isOutput(segment: CliOutputSegment): boolean {
  return (
    segment.type === 'command' ||
    segment.type === 'tool-result' ||
    segment.type === 'tool-result-error'
  );
}

type ToolInput = Record<string, unknown>;

function hasLargeField(input: ToolInput | undefined): input is ToolInput {
  return !!input && Object.values(input).some(largeText);
}

function sharedInput(
  input: ToolInput,
  source: ToolInput,
): ToolInput | undefined {
  let shared: ToolInput | undefined;
  for (const [key, value] of Object.entries(input)) {
    if (!largeText(value)) continue;
    // Providers can normalize a single review edit to a FileChange.
    const candidate =
      key === 'Content' && source[key] !== value
        ? reviewDiff(source)
        : source[key];
    if (candidate !== value) continue;
    shared ??= { ...input };
    shared[key] = candidate;
  }
  return shared;
}

/** Match across page/frame boundaries, in either arrival order. */
export function shareToolText(
  segments: CliOutputSegment[],
  events: readonly FlatStreamEventUnion[],
  incomingSegments: readonly CliOutputSegment[] = segments,
  incomingEvents: readonly FlatStreamEventUnion[] = events,
): CliOutputSegment[] {
  if (!segments.length || !events.length) return segments;

  const calls = new Set<string>();
  for (const segment of incomingSegments) {
    if (
      segment.toolCallId &&
      ((isOutput(segment) && largeText(segment.content)) ||
        (segment.type === 'tool-call' && hasLargeField(segment.toolInput)))
    ) {
      calls.add(segment.toolCallId);
    }
  }
  for (const event of incomingEvents) {
    if (
      event.toolCallId &&
      ((event.eventType === 'tool_result' && largeText(event.output)) ||
        (event.eventType === 'tool_start' &&
          (hasLargeField(event.toolInput) ||
            largeText(reviewDiff(event.toolInput)))))
    ) {
      calls.add(event.toolCallId);
    }
  }
  if (!calls.size) return segments;

  const outputs = new Map<string, string>();
  const inputs = new Map<string, ToolInput>();
  for (const event of events) {
    if (!event.toolCallId || !calls.has(event.toolCallId)) continue;
    if (event.eventType === 'tool_result' && largeText(event.output)) {
      outputs.set(event.toolCallId, event.output);
    } else if (
      event.eventType === 'tool_start' &&
      event.toolInput &&
      (hasLargeField(event.toolInput) || largeText(reviewDiff(event.toolInput)))
    ) {
      inputs.set(event.toolCallId, event.toolInput);
    }
  }
  if (!outputs.size && !inputs.size) return segments;

  let result = segments;
  for (const [index, segment] of segments.entries()) {
    if (!segment.toolCallId) continue;
    let replacement: CliOutputSegment;
    if (isOutput(segment)) {
      const output = outputs.get(segment.toolCallId);
      if (output === undefined || output !== segment.content) continue;
      replacement = { ...segment, content: output };
    } else if (segment.type === 'tool-call' && segment.toolInput) {
      const source = inputs.get(segment.toolCallId);
      if (!source) continue;
      const toolInput = sharedInput(segment.toolInput, source);
      if (!toolInput) continue;
      replacement = { ...segment, toolInput };
    } else {
      continue;
    }
    if (result === segments) result = segments.slice();
    result[index] = replacement;
  }
  return result;
}
