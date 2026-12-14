import { Injectable, Optional } from '@nestjs/common';
import { SurrealService, queryRows } from '../db/surreal.service';
import { EmbedderService } from '../ai/embedder.service';
import { PredicateRegistryService } from '../ai/predicate-registry.service';
import { BrainScope } from '../auth/api-key.types';
import { userReadFence } from '../auth/user-scope';
import { CODE_MEMORY_PACK, codeMemoryKindOf } from '../ai/domain-packs';
import { makeRowPolicyFilter, type PolicyFilterableRow } from '../policy/row-filter';

export interface RecalledDecision {
  anchor: string;
  /** Other visible files carrying this exact rationale in the same source event. */
  otherAnchors?: string[];
  kind: string;
  text: string;
  score: number;
  validFrom: string;
}

/** A code-memory fact row as read by recall (extends the row-policy shape). */
interface RecallRow extends PolicyFilterableRow {
  object: unknown;
  validFrom?: string | Date | null;
  refs?: Record<string, string> | null;
  score?: unknown;
}

/**
 * Code-memory-aware semantic retrieval (Phase 3b, docs/roadmap/code-memory-domain.md).
 *
 * The general entity-centric search does NOT surface code anchors by NL topic —
 * their canonicalName is a path string, not natural language, so a topic query
 * returns nothing (verified in the Phase 3 eval). This service is the dedicated
 * retrieval leg: a direct cosine search over the `code_memory__*` facts' own
 * embeddings, returning the matching decisions/rationale/invariants/gotchas with
 * their code anchors. Answers "why do we do X?" across the codebase, vs `why`
 * which reads one known anchor.
 */
@Injectable()
export class CodeMemorySearchService {
  private readonly prefix = `${CODE_MEMORY_PACK.id}__`;

  constructor(
    private readonly surreal: SurrealService,
    private readonly embedder: EmbedderService,
    @Optional()
    private readonly predicateRegistry?: PredicateRegistryService,
  ) {}

  async recall(opts: {
    companyId: string;
    query: string;
    limit?: number;
    scopes: BrainScope[];
    /** Per-user scope: tenant-global decisions plus this user's own; omitted → tenant-global only. */
    userId?: string | undefined;
  }): Promise<RecalledDecision[]> {
    const q = (opts.query ?? '').trim();
    if (!q) return [];
    const limit = Math.min(Math.max(opts.limit ?? 10, 1), 50);
    const embedding = await this.embedder.embed(q);
    // The read fence every entity surface applies (profile, timeline,
    // why): without it a personal decision was recalled tenant-wide.
    const fence = userReadFence(opts.userId);

    return this.surreal.withScopedCompany(opts.companyId, opts.scopes, async (db) => {
      // retractedAt IS NONE + the bitemporal validity window mirror
      // /v1/search's default-now filters (search/internals/where-builder.ts):
      // without them an invalidated anchor's facts (retractedAt set but
      // status left 'active' by older writes) and future-dated decisions
      // would surface in recall while every other read path hides them.
      const rows = await queryRows<RecallRow>(
        db,
        `SELECT
             id,
             predicate,
             object,
             validFrom,
             source,
             trustSnapshot,
             corroboration,
             entityId.externalRefs AS refs,
             vector::similarity::cosine(embedding, $embedding) AS score
           FROM knowledge_fact
           WHERE predicate >= $prefix AND predicate < $prefixEnd
             AND status = 'active'
             AND retractedAt IS NONE
             AND embedding != NONE AND array::len(embedding) = array::len($embedding)
             AND validFrom <= time::now()
             AND (validUntil IS NONE OR validUntil > time::now())
             AND ${fence.clause}
           ORDER BY score DESC, id ASC
           LIMIT $limit`,
        {
          embedding,
          // Half-open range instead of string::starts_with: a
          // function-wrapped predicate can't use fact_predicate_idx,
          // so every recall was a full scan computing cosine per row.
          // U+FFFF upper-bounds the prefix range.
          prefix: this.prefix,
          prefixEnd: `${this.prefix}￿`,
          // One import can write the same explanation on dozens of files.
          // Bound the candidate window even for a very large change.
          limit: Math.min(200, Math.max(64, limit * 5)),
          ...fence.params,
        },
      );
      // Scope + ABAC row gate — code_memory__* predicates are
      // piiClass none today, but per-key source rules (e.g. deny a
      // recorder) must still apply here like on every read surface.
      const rowPolicy = makeRowPolicyFilter({
        callerScopes: opts.scopes,
        surface: 'recall_decisions',
        policyLookup: await this.predicateRegistry?.rowPolicyLookup(opts.companyId),
      });
      const visible = rows.filter((r) => rowPolicy.filter(r));
      rowPolicy.finish();
      return distinctDecisions(visible, limit);
    });
  }
}

/** Pull the original code-anchor string out of an entity's externalRefs map
 *  (the value under the `code__…` key the ingest side wrote). */
function anchorOf(refs: Record<string, string> | undefined | null): string {
  if (!refs) return '';
  for (const [k, v] of Object.entries(refs)) {
    if (k.startsWith('code__')) return String(v);
  }
  return '';
}

/** Group only after the user and policy checks. Never expose a hidden file
 * through another file's provenance. A matching sentence alone is not an event. */
function distinctDecisions(rows: RecallRow[], limit: number): RecalledDecision[] {
  const result: RecalledDecision[] = [];
  const groups = new Map<string, RecalledDecision>();
  for (const r of rows) {
    const anchor = anchorOf(r.refs);
    const kind = codeMemoryKindOf(String(r.predicate));
    const text = String(r.object);
    const validFrom = r.validFrom ? new Date(r.validFrom).toISOString() : '';
    const source = r.source as { recorder?: unknown; eventId?: unknown; vertical?: unknown } | null;
    const key =
      kind === 'because' &&
      validFrom &&
      anchor &&
      typeof source?.eventId === 'string' &&
      source.eventId &&
      typeof source.recorder === 'string' &&
      source.recorder
        ? JSON.stringify([source.vertical, source.recorder, source.eventId, validFrom, text])
        : null;
    const existing = key ? groups.get(key) : undefined;
    if (existing) {
      if (existing.anchor !== anchor && !existing.otherAnchors?.includes(anchor)) {
        (existing.otherAnchors ??= []).push(anchor);
      }
      continue;
    }
    if (result.length >= limit) continue;
    const decision = {
      anchor,
      kind,
      text,
      validFrom,
      score: typeof r.score === 'number' ? r.score : 0,
    };
    result.push(decision);
    if (key) groups.set(key, decision);
  }
  return result;
}
