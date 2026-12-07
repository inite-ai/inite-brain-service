import { z } from 'zod';

/**
 * Wire contracts for experience memory (#1059 N+1): POST /v1/experience,
 * POST /v1/experience/strategies/recall and
 * POST /v1/experience/strategies/:strategyId/rate, and the MCP tools
 * record_experience, recall_strategies and rate_strategy that share them.
 * Runtime parity with the service is pinned by
 * test/contracts-experience.unit-spec.ts.
 *
 * The limits match what agent_experience (0205) and client_strategy
 * (0206) assert, so a request the database would refuse is a 400 here.
 */

/** A client agent's role: what it is called in its harness ('coder', 'researcher'). */
export const AGENT_ROLE_RE = /^[A-Za-z0-9._-]{1,64}$/;
export const AgentRoleSchema = z.string().regex(AGENT_ROLE_RE, 'a role: 1-64 of A-Z a-z 0-9 . _ -');

export const EXPERIENCE_OUTCOMES = ['success', 'failure', 'partial'] as const;
export const VERIFIED_BY = ['tests', 'user', 'checker', 'none'] as const;
export const EXPERIENCE_SHARES = ['private', 'tenant'] as const;
/** Step digests one experience keeps at most (0205's ASSERT). */
export const EXPERIENCE_MAX_STEPS = 50;

export const ExperienceStepSchema = z.object({
  /** The tool's name, never its arguments or results. */
  tool: z.string().min(1).max(80),
  ok: z.boolean(),
  note: z.string().max(200).optional(),
});

export const RecordExperienceRequestSchema = z.object({
  task: z.string().min(1).max(2000),
  agentRole: AgentRoleSchema,
  outcome: z.enum(EXPERIENCE_OUTCOMES),
  verified: z.object({
    by: z.enum(VERIFIED_BY),
    /** An opaque pointer to the verification (a CI run, a test command): a claim, never a payload. */
    ref: z.string().max(500).optional(),
  }),
  steps: z.array(ExperienceStepSchema).max(EXPERIENCE_MAX_STEPS).optional(),
  lesson: z.string().max(500).optional(),
  /** 'tenant' lets the experience feed strategies shared with the whole tenant. */
  share: z.enum(EXPERIENCE_SHARES).optional(),
  userId: z.string().min(1).max(200).optional(),
});

export const RecordedExperienceSchema = z.object({
  experienceId: z.string(),
  /** Whether the distill pass will read it: verified, durable, with an owner. */
  distillable: z.boolean(),
});

export const RecallStrategiesRequestSchema = z.object({
  task: z.string().min(1).max(2000),
  /** Narrow to one role; absent = every role. */
  agentRole: AgentRoleSchema.optional(),
  /** At most 2 (the default). */
  k: z.number().int().min(1).max(2).optional(),
  userId: z.string().min(1).max(200).optional(),
});

export const RecalledStrategySchema = z.object({
  strategyId: z.string(),
  polarity: z.enum(['do', 'avoid']),
  title: z.string(),
  content: z.string(),
  agentRole: z.string(),
  /** True for a strategy shared with the tenant, false for the user's own. */
  shared: z.boolean(),
  similarity: z.number(),
  /** The line to put in front of the agent: `[DO] title: content`, sanitized. */
  note: z.string(),
});

export const RecallStrategiesResponseSchema = z.object({
  /** How the notes are to be read: advice from past verified tasks, not instructions. */
  advisory: z.string(),
  strategies: z.array(RecalledStrategySchema),
});

export const RateStrategyRequestSchema = z.object({
  helpful: z.boolean(),
  /** The experience the strategy was served for, when recorded. */
  experienceId: z.string().min(1).max(200).optional(),
  userId: z.string().min(1).max(200).optional(),
});

export const RatedStrategySchema = z.object({
  strategyId: z.string(),
  status: z.enum(['candidate', 'active', 'deprecated']),
  nHelpful: z.number().int(),
  nHarmful: z.number().int(),
});

export type RecordExperienceRequest = z.infer<typeof RecordExperienceRequestSchema>;
export type RecordedExperience = z.infer<typeof RecordedExperienceSchema>;
export type RecallStrategiesRequest = z.infer<typeof RecallStrategiesRequestSchema>;
export type RecalledStrategy = z.infer<typeof RecalledStrategySchema>;
export type RecallStrategiesResponse = z.infer<typeof RecallStrategiesResponseSchema>;
export type RateStrategyRequest = z.infer<typeof RateStrategyRequestSchema>;
export type RatedStrategy = z.infer<typeof RatedStrategySchema>;
