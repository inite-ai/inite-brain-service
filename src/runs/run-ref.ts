import { BadRequestException } from '@nestjs/common';
import { RunRefSchema, type RunRef } from '../contracts/runs/runs.schema';
import type { RunCaller } from './run-store.service';

/** The request shape the connection-level run is read from. */
export interface RunRequestLike {
  headers?: Record<string, unknown>;
  query?: unknown;
  brainAuth?: {
    companyId?: string;
    keyHash?: string;
    userId?: string;
    actorId?: string;
    circle?: string;
  };
}

function single(v: unknown): string | undefined {
  const s: unknown = Array.isArray(v) ? (v as unknown[])[0] : v;
  return typeof s === 'string' && s.trim() !== '' ? s.trim() : undefined;
}

/** One value from two spellings; a disagreement is a 400. */
function agree(name: string, a: string | undefined, b: string | undefined): string | undefined {
  if (a !== undefined && b !== undefined && a !== b) {
    throw new BadRequestException(`the ${name} named in the URL and in the header disagree`);
  }
  return a ?? b;
}

/**
 * The run a connection names (#1043): `?run=&agent=` on the URL — the only
 * field a one-click connector hands its user, as with `?tools=` — or the
 * `Brain-Run` / `Brain-Agent` headers. Both given and disagreeing is a
 * 400; so is a malformed id or slot. Undefined = the connection names no
 * run. Unverified: RunStoreService.actFor decides whether it is honoured.
 */
export function connectionRunRef(req: RunRequestLike): RunRef | undefined {
  const query = (req.query ?? {}) as Record<string, unknown>;
  const headers = req.headers ?? {};
  const id = agree('run', single(query.run), single(headers['brain-run']));
  const agent = agree('agent', single(query.agent), single(headers['brain-agent']));
  if (id === undefined) {
    if (agent !== undefined) throw new BadRequestException('an agent was named without a run');
    return undefined;
  }
  const parsed = RunRefSchema.safeParse({ id, ...(agent !== undefined ? { agent } : {}) });
  if (!parsed.success) {
    throw new BadRequestException('Brain-Run / Brain-Agent: not a run id or slot name');
  }
  return parsed.data;
}

/**
 * A per-call `run` against the connection's: the call may name the slot
 * the connection left open, never another run or another slot. Returns the
 * reference the call acts under (undefined when the call names none).
 */
export function mergeRunRefs(
  connection: Pick<RunRef, 'id' | 'agent'> | undefined,
  call: RunRef | undefined,
): RunRef | undefined {
  if (!call) return undefined;
  if (connection && connection.id !== call.id) {
    throw new BadRequestException('the run of this call and the run of the connection disagree');
  }
  if (
    connection?.agent !== undefined &&
    call.agent !== undefined &&
    connection.agent !== call.agent
  ) {
    throw new BadRequestException(
      'the agent of this call and the agent of the connection disagree',
    );
  }
  const agent = call.agent ?? connection?.agent;
  return { ...call, ...(agent !== undefined ? { agent } : {}) };
}

/** The run caller a guarded request is. */
export function runCallerOf(req: RunRequestLike): RunCaller {
  const auth = req.brainAuth ?? {};
  return {
    ...(auth.actorId !== undefined ? { actorId: auth.actorId } : {}),
    ...(auth.keyHash !== undefined ? { keyHash: auth.keyHash } : {}),
    ...(auth.userId !== undefined ? { authUserId: auth.userId } : {}),
    ...(auth.circle !== undefined ? { circle: auth.circle } : {}),
  };
}
