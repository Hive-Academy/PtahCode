# Context

## Issue

GitHub #1594 (upstream Hive-Academy/PtahCode). On Ptah Desktop 2.0.0 a native Codex chat called
`zernio__accounts_list({})` through the Ptah MCP gateway. The Zernio connector advertised
`accounts_list` with an output schema and answered with text content but no `structuredContent`.
The call failed with

```
zernio error: MCP error -32600: Tool accounts_list has an output schema but did not return structured content
```

Related: #1526 (tool discovery).

## Where the message comes from

- `node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js` `Client.callTool`: when the
  tool has an output schema and the result has neither `structuredContent` nor `isError`, it
  throws `McpError(-32600, 'Tool <name> has an output schema but did not return structured content')`.
  `McpError` formats its message as `MCP error <code>: <message>`.
- The gateway's upstream client is the only place Ptah calls the SDK `Client.callTool`
  (`libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/upstream-client.ts`
  `SdkUpstreamClient.callTool`, and the stdio twin in `stdio-server-host.ts`).
- `McpGateway.callTool` catches it and returns
  `errorResult(`${display} error: ${message}`)`
  (`libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/mcp-gateway.service.ts`).
  `display` is the connector name, which is why the user saw `zernio error:`.

The error names `accounts_list`, the upstream name. A downstream client would see the exposed name
`zernio__accounts_list`. That is how we know the refusal happened at the upstream boundary inside
the gateway, not in Codex after forwarding.

## Forwarding evidence

- `SdkUpstreamClient.callTool` returns `{ ...result }` and `normalizeCallResult` keeps a plain
  object `structuredContent`. A structured result the upstream sends is forwarded unchanged
  (pinned by a spec).
- The tool-result budget deliberately drops `structuredContent` when a successful result is over
  budget (`gateway-tool-bridge.ts` `budgetGatewayResult`), pinned by existing dispatcher specs.
  That path is not this report: it produces no `zernio error:` prefix, and the observed message
  named the un-namespaced upstream tool.

## Non-goals

No Zernio authentication, no real service calls. The deliverable is gateway behavior and
evidence.
