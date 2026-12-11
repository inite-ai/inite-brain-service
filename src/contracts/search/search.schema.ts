import { z } from 'zod';
import { ServerModelsNoticeSchema } from '../common/server-models-notice.schema';

/**
 * Wire contracts for the headline read — POST /v1/search.
 *
 * Request mirrors SearchDto (src/search/dto/search.dto.ts); response
 * mirrors SearchService.search's envelope and SearchHit
 * (src/search/search.types.ts). Compile-time parity (samples typed
 * against the DTO / service types) and runtime parity (the samples
 * parse, key-for-key) are pinned by test/contracts-search.unit-spec.ts,
 * so a field added on one side without the other fails loudly.
 *
 * The request object is STRICT because the global ValidationPipe runs
 * with `forbidNonWhitelisted: true` (src/main.ts) — an unknown body key
 * is a 400, not a silent strip.
 */

/**
 * Per-fact score provenance, on every REST hit (MCP search_knowledge
 * returns it only with detail: "full"). Deliberately NOT field-level contracted: `breakdown` is an
 * `explain`-mode DEBUG payload whose components track the retrieval
 * pipeline's internals (ScoreBreakdown, src/search/internals/types.ts)
 * and change with every scoring lever. Pinning it here would publish a
 * promise the engine never made.
 */
export const ScoreBreakdownSchema = z.record(z.string(), z.unknown());

export const SearchRequestSchema = z.strictObject({
  /** Free-text query. Capped at 8 KB (SearchService re-clamps server-side). */
  query: z.string().max(8_000),
  /** Page size, 1–100. */
  limit: z.number().min(1).max(100).optional(),
  entityTypes: z.array(z.string()).optional(),
  predicates: z.array(z.string()).optional(),
  /**
   * Restrict to facts owned by these entities. Short (`cuid_abc`) and
   * fully-qualified (`knowledge_entity:cuid_abc`) forms are both
   * accepted — multi-hop anchors later hops with this.
   */
  entityIds: z.array(z.string()).optional(),
  /** ISO-8601 world-time anchor (bitemporal slice). */
  asOf: z.string().optional(),
  /**
   * The caller's plan of the question (#1098): facets, the named period
   * (ISO bounds resolved against asOf) and the subject without the period
   * words. A malformed part is dropped. Absent → the read path guesses.
   */
  queryPlan: z
    .object({
      facets: z.array(z.string().max(500)).max(4).optional(),
      period: z.object({ from: z.string(), to: z.string() }).nullable().optional(),
      subject: z.string().max(500).optional(),
    })
    .optional(),
  /**
   * Per-user memory scope (migration 0055): results become
   * tenant-global PLUS this user's personal rows. Omitted =
   * tenant-global only (fail-closed).
   */
  userId: z.string().max(200).optional(),
  /** Floor on the raw stored `confidence` field. */
  minConfidence: z.number().min(0).max(1).optional(),
  includeContested: z.boolean().optional(),
  includeRetracted: z.boolean().optional(),
  /**
   * Revert to the audit shape — every active-status fact ever ingested,
   * including ones whose validity window has passed. Default search is
   * Datomic-style "actual now".
   */
  includeStale: z.boolean().optional(),
  /** `hybrid` (default) fuses vector + BM25; `vector` / `lexical` run one leg. */
  searchMode: z.enum(['vector', 'lexical', 'hybrid']).optional(),
  /** Floor applied AFTER decay + source-trust weighting (stricter than minConfidence). */
  confidenceFloor: z.number().min(0).max(1).optional(),
  /** Drop facts whose ingest path preserved no source trail. */
  requireProvenance: z.boolean().optional(),
  /** Response cap in tokens (cl100k_base), 50–50000. */
  tokenBudget: z.number().min(50).max(50_000).optional(),
  outputShape: z.enum(['full', 'compact', 'ids']).optional(),
  /** ISO 639-1 hint; drives the lang-filtered pass + cross-lingual backoff. */
  queryLang: z.string().optional(),
  /** Debug escape hatch: skip the language-aware pass entirely. */
  disableLangFilter: z.boolean().optional(),
});

/**
 * Truth discovery (#847): the probability that this value is the true one
 * among `claims` values contested for its slot at the same valid time,
 * learned from how reliable each source has proven. Present only on a
 * contested fact; a read-side estimate that never hides the rival.
 */
export const FactTruthSchema = z.object({
  posterior: z.number(),
  claims: z.number().int(),
});

