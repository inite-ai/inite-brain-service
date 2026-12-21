import { z } from 'zod'
import { JobRowSchema } from './admin-jobs'

/**
 * Wire contract for GET /v1/admin/dreams/summary.
 *
 * **Duplicate** of src/contracts/admin/dreams-summary.schema.ts.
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
})

type DreamsSummaryResponse = z.infer<typeof DreamsSummaryResponseSchema>
