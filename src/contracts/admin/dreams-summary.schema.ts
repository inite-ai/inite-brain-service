import { z } from 'zod';
import { JobRowSchema } from './jobs.schema';

/**
 * Wire contract for GET /v1/admin/dreams/summary.
 *
 * Dreams cockpit: list of recent job_run rows (filtered to jobType
 * 'dreams') + 30-day aggregate counters.
 *
 * Duplicated in brain-landing/lib/contracts/admin-dreams-summary.ts.
 */

export const DreamsSummaryResponseSchema = z.object({
  runs: z.array(JobRowSchema),
  aggregates30d: z.object({
    measuredRuns: z.number().optional(),
    changedRuns: z.number().optional(),
    unchangedRuns: z.number().optional(),
    incompleteRuns: z.number().optional(),
    summariesCreated: z.number().optional(),
    factsCompacted: z.number().optional(),
    factsPromoted: z.number().optional(),
    corroborationsApplied: z.number().optional(),
    llmJudgements: z.number().optional(),
    communitiesBuilt: z.number().optional(),
    totalRuns: z.number(),
    failed: z.number(),
    identityLinksCreated: z.number(),
    resolutionsApplied: z.number(),
  }),
});

export type DreamsSummaryResponse = z.infer<typeof DreamsSummaryResponseSchema>;
