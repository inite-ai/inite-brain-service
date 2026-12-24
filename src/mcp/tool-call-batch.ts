/**
 * One tool call per HTTP request.
 *
 * The Streamable HTTP transport accepts a JSON-RPC batch, and the MCP
 * route's rate limit counts HTTP requests. A batch of tool calls was
 * therefore one request to the limiter and many calls to the tools behind
 * it, some of which reach a model. Batching left the protocol in revision
 * 2025-06-18 and no client sends tool calls that way; a batch may still
 * carry the handshake messages around a single call.
 *
 * Pure and body-shaped, like anonymous-jsonrpc.ts: decided from the parsed
 * envelope alone.
 */

/** How many `tools/call` messages one POST may carry. */
export const MAX_TOOL_CALLS_PER_REQUEST = 1;

/** The number of `tools/call` messages in a parsed JSON-RPC body. */
export function toolCallCount(body: unknown): number {
  const messages = Array.isArray(body) ? body : [body];
  return messages.filter(
    (m) =>
      typeof m === 'object' && m !== null && (m as { method?: unknown }).method === 'tools/call',
  ).length;
}

/** True when the body asks for more tool calls than one request may carry. */
export function exceedsToolCallBatch(body: unknown): boolean {
  return toolCallCount(body) > MAX_TOOL_CALLS_PER_REQUEST;
}
