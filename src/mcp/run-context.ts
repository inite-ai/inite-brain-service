import { BadRequestException } from '@nestjs/common';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ZodRawShape } from 'zod';
import { runInRun } from '../auth/acting-run';
import { getRequestContext } from '../common/request-context';
import { z } from 'zod';
import { RUN_LAYERS, RunRefSchema, type RunRef } from '../contracts/runs/runs.schema';
import { ACTIONS } from '../policy/action-registry';
import { mergeRunRefs } from '../runs/run-ref';
import type { RunCaller, RunStoreService } from '../runs/run-store.service';
import { META_TOOLS } from './tool-profiles';

/**
 * The per-call run argument of a run-aware tool (#1043). Per call, not
 * per connection, because Claude Code subagents share their parent's MCP
 * connection: only the call can say which slot is speaking. Published
 * bare (it rides on six tools of the full tools/list); the id and slot
 * are checked against RunRefSchema when the call arrives.
 */
export const RUN_ARG = z
  .object({
    id: z.string(),
    agent: z.string().optional(),
    layer: z.enum(RUN_LAYERS).optional(),
  })
  .optional();

/** A tool acts in a run when it takes `run` (the scoped tools) or `runId` (the run tools). */
function runAware(shape: ZodRawShape | undefined): boolean {
  return !!shape && ('run' in shape || 'runId' in shape);
}

function callRunRef(args: unknown): RunRef | undefined {
  const run = (args as { run?: unknown } | undefined)?.run;
  if (run === undefined) return undefined;
  const parsed = RunRefSchema.safeParse(run);
  if (!parsed.success) throw new BadRequestException('run: not a run id or slot name');
  return parsed.data;
}

/**
 * Who the call is, for the run ownership check: the credential the guard
 * resolved (its acting client and key) and the user and circle it is
 * bound to, read from the request context at call time.
 */
function callerNow(base: { actorId?: string | undefined; keyHash: string }): RunCaller {
  const ctx = getRequestContext();
  const actorId = ctx?.authActorId ?? base.actorId;
  return {
    ...(actorId !== undefined ? { actorId } : {}),
    keyHash: base.keyHash,
    ...(ctx?.authUserId !== undefined ? { authUserId: ctx.authUserId } : {}),
    ...(ctx?.actingCircle !== undefined ? { circle: ctx.actingCircle } : {}),
  };
}

/**
 * The run gate on every tool call (#1043). A call that names a `run` is
 * verified (owned by the credential, not expired; open and under quota
 * for a write) and runs inside it, so every fence and writer below acts in
 * the run. Under a connection-level run (`?run=` / Brain-Run), a write
 * tool that cannot carry a run is refused with a 400 rather than filed as
 * durable memory, and a run-aware write re-checks that the run is still
 * open. find_tool / run_tool pass through: run_tool dispatches to the
 * wrapped handler, which applies this gate itself.
 */
export function applyRunContext(
  server: McpServer,
  ctx: { companyId: string; runs: RunStoreService; actorId?: string | undefined; keyHash: string },
): void {
  const raw = server.registerTool.bind(server);
  (server as unknown as { registerTool: unknown }).registerTool = (
    name: string,
    config: { inputSchema?: ZodRawShape },
    handler: (...args: unknown[]) => unknown,
  ) =>
    raw(
      name as never,
      config as never,
      (async (...args: unknown[]) => {
        if ((META_TOOLS as readonly string[]).includes(name)) return handler(...args);
        const write = (ACTIONS[name]?.kind ?? 'write') === 'write';
        const connection = getRequestContext()?.actingRun;
        const shape = config?.inputSchema;
        let call = mergeRunRefs(
          connection ? { id: connection.runId, agent: connection.agent } : undefined,
          shape && 'run' in shape ? callRunRef(args[0]) : undefined,
        );
        if (!call) {
          if (!connection || !write) return handler(...args);
          if (!runAware(shape)) {
            throw new BadRequestException(`${name} does not act in a run; call it without one`);
          }
          // The run tools name their run themselves and check it there.
          if (shape && 'runId' in shape) return handler(...args);
          // A write under the connection's run: re-checked open and under quota.
          call = {
            id: connection.runId,
            ...(connection.agent !== undefined ? { agent: connection.agent } : {}),
            layer: connection.layer,
          };
        }
        const run = await ctx.runs.actFor(ctx.companyId, callerNow(ctx), { ref: call, write });
        return runInRun(run, () => handler(...args));
      }) as never,
    );
}
