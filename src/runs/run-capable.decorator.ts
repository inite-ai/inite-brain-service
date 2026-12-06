import { SetMetadata } from '@nestjs/common';

export const RUN_CAPABLE_KEY = 'brain:runCapable';

/**
 * How a route takes a connection-level run (#1043):
 *  - `write`: a write the run's writers stamp (ingest fact / mention,
 *    retract) — needs an open run under its quota;
 *  - `read`: reads only, so a closed-but-unexpired run still answers;
 *  - `per_call`: the MCP transport — each tool call decides for itself.
 * A non-GET route without the decorator refuses a run with a 400: its
 * writes (documents, connectors, links) cannot carry one, and silently
 * filing them as durable memory is exactly what a run is meant to avoid.
 */
export type RunCapability = 'write' | 'read' | 'per_call';

export const RunCapable = (capability: RunCapability) => SetMetadata(RUN_CAPABLE_KEY, capability);