export const SearchFactSchema = z.object({
  factId: z.string(),
  /** As written — the coinage the fact was stored under. */
  predicate: z.string(),
  /** The canon it was aliased onto (0083); identity is `predicateAlias ?? predicate`. Absent = its own canon. */
  predicateAlias: z.string().optional(),
  object: z.string(),
  /** The calendar day (YYYY-MM-DD) the value refers to, as resolved at write time (objectMeta.date). */
  date: z.string().optional(),
  confidence: z.number(),
  validFrom: z.string(),
  validUntil: z.string().optional(),
  /** When a temporary state is expected to be over (0166) — an expectation inferred at write time, not an end. */
  expectedUntil: z.string().optional(),
  status: z.string(),
  truth: FactTruthSchema.optional(),
  /** Write-time source key (trustSnapshot, 0044) — chase a citation to its claimer. */
  sourceKey: z.string().optional(),
  /** Event time of the fact's first grounding turn (DERIVER_MENTION_STAMP). */
  mentionedAt: z.string().optional(),
  /** One clause of encoding context — the situation the fact was learned in (V13). */
  scene: z.string().optional(),
  /** BM25 snippet with `<em>` around matched terms (SEARCH_HIGHLIGHT_ENABLED). */
  highlight: z.string().optional(),
  score: z.number(),
  breakdown: ScoreBreakdownSchema.optional(),
});

/** One 1-hop graph relation of the hit — evidence beside the facts. */
const SearchRelationSchema = z.object({
  kind: z.string(),
  peer: z.string(),
  peerType: z.string(),
  /** The peer entity's record id. */
  peerId: z.string().optional(),
  /** The knowledge_edge record behind the relation — what a citation of it names. */
  edgeId: z.string().optional(),
  /** 'out' = the hit's entity is the subject of the relation; 'in' = its object. */
  direction: z.enum(['out', 'in']).optional(),
  /** Valid time: when the relation began holding (absent = before anything recorded says). */
  validFrom: z.string().optional(),
  /** Valid time: when it stopped holding (absent = still holds). */
  validUntil: z.string().optional(),
});

export const SearchHitSchema = z.object({
  entityId: z.string(),
  entityType: z.string(),
  canonicalName: z.string(),
  externalRefs: z.record(z.string(), z.string()),
  /** The entity's 1-hop `knowledge_edge` rows, when any were fetched (up to 5). */
  relations: z.array(SearchRelationSchema).optional(),
  facts: z.array(SearchFactSchema),
  score: z.number(),
});

/**
 * One answer a SOURCE gave, at query time (W7, linked mode). It is not
 * memory: nothing was walked, catalogued or stored. What makes it
 * citable is `observationRef` — the content-free `tool_observation`
 * (0111) the call wrote, which a document made of these hits, and then
 * every fact derived from it, points back at.
 */
const LinkedHitSchema = z.object({
  externalId: z.string(),
  title: z.string(),
  originUri: z.string().optional(),
  snippet: z.string().optional(),
  score: z.number().optional(),
  modifiedAt: z.string().optional(),
});

const LinkedSourceResultSchema = z.object({
  connectionId: z.string(),
  connector: z.string(),
  /** `tool_observation:<id>` — pass it to `ingest_document` to keep the chain. */
  observationRef: z.string(),
  hits: z.array(LinkedHitSchema),
});
export type LinkedSourceResult = z.infer<typeof LinkedSourceResultSchema>;

export const SearchResponseSchema = z.object({
  results: z.array(SearchHitSchema),
  /**
   * Sources that were ASKED rather than remembered (SOURCE_LINKED).
   * Present only when a linked connection answered. These are not
   * ranked with `results` and never mixed into them: they are another
   * system's opinion, offered beside the brain's own, each anchored to
   * the call that produced it.
   */
  linked: z.array(LinkedSourceResultSchema).optional(),
  /**
   * Retrieval stages that were skipped on this request. Present only when
   * non-empty. `vector_leg`: the query could not be embedded (embedder
   * warming up or down) or the similarity query failed, so `results` is a
   * lexical-only ranking — complete for keyword matches, blind to semantic
   * ones. Retry later for the full ranking.
   */
  degraded: z.array(z.enum(['vector_leg'])).optional(),
  /**
   * Present when a degraded stage was refused by the server's model
   * provider for an account reason (billing, key, quota — #945): retrying
   * will not restore it; the caller's own key (BYOK) or harness mode will.
   */
  notice: ServerModelsNoticeSchema.optional(),
});
