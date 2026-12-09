import { z } from 'zod';
import { isoDateTime } from './iso-datetime';

/**
 * The caller's plan of the question (#1098) — the optional argument the
 * read tools take. An agent that already understood the question hands
 * over what the read path would otherwise guess with English regexes.
 */
export const queryPlanArg = z
  .object({
    facets: z
      .array(z.string().max(500))
      .max(4)
      .optional()
      .describe('The question once per separate thing it asks about (2–4), each self-contained'),
    period: z
      .object({ from: isoDateTime(), to: isoDateTime() })
      .nullable()
      .optional()
      .describe('The period the question names, resolved against asOf (ISO bounds)'),
    subject: z
      .string()
      .max(500)
      .optional()
      .describe('The question without the words that name its period'),
  })
  .optional()
  .describe(
    'Your plan of the question, when it names several things or a period ("a week ago", "since Easter"): facets, period bounds, subject',
  );
