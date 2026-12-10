import { z } from 'zod';
import { isoDateTime } from './iso-datetime';

/**
 * The caller's plan of the question (#1098) — the optional argument the
 * read tools take. An agent that already understood the question hands
 * over what the read path would otherwise guess with English regexes.
 * Every listed tool pays for this schema on every connection (two tools
 * carry it), so it is one description and no per-field bounds: the
 * server bounds and drops what does not parse (parseQueryPlan).
 */
export const queryPlanArg = z
  .object({
    facets: z.array(z.string()).optional(),
    period: z.object({ from: isoDateTime(), to: isoDateTime() }).optional(),
    subject: z.string().optional(),
  })
  .optional()
  .describe(
    'Your plan of the question: facets (one question per thing it asks), period it names (from/to, resolved against asOf), subject (the question minus period words)',
  );
