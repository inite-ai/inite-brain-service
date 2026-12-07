import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import {
  EXPERIENCE_MAX_STEPS,
  EXPERIENCE_OUTCOMES,
  EXPERIENCE_SHARES,
  RateStrategyRequestSchema,
  RecallStrategiesRequestSchema,
  RecordExperienceRequestSchema,
  VERIFIED_BY,
} from '../contracts/experience/experience.schema';
import type { ExperienceService } from '../strategy/experience.service';
import { RUN_ARG } from './run-context';
import { asStructuredContent } from './structured';

export interface ExperienceToolDeps {
  experience: ExperienceService;
}

// Bare shapes on purpose (the run tools' lesson, #1043): every tool here
// sits in the full tools/list, so the role regex and the text limits are
// checked when the call arrives (the contracts in
// src/contracts/experience/) instead of being published.
const RECORD_INPUT = {
  task: z.string(),
  agentRole: z.string(),
  outcome: z.enum(EXPERIENCE_OUTCOMES),
  verified: z.object({ by: z.enum(VERIFIED_BY), ref: z.string().optional() }),
  steps: z
    .array(z.object({ tool: z.string(), ok: z.boolean(), note: z.string().optional() }))
    .max(EXPERIENCE_MAX_STEPS)
    .optional(),
  lesson: z.string().optional(),
  share: z.enum(EXPERIENCE_SHARES).optional(),
  userId: z.string().optional(),
  run: RUN_ARG,
};

const RECALL_INPUT = {
  task: z.string(),
  agentRole: z.string().optional(),
  k: z.number().int().min(1).max(2).optional(),
  userId: z.string().optional(),
};

const RATE_INPUT = {
  strategyId: z.string(),
  helpful: z.boolean(),
  experienceId: z.string().optional(),
  userId: z.string().optional(),
  run: RUN_ARG,
};

function reply(out: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(out) }],
    structuredContent: asStructuredContent(out as Record<string, unknown>),
  };
}

function parsed<T>(
  schema: { safeParse(v: unknown): { success: boolean; data?: T } },
  args: Record<string, unknown>,
  what: string,
): T {
  const { run: _run, ...rest } = args;
  const out = schema.safeParse(rest);
  if (!out.success || out.data === undefined) throw new BadRequestException(`invalid ${what}`);
  return out.data;
}

/**
 * Experience memory for client agents (#1059): record_experience and
 * rate_strategy (brain:write). Not in the `core` profile; reachable through
 * the meta tools there. Called from BOTH McpService.buildServer and
 * gated-catalogue.ts.
 */
export function registerExperienceWriteTools({
  server,
  companyId,
  deps,
}: {
  server: McpServer;
  companyId: string;
  deps: ExperienceToolDeps;
}): void {
  server.registerTool(
    'record_experience',
    {
      title: 'Record an experience',
      description:
        "A finished task, its outcome and what verified it; verified ones feed the agent's do/avoid strategies. Never a fact.",
      inputSchema: RECORD_INPUT,
    },
    async (args) => {
      const input = parsed(
        RecordExperienceRequestSchema,
        args,
        'experience: task ≤ 2000, agentRole 1-64 of A-Z a-z 0-9 . _ -, lesson ≤ 500, step note ≤ 200',
      );
      return reply(await deps.experience.record(companyId, input));
    },
  );

  server.registerTool(
    'rate_strategy',
    {
      title: 'Rate a strategy',
      description: 'Whether a recalled strategy helped; net harm of 2 retires it.',
      inputSchema: RATE_INPUT,
    },
    async (args) => {
      const { strategyId, ...rest } = args;
      const body = parsed(RateStrategyRequestSchema, rest, 'rating: helpful, experienceId?');
      return reply(await deps.experience.rate(companyId, { strategyId, body }));
    },
  );
}

/** recall_strategies: registered with the read tools (brain:read). */
export function registerExperienceReadTools({
  server,
  companyId,
  deps,
}: {
  server: McpServer;
  companyId: string;
  deps: ExperienceToolDeps;
}): void {
  server.registerTool(
    'recall_strategies',
    {
      title: 'Recall strategies',
      description:
        "Up to two do/avoid strategies from this agent's verified past tasks that fit the task, as advice.",
      inputSchema: RECALL_INPUT,
    },
    async (args) => {
      const input = parsed(RecallStrategiesRequestSchema, args, 'recall: task ≤ 2000, k ≤ 2');
      return reply(await deps.experience.recall(companyId, input));
    },
  );
}
