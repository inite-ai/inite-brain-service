import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ExtractionWorkService } from '../documents/extraction-work.service';
import type { DreamsWorkService } from '../dreams/dreams-work.service';
import type { FactResolutionService } from '../dreams/fact-resolution.service';
import type { SceneSummaryWorkService } from '../scenes/scene-summary-work.service';
import type { BeliefStatementWorkService } from '../beliefs/belief-statement-work.service';
import type { AffectReadingWorkService } from '../affect/affect-reading-work.service';
import type { PredicateSemanticsWorkService } from '../ai/predicate-semantics-work.service';
import type { MediaReadingWorkService } from '../evidence/media-reading-work.service';
import type { ClientStrategyDistillService } from '../strategy/client-strategy-distill.service';
import { pinUserScope } from '../auth/user-scope';
import { harnessServesTenant } from '../common/model-source';
import type { HarnessWork } from '../common/harness-work';
import {
  HARNESS_WORK_KINDS,
  WORK_TOKEN_MAX_CHARS,
  verifyWorkToken,
  type HarnessWorkKind,
  type WorkTokenPayload,
} from '../common/harness-work-token';
import { asStructuredContent } from './structured';

export interface HarnessWorkToolDeps {
  extraction?: ExtractionWorkService | undefined;
  resolution?: FactResolutionService | undefined;
  predicates?: PredicateSemanticsWorkService | undefined;
  dreams?: DreamsWorkService | undefined;
  /** Resolved lazily, per call (ScenesModule / BeliefsModule). */
  scenes?: (() => SceneSummaryWorkService | undefined) | undefined;
  beliefs?: (() => BeliefStatementWorkService | undefined) | undefined;
  media?: (() => MediaReadingWorkService | undefined) | undefined;
  /** #909: how a person feels, read from their words (AffectModule). */
  affect?: (() => AffectReadingWorkService | undefined) | undefined;
  /** #1059: a client agent's verified experiences into do/avoid strategies (StrategyModule). */
  experience?: (() => ClientStrategyDistillService | undefined) | undefined;
}

/**
 * Harness mode (#819): everything the server's own model did in the
 * background — reading documents into facts, judging same-entity and
 * competing-fact pairs, summarising scenes — handed to the connected
 * agent in batches, offered in that order (attributes, then facts: the
 * judges and summaries read them). Registered only when EXTRACTION_SOURCE=harness —
 * a server-mode tenant's tools/list does not pay for tools it never needs.
 * brain:write (the caller gates registration). Called from BOTH
 * McpService.buildServer and gated-catalogue.ts.
 */
export function registerHarnessWorkTools(p: {
  server: McpServer;
  companyId: string;
  deps: HarnessWorkToolDeps;
}): void {
  // Offered when this tenant's reading belongs to its agent: harness mode
  // (server-wide or the tenant's own) or a plan without platform models
  // (#945 phase 2). The catalogue (companyId '') always records them.
  if (p.companyId && !harnessServesTenant(p.companyId)) return;
  const { server, companyId, deps } = p;

  server.registerTool(
    'take_memory_work',
    {
      title: 'Take memory work',
      description:
        'Returns the next batch of work the memory left for a connected model, in this order: predicate_semantics (new attributes: one value at a time or several), media_reading (images to read: their text verbatim and what they show; the images follow as image blocks), extraction (stored documents to read into facts), fact_resolution (new facts beside the memory facts they resemble: same, replaces, contradicts or unrelated), entity_match (pairs of entities that may be one thing), fact_conflict (pairs of competing facts), fact_corroboration (pairs of facts that may state one thing twice), scene_summary (conversation scenes to summarise), safety_reading (a person’s own words read for a risk of suicide or self-harm), affect_reading (how a consenting person seemed to feel, from their own words), experience_distill (verified task records of a client agent to distill into do/avoid strategies), belief_statement (remembered states to phrase as a sentence). A batch holds the systemPrompt and userContent the server model would have been sent, the JSON schema of the reply, how many items it covers, and the signed work token its reply is submitted with, valid until expiresAt. Returns {work: null} when nothing is waiting.',
      inputSchema: {
        userId: z
          .string()
          .max(200)
          .optional()
          .describe("Per-user memory scope: only this user's memory. Omit for tenant-global"),
        kinds: z
          .array(z.enum(HARNESS_WORK_KINDS))
          .optional()
          .describe('Only these kinds; all by default'),
        maxItems: z.number().int().min(1).max(64).optional(),
      },
    },
    async (args) => {
      const userId = pinUserScope(args.userId);
      const kinds = args.kinds ?? [...HARNESS_WORK_KINDS];
      let work: HarnessWork | null = null;
      for (const kind of HARNESS_WORK_KINDS) {
        if (!kinds.includes(kind)) continue;
        work = await take(deps, kind, { companyId, userId, max: args.maxItems });
        if (work) break;
      }
      // Images travel as image blocks, not base64 inside the JSON.
      const images = work?.images ?? [];
      const out = { work: work ? { ...work, images: undefined } : null };
      return {
        content: [
          { type: 'text' as const, text: JSON.stringify(out) },
          ...images.map((img) => ({
            type: 'image' as const,
            data: img.data,
            mimeType: img.mimeType,
          })),
        ],
        structuredContent: asStructuredContent(out),
      };
    },
  );

  server.registerTool(
    'submit_memory_work',
    {
      title: 'Submit memory work',
      description:
        "Stores a model's JSON reply to a batch of memory work, with its work token. The server applies it with its own code: extraction replies are grounded against the text it handed out, resolved and committed; attribute classifications update the vocabulary; verdicts link identical entities or supersede the losing fact; scene summaries and belief sentences are validated and written; distilled strategies are merged into the ones they repeat or added; an image's reading is stored with the image and read into facts. An item whose evidence changed since it was handed out is skipped and counted stale, so a batch applied twice changes nothing the second time. Returns counts for the batch. A bad, expired or foreign token is refused.",
      inputSchema: {
        token: z.string().min(1).max(WORK_TOKEN_MAX_CHARS),
        result: z.record(z.string(), z.unknown()).describe('The reply object, matching the schema'),
      },
    },
    async (args) => {
      const payload = verifiedWorkToken(companyId, args.token);
      const out = await submit(deps, companyId, { payload, result: args.result });
      return {
        content: [{ type: 'text', text: JSON.stringify(out) }],
        structuredContent: asStructuredContent(out),
      };
    },
  );
}

