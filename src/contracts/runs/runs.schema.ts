import { z } from 'zod';

/**
 * Wire contracts for per-run memory (#1043): POST /v1/runs,
 * POST /v1/runs/:runId/close, POST /v1/runs/:runId/promote and
 * GET /v1/runs/:runId/findings, and the MCP tools start_run, end_run,
 * promote_finding and list_run_findings that share them. Runtime parity
 * with the service is pinned by test/contracts-runs.unit-spec.ts.
 *
 * The limits live here because both sides read them: the zod schemas
 * refuse what the service would, and agent_run (0203) asserts the 7-day
 * ceiling in the database.
 */

/** Hours a run lives when start_run names no TTL (maintainer decision 5). */
export const RUN_TTL_DEFAULT_HOURS = 24;
/** The longest a run may live: 7 days, asserted by agent_run.expiresAt (0203). */
export const RUN_TTL_MAX_HOURS = 168;
/** A slot name: what an orchestrator calls one of its subagents. */
export const RUN_AGENT_RE = /^[A-Za-z0-9._-]{1,64}$/;
/** A run id as start_run mints it (`run_` + 128 random bits, base64url). */
export const RUN_ID_RE = /^run_[A-Za-z0-9_-]{16,64}$/;
/** Where a write made in a run lands: one slot's working memory, or the whole run's. */
export const RUN_LAYERS = ['private', 'run'] as const;
/** Facts one promotion copies at most. */
export const PROMOTE_MAX_FACTS = 50;

export const RunIdSchema = z.string().regex(RUN_ID_RE, 'not a run id');
export const RunAgentSchema = z
  .string()
  .regex(RUN_AGENT_RE, 'a slot name: 1-64 of A-Z a-z 0-9 . _ -');

/** The `run` argument of a run-aware tool, and the Brain-Run / Brain-Agent pair. */
export const RunRefSchema = z.object({
  id: RunIdSchema,
  agent: RunAgentSchema.optional(),
  layer: z.enum(RUN_LAYERS).optional(),
});

export const StartRunRequestSchema = z.object({
  purpose: z.string().max(500).optional(),
  ttlHours: z.number().int().min(1).max(RUN_TTL_MAX_HOURS).optional(),
  userId: z.string().min(1).max(200).optional(),
});

export const RunSchema = z.object({
  runId: z.string(),
  status: z.enum(['open', 'closed']),
  userId: z.string().optional(),
  purpose: z.string().optional(),
  createdAt: z.string(),
  expiresAt: z.string(),
  closedAt: z.string().optional(),
});

export const PromoteRequestSchema = z.object({
  factIds: z.array(z.string().min(1).max(200)).min(1).max(PROMOTE_MAX_FACTS),
  note: z.string().max(500).optional(),
  /** Widen to tenant-global memory; only for a credential that could write it directly. */
  target: z.enum(['tenant']).optional(),
});

export const PromotionSchema = z.object({
  /** The run fact. */
  factId: z.string(),
  /** promoted | already_promoted | not_found | not_active | forgotten. */
  outcome: z.enum(['promoted', 'already_promoted', 'not_found', 'not_active', 'forgotten']),
  /** The durable copy, when one was written (or settled onto an existing fact). */
  promotedFactId: z.string().optional(),
  /** How the copy settled against durable memory (INSERTED / SUPERSEDED / COMPETING …). */
  resolution: z.string().optional(),
});

export const PromoteResponseSchema = z.object({
  runId: z.string(),
  promotions: z.array(PromotionSchema),
});

const booleanParam = z.preprocess(
  (v) => (v === 'true' ? true : v === 'false' ? false : v),
  z.boolean(),
);

export const FindingsQuerySchema = z.object({
  layer: z.enum(RUN_LAYERS).optional(),
  agent: RunAgentSchema.optional(),
  promoted: booleanParam.optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

export const RunFindingSchema = z.object({
  factId: z.string(),
  entityId: z.string(),
  predicate: z.string(),
  object: z.string(),
  confidence: z.number().optional(),
  status: z.string(),
  layer: z.enum(RUN_LAYERS),
  /** The slot whose private note it is; absent on a run-shared finding. */
  agent: z.string().optional(),
  validFrom: z.string().optional(),
  recordedAt: z.string().optional(),
  promotedAt: z.string().optional(),
});

export const FindingsResponseSchema = z.object({
  runId: z.string(),
  findings: z.array(RunFindingSchema),
});

export type RunRef = z.infer<typeof RunRefSchema>;
export type StartRunRequest = z.infer<typeof StartRunRequestSchema>;
export type RunView = z.infer<typeof RunSchema>;
export type PromoteRequest = z.infer<typeof PromoteRequestSchema>;
export type Promotion = z.infer<typeof PromotionSchema>;
export type PromoteResponse = z.infer<typeof PromoteResponseSchema>;
export type FindingsQuery = z.infer<typeof FindingsQuerySchema>;
export type RunFinding = z.infer<typeof RunFindingSchema>;
export type FindingsResponse = z.infer<typeof FindingsResponseSchema>;
