/**
 * The recorder a REST fact write carries when the caller names none.
 *
 * MCP `record_fact` always stamps `mcp_agent:<actor>`, so its facts are
 * grounded (src/common/grounding-status.ts: an identified recorder IS the
 * observation). POST /v1/ingest/fact stamped nothing: a client that wrote
 * `{ vertical }` without a conversation, message or event id stored facts
 * that EVIDENCE_UNGROUNDED_SERVING_GATE (on by default since #860) never
 * answered from — synthesize said "I don't have that in my memory" about
 * memory the same client had just written. The nightly quality eval writes
 * exactly that way and failed faithfulness on it from its first run.
 *
 * The authenticated credential is the identified party here as much as on
 * MCP, so it is the recorder. A recorder the caller names itself is kept
 * (the contract lets a REST integrator name its own, e.g. an indexer).
 */
export function restFactRecorder(actorId: string | undefined): string {
  return actorId ? `api_client:${actorId}` : 'api_client';
}

/**
 * The recorder an MCP write carries: the acting agent (token act/client_id),
 * not just "an MCP agent", so per-agent trust and audits can tell writers
 * apart. record_fact and remember_conversation both stamp it.
 */
export function mcpAgentRecorder(actorId: string | undefined): string {
  return actorId ? `mcp_agent:${actorId}` : 'mcp_agent';
}

export function withRestRecorder<S>(
  source: S,
  actorId: string | undefined,
): S & { recorder?: string } {
  type Out = S & { recorder?: string };
  if (source === null || typeof source !== 'object' || Array.isArray(source)) return source as Out;
  const recorder = (source as { recorder?: unknown }).recorder;
  if (typeof recorder === 'string' && recorder.trim().length > 0) return source as Out;
  return { ...source, recorder: restFactRecorder(actorId) } as Out;
}
