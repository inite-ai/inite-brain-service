import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { getRequestContext } from '../common/request-context';
import {
  PROMOTE_MAX_FACTS,
  RUN_LAYERS,
  RUN_TTL_MAX_HOURS,
  RunAgentSchema,
  StartRunRequestSchema,
} from '../contracts/runs/runs.schema';
import type { RunPromotionService } from '../runs/run-promotion.service';
import type { RunCaller, RunStoreService } from '../runs/run-store.service';
import { asStructuredContent } from './structured';

export interface RunToolDeps {
  runs: RunStoreService;
  promotion: RunPromotionService;
}

// Bare shapes on purpose: every run-aware tool and these four sit in the
// full tools/list, so the regexes and limits are checked server-side
// (RunRefSchema, the service) instead of being published (#1043).
const START_RUN_INPUT = {
  purpose: z.string().optional(),
  ttlHours: z.number().int().min(1).max(RUN_TTL_MAX_HOURS).optional().describe('Default 24'),
  userId: z.string().optional(),
};

const PROMOTE_INPUT = {
  runId: z.string(),
  factIds: z.array(z.string()).min(1).max(PROMOTE_MAX_FACTS),
  note: z.string().max(500).optional(),
  target: z.enum(['tenant']).optional().describe('Widen to tenant-global'),
};

const FINDINGS_INPUT = {
  runId: z.string(),
  layer: z.enum(RUN_LAYERS).optional(),
  agent: z.string().optional(),
  promoted: z.boolean().optional(),
  limit: z.number().int().min(1).max(500).optional(),
};

function slot(agent: string): string {
  if (!RunAgentSchema.safeParse(agent).success) throw new BadRequestException('agent: a slot name');
  return agent;
}

function reply(out: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(out) }],
    structuredContent: asStructuredContent(out as Record<string, unknown>),
  };
}

/** The credential behind the call: who may act in, close and promote a run. */
function callerOf(base: { actorId?: string | undefined; actorKeyHash: string }): RunCaller {
  const ctx = getRequestContext();
  const actorId = ctx?.authActorId ?? base.actorId;
  return {
    ...(actorId !== undefined ? { actorId } : {}),
    keyHash: base.actorKeyHash,
    ...(ctx?.authUserId !== undefined ? { authUserId: ctx.authUserId } : {}),
    ...(ctx?.actingCircle !== undefined ? { circle: ctx.actingCircle } : {}),
  };
}

/**
 * Per-run memory for orchestrated subagents (#1043): start_run, end_run and
 * promote_finding (brain:write; list_run_findings is registerRunReadTools,
 * brain:read). Not in the `core`
 * profile; reachable through find_tool / run_tool there. The run belongs
 * to the credential that started it: closing, promoting and listing are
 * the owner's (maintainer decision 3).
 */
export function registerRunWriteTools({
  server,
  companyId,
  deps,
  actorKeyHash,
  actorId,
}: {
  server: McpServer;
  companyId: string;
  deps: RunToolDeps;
  /** The credential's key hash: a run's owner when the token names no client. */
  actorKeyHash: string;
  /** Acting client (agent) identity — a run's owner, and the promotion's recorder. */
  actorId?: string | undefined;
}): void {
  const caller = () => callerOf({ actorId, actorKeyHash });

  server.registerTool(
    'start_run',
    {
      title: 'Start a run',
      description:
        'Opens a run: working memory for one job, invisible outside it until promoted. Subagents pass run {id, agent, layer} to run-aware tools.',
      inputSchema: START_RUN_INPUT,
    },
    async (args) => {
      const input = StartRunRequestSchema.safeParse(args);
      if (!input.success) throw new BadRequestException('purpose ≤ 500, userId ≤ 200 chars');
      return reply(await deps.runs.start(companyId, caller(), input.data));
    },
  );

  server.registerTool(
    'end_run',
    {
      title: 'End a run',
      description:
        'Closes a run: no new writes, readable one more hour, then all not promoted is deleted.',
      inputSchema: { runId: z.string() },
      annotations: { idempotentHint: true },
    },
    async (args) => reply(await deps.runs.close(companyId, caller(), args.runId)),
  );

  server.registerTool(
    'promote_finding',
    {
      title: 'Promote run findings',
      description:
        "Copies run facts into durable memory, settled like any write; keeps the fact's user. Run owner only.",
      inputSchema: PROMOTE_INPUT,
    },
    async (args) =>
      reply(
        await deps.promotion.promote(companyId, caller(), {
          runId: args.runId,
          body: {
            factIds: args.factIds,
            ...(args.note !== undefined ? { note: args.note } : {}),
            ...(args.target !== undefined ? { target: args.target } : {}),
          },
        }),
      ),
  );
}

/** list_run_findings: the run's facts for its owner. Registered with the read tools (brain:read). */
export function registerRunReadTools({
  server,
  companyId,
  deps,
  actorKeyHash,
  actorId,
}: {
  server: McpServer;
  companyId: string;
  deps: Pick<RunToolDeps, 'runs'>;
  actorKeyHash: string;
  actorId?: string | undefined;
}): void {
  const caller = () => callerOf({ actorId, actorKeyHash });
  server.registerTool(
    'list_run_findings',
    {
      title: 'List run findings',
      description: "A run's facts, newest first, every slot. Run owner only.",
      inputSchema: FINDINGS_INPUT,
    },
    async (args) => {
      const findings = await deps.runs.findings(companyId, caller(), {
        runId: args.runId,
        query: {
          ...(args.layer !== undefined ? { layer: args.layer } : {}),
          ...(args.agent !== undefined ? { agent: slot(args.agent) } : {}),
          ...(args.promoted !== undefined ? { promoted: args.promoted } : {}),
          ...(args.limit !== undefined ? { limit: args.limit } : {}),
        },
      });
      return reply({ runId: args.runId, findings });
    },
  );
}