async function take(
  deps: HarnessWorkToolDeps,
  kind: HarnessWorkKind,
  {
    companyId,
    ...opts
  }: { companyId: string; userId: string | undefined; max: number | undefined },
): Promise<HarnessWork | null> {
  switch (kind) {
    case 'extraction':
      return deps.extraction
        ? deps.extraction.take(companyId, { userId: opts.userId, maxDocs: opts.max })
        : null;
    case 'fact_resolution':
      return deps.resolution ? deps.resolution.take(companyId, opts) : null;
    case 'entity_match':
      return deps.dreams ? deps.dreams.takeEntityMatch(companyId, opts) : null;
    case 'fact_conflict':
      return deps.dreams ? deps.dreams.takeFactConflict(companyId, opts) : null;
    case 'fact_corroboration':
      return deps.dreams ? deps.dreams.takeFactCorroboration(companyId, opts) : null;
    case 'predicate_semantics':
      return deps.predicates ? deps.predicates.take(companyId, opts) : null;
    case 'media_reading': {
      const media = deps.media?.();
      return media ? media.take(companyId, opts) : null;
    }
    case 'scene_summary':
    case 'belief_statement':
    case 'affect_reading':
    case 'safety_reading':
      return takeLazy(deps, kind, { companyId, ...opts });
    case 'experience_distill': {
      const experience = deps.experience?.();
      return experience ? experience.take(companyId, opts) : null;
    }
  }
}

/** The kinds served by services resolved per call (AdminModule, AffectModule). */
function takeLazy(
  deps: HarnessWorkToolDeps,
  kind: 'scene_summary' | 'belief_statement' | 'affect_reading' | 'safety_reading',
  {
    companyId,
    ...opts
  }: { companyId: string; userId: string | undefined; max: number | undefined },
): Promise<HarnessWork | null> | null {
  if (kind === 'scene_summary') {
    const scenes = deps.scenes?.();
    return scenes ? scenes.take(companyId, opts) : null;
  }
  if (kind === 'belief_statement') {
    const beliefs = deps.beliefs?.();
    return beliefs ? beliefs.take(companyId, opts) : null;
  }
  const affect = deps.affect?.();
  if (!affect) return null;
  return kind === 'affect_reading'
    ? affect.take(companyId, opts)
    : affect.takeSafety(companyId, opts);
}

async function submit(
  deps: HarnessWorkToolDeps,
  companyId: string,
  { payload, result }: { payload: WorkTokenPayload; result: unknown },
): Promise<object> {
  switch (payload.t) {
    case 'extraction':
      return need(deps.extraction).submit(companyId, payload, result);
    case 'fact_resolution':
      return need(deps.resolution).submit(companyId, payload, result);
    case 'entity_match':
    case 'fact_conflict':
    case 'fact_corroboration':
      return need(deps.dreams).submit(companyId, payload, result);
    case 'predicate_semantics':
      return need(deps.predicates).submit(companyId, payload, result);
    case 'scene_summary':
      return need(deps.scenes?.()).submit(companyId, payload, result);
    case 'belief_statement':
      return need(deps.beliefs?.()).submit(companyId, payload, result);
    case 'media_reading':
      return need(deps.media?.()).submit(companyId, payload, result);
    case 'affect_reading':
    case 'safety_reading':
      return need(deps.affect?.()).submit(companyId, payload, result);
    case 'experience_distill':
      return need(deps.experience?.()).submit(companyId, payload, result);
  }
}

function need<T>(service: T | undefined): T {
  if (!service) throw new NotFoundException('this kind of memory work is not available here');
  return service;
}

/** The token's payload, or a 4xx. */
export function verifiedWorkToken(companyId: string, token: string): WorkTokenPayload {
  const verdict = verifyWorkToken(token);
  if (verdict.state === 'invalid') throw new BadRequestException('invalid work token');
  if (verdict.payload.c !== companyId) {
    throw new ForbiddenException('this work token belongs to another workspace');
  }
  if (verdict.state === 'expired') {
    throw new BadRequestException('work token expired; take the work again');
  }
  if (pinUserScope(verdict.payload.u) !== verdict.payload.u) {
    throw new ForbiddenException('this work token belongs to another user scope');
  }
  return verdict.payload;
}
