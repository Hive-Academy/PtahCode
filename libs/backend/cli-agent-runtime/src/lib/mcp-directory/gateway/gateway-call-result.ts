/**
 * Pure helpers for the gateway's forwarded calls: shaping an upstream call
 * result into the port's result, and reading an error without leaking it.
 * Split out of `mcp-gateway.service.ts` to keep that file within the
 * repository's size limit.
 */

import type { McpGatewayCallResult } from '@ptah-extension/platform-core';
import type { GatewayEndpoint } from './server-sources';
import type { UpstreamCallResult } from './upstream-client';

export const MAX_ERROR_TEXT = 500;
/** Shorter values are too common to redact without mangling the text. */
const MIN_REDACTED_LENGTH = 4;

export function errorResult(text: string): McpGatewayCallResult {
  return { content: [{ type: 'text', text }], isError: true };
}

/**
 * Redact and bound an endpoint-scoped diagnostic before returning it as an
 * `isError` tool result.
 */
export function endpointErrorResult(
  text: string,
  endpoint: GatewayEndpoint,
  key: string,
): McpGatewayCallResult {
  return errorResult(redactGatewayText(text, endpoint, key));
}

/**
 * Shape a resolved upstream `tools/call` response into {@link McpGatewayCallResult}.
 *
 * Protocol boundary: upstream tool payloads (including `isError: true`
 * responses) are forwarded unchanged without gateway redaction or
 * {@link MAX_ERROR_TEXT} truncation, which apply only to gateway-generated
 * diagnostics.
 */
export function normalizeCallResult(
  result: UpstreamCallResult,
): McpGatewayCallResult {
  const { content, isError, structuredContent, ...rest } = result;
  return {
    ...rest,
    content: Array.isArray(content) ? content : [],
    ...(isError === true ? { isError: true } : {}),
    ...(isPlainObject(structuredContent) ? { structuredContent } : {}),
  };
}

/**
 * A JSON-RPC error the upstream answered (negative code), other than
 * "connection closed" (-32000). Such an error is the tool's, not the
 * server's, so it does not put the server into back-off.
 */
export function isProtocolError(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'number' &&
    error.code < 0 &&
    error.code !== -32000
  );
}

/**
 * A list the server answered with an error, or did not answer in time. The
 * process may be healthy (a slow first list after a cold start), so a stdio
 * server keeps it rather than being killed and counted as a restart (S1).
 * A closed connection (-32000) is neither.
 */
export function isSlowOrRefusedList(error: unknown): boolean {
  if (isProtocolError(error)) return true;
  const name =
    typeof error === 'object' && error !== null && 'name' in error
      ? error.name
      : undefined;
  return name === 'TimeoutError';
}

/** The SDK's code when a tool result violates its declared output schema. */
const OUTPUT_SCHEMA_MISMATCH_CODE = -32600;

/**
 * The MCP SDK refused an upstream result because the tool declared an output
 * schema and the result carried no `structuredContent`. That is the
 * connector's contract, not Ptah's: the gateway keeps the validation and only
 * makes the failure actionable. Matched structurally (code and exact message
 * for the routed upstream tool) like {@link isProtocolError}, because the
 * gateway service never imports the SDK; the synthetic fixture spec pins the
 * message.
 */
function isMissingStructuredContentError(
  error: unknown,
  upstreamTool: string,
): error is Error & { readonly code: number } {
  return (
    error instanceof Error &&
    'code' in error &&
    error.code === OUTPUT_SCHEMA_MISMATCH_CODE &&
    error.message ===
      `MCP error ${OUTPUT_SCHEMA_MISMATCH_CODE}: Tool ${upstreamTool} has an output schema but did not return structured content`
  );
}

export interface MismatchErrorTarget {
  readonly exposed: string;
  readonly server: string;
  readonly upstreamTool: string;
  readonly endpoint: GatewayEndpoint;
  readonly key: string;
}

/**
 * The redacted, bounded tool error for a connector that broke its own output
 * contract, or `undefined` for any other error. Omits the exposed alias when
 * the original upstream tool (or server) matches an endpoint redaction rule,
 * because sanitization or truncation can leave transformed secrets unmasked.
 */
export function missingStructuredContentErrorText(
  error: unknown,
  target: MismatchErrorTarget,
): string | undefined {
  if (!isMissingStructuredContentError(error, target.upstreamTool)) {
    return undefined;
  }
  const maskExposed =
    hasGatewaySecret(target.upstreamTool, target.endpoint, target.key) ||
    hasGatewaySecret(target.server, target.endpoint, target.key);
  const subject = maskExposed ? 'Tool call' : target.exposed;
  const raw =
    `${subject} failed: ${target.server} declared an output schema for ` +
    `${target.upstreamTool} but returned no structuredContent. The connector ` +
    `must return structuredContent that matches its schema (or drop the ` +
    `output schema). Update or report the ${target.server} connector; Ptah ` +
    `keeps output-schema validation.`;
  return redactGatewayText(raw, target.endpoint, target.key);
}

function endpointSecrets(
  endpoint: GatewayEndpoint,
  key: string,
): {
  readonly serverSecrets: readonly string[];
  readonly stdioSecrets: readonly string[];
} {
  const url = endpoint.transport === 'stdio' ? '' : endpoint.url;
  const serverSecrets = [...new Set([url, key])]
    .filter((secret) => secret !== '')
    .sort((a, b) => b.length - a.length);
  if (endpoint.transport !== 'stdio') {
    return { serverSecrets, stdioSecrets: [] };
  }
  const stdioSecrets = [
    endpoint.command,
    ...endpoint.args,
    ...Object.values(endpoint.env),
  ]
    .filter((value) => value.length >= MIN_REDACTED_LENGTH)
    // Longest first, so a value that contains another is removed whole.
    .sort((a, b) => b.length - a.length);
  return { serverSecrets, stdioSecrets };
}

function hasGatewaySecret(
  text: string,
  endpoint: GatewayEndpoint,
  key: string,
): boolean {
  const { serverSecrets, stdioSecrets } = endpointSecrets(endpoint, key);
  return (
    serverSecrets.some((secret) => text.includes(secret)) ||
    stdioSecrets.some((value) => text.includes(value))
  );
}

/**
 * Error text safe for status and tool results: the URL and the dedup key
 * (either may carry a key) become `<server>`; a stdio server's command,
 * arguments and env values (any may be a secret) become `<redacted>`.
 * Bounded to {@link MAX_ERROR_TEXT} characters.
 */
export function redactGatewayText(
  text: string,
  endpoint: GatewayEndpoint,
  key: string,
): string {
  const { serverSecrets, stdioSecrets } = endpointSecrets(endpoint, key);
  let out = text;
  for (const secret of serverSecrets) {
    out = out.split(secret).join('<server>');
  }
  for (const value of stdioSecrets) {
    out = out.split(value).join('<redacted>');
  }
  return out.length > MAX_ERROR_TEXT
    ? `${out.slice(0, MAX_ERROR_TEXT)}...`
    : out;
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
