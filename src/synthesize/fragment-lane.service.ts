import { Injectable, Logger } from '@nestjs/common';
import { StringRecordId } from 'surrealdb';
import { SurrealService } from '../db/surreal.service';
import { EmbedderService } from '../ai/embedder.service';
import { mediaPiiGate } from '../common/media-pii';
import { capabilityForModality } from '../common/evidence-taxonomy';
import { hasCurrentModalityConsent, type ModalityConsentRow } from '../ai/domain-packs';
import { fragmentStamp, fragmentVisible, type EvidenceCaller } from './evidence-visibility';
import { rrfFuse } from './segment-lane.service';
import type { CitableFragment } from './fragment-citations';
import type { ZoomCandidate } from './fragment-zoom';

/** Fragment lines per prompt (design constant, MM-zoom PR2 —
 *  deliberately NOT an env knob until the lane is measured). */
const FRAGMENT_LANE_TOP_K = 4;
/** Rendered excerpt cap per line (the 600-char line-cap idiom). */
const FRAGMENT_EXCERPT_MAX_CHARS = 600;

/** derived_representation row + the joined fragment/asset columns. */
interface FragmentReprRow {
  id: unknown;
  content?: unknown;
  kind?: unknown;
  fragmentId?: unknown;
  assetId?: unknown;
  modality?: unknown;
  occurredAt?: Date | string;
  score?: number;
  /** Fence columns re-checked in JS (fragmentVisible) — see rowFences. */
  piiClasses?: unknown;
  assetUserId?: unknown;
  assetAvailability?: unknown;
  /** The parent asset's quarantine state — the fragment's lifecycle stamp. */
  quarantineStatus?: unknown;
}

/** The lane's output: rendered lines + the rendered-set citation fence. */
export interface FragmentLaneResult {
  /** One line per fragment, chronological, `[capability:<kind>]`-tagged
   *  (the VerifyRequest.capabilityEvidenceLines contract). */
  lines: string[];
  /**
   * fragmentId → rendered-fragment info for resolveFragmentCitations —
   * EXACTLY the fragments rendered into `lines` (the l3-citations
   * turnsById fence). Empty when `withIds` was false (citations flag
   * off: no headers rendered, nothing citable).
   */
  byId: Map<string, CitableFragment>;
  /**
   * Zoom affordances for EXACTLY the fragments rendered into `lines`
   * (FOVEA_FRAGMENT_ZOOM, MM-zoom PR3) — which derived_representation
   * row each line excerpted and whether the 600-char cap truncated it.
   * Pure bookkeeping over rows already in memory: populated
   * unconditionally (no IO, no rendered-byte change); consumed only by
   * the flag-gated zoom step.
   */
  zoom: ZoomCandidate[];
}

const EMPTY_RESULT: FragmentLaneResult = { lines: [], byId: new Map(), zoom: [] };

/** Minimal query surface of the scoped connection the legs share. */
interface LaneDb {
  query: <T>(sql: string, params?: Record<string, unknown>) => Promise<T>;
}

/** The row fences + fetch size both retrieval legs compose. */
interface LegArgs {
  k: number;
  piiGate: string;
  userFence: { clause: string; params: Record<string, string> };
}

/** Fences 1/2/3/5 compose in the WHERE, in the design order. */
function reprWhere(leg: LegArgs): string {
  return `subjectKind = 'fragment'
            ${leg.userFence.clause}
            ${leg.piiGate}
            AND subjectId.assetId.availability != 'gone'`;
}

/** The last four columns are not rendered: they carry fences 2/3/5 into
 *  the JS re-check (fragmentVisible) and the lifecycle stamp into the
 *  retrieval snapshot the answer cache compares against. */
const REPR_SELECT = `id, content, kind,
                subjectId AS fragmentId,
                subjectId.assetId AS assetId,
                subjectId.assetId.modality AS modality,
                subjectId.assetId.occurredAt AS occurredAt,
                subjectId.piiClasses AS piiClasses,
                subjectId.assetId.userId AS assetUserId,
                subjectId.assetId.availability AS assetAvailability,
                subjectId.assetId.quarantineStatus AS quarantineStatus`;

/**
 * Fragment retrieval lane (MM-zoom PR2, profile.fragmentLane /
 * RETRIEVAL_FRAGMENT_LANE) — the Evidence Plane's first serving surface.
 *
 * Retrieves derived_representation rows (captions / OCR / ASR / text
 * renders of 0109 media observations) on their own dense+BM25 merit —
 * the segment-lane shape: two legs fused by reciprocal rank — and
 * renders them as a media-evidence prompt section. The dense leg is a
 * brute cosine over derived_representation.embedding, which is
 * WRITE-DEAD in v1 (no producer fills it — 0109 header), so it degrades
 * to empty by construction until a producer exists; the lexical leg
 * rides the 0124 lowercase FULLTEXT index.
 *
 * FENCE ORDER (the PR2 design contract, composed per read):
 *   1. tenant          — SurrealService.withCompany scoping;
 *   2. asset-join user fence — fragment→asset ownership: an unscoped
 *      read serves tenant-global assets only; a scoped read adds the
 *      caller's own. Assets are SINGLE-OWNER rows (0109 userId, no
 *      member set), so the 0055 gate applies and the 0117 per-member
 *      variant (segmentUserGate — built for multi-user windows) has
 *      nothing extra to close here;
 *   3. media PII       — mediaPiiGate on the FRAGMENT's piiClasses,
 *      fail-closed: unclassified (NONE) rows are blocked; only the
 *      affirmatively-clean [] or brain:read_media opens a row;
 *   4. 0112 modality consent — tenant-level: consent absent or stale
 *      (hasCurrentModalityConsent) ⇒ the lane is EMPTY. Checked before
 *      the row read as an optimization (it is a lane-level AND — early
 *      execution cannot change the result, only skip wasted work);
 *   5. availability    — 'gone' tombstones (bytes erased) never serve;
 *   6. any error degrades to an empty section, never fails the answer.
 *
 * Same contracts as the sibling lanes: activation comes from the
 * resolved RetrievalProfile via the caller; the citation-header switch
 * (`withIds` — EVIDENCE_FRAGMENT_CITATIONS) arrives resolved from the
 * caller too, so this service reads no env.
 */
@Injectable()
export class FragmentLaneService {
  private readonly logger = new Logger(FragmentLaneService.name);

  constructor(
    private readonly surreal: SurrealService,
    private readonly embedder: EmbedderService,
  ) {}

  async fragmentLines(opts: {
    companyId: string;
    query: string;
    callerScopes: string[];
    /** Scope key of the asking end-user; omitted → tenant-global only. */
    userId?: string | undefined;
    /** Render `[evidence_fragment:...]` headers + populate the citation
     *  fence map (EVIDENCE_FRAGMENT_CITATIONS, resolved by the caller). */
    withIds: boolean;
  }): Promise<FragmentLaneResult> {
    const fetchK = Math.max(FRAGMENT_LANE_TOP_K * 3, 12);
    const { piiGate, userFence } = this.rowFences(opts.callerScopes, opts.userId);
    try {
      // ONE scoped connection per answer for the consent read and both
      // legs (they were two acquires), and the legs run concurrently: the
      // BM25 leg no longer waits for the query embedding or the dense
      // read. Same SQL, same params, same fuse order (dense, bm25), so the
      // same lines. The consent read stays uncached and first: a cache
      // would let a just-revoked consent keep serving derived media text
      // for a TTL (and longer on other replicas), and an unconsented
      // tenant still issues no retrieval query and no embedding.
      const fused = await this.surreal.withCompany(opts.companyId, async (db) => {
        // Fence 4 (0112): tenant-level consent — absent/stale ⇒ EMPTY.
        const [consentRows] = await db.query<[ModalityConsentRow[]]>(
          // ACTIVE installs only: uninstall keeps the row (status =
          // 'removed') with its manifest and accepted-modality checksum,
          // so a removed pack must not go on consenting to derived text.
          `SELECT manifest, acceptedModalities, acceptedModalitiesChecksum FROM domain_pack
            WHERE status = 'active'`,
        );
        if (!hasCurrentModalityConsent(consentRows ?? [])) return [];
        const [dense, bm25] = await Promise.all([
          this.denseLeg(db, opts.query, { k: fetchK, piiGate, userFence }),
          this.bm25Leg(db, opts.query, { k: fetchK, piiGate, userFence }),
        ]);
        return rrfFuse([dense, bm25]);
      });
      if (fused.length === 0) return EMPTY_RESULT;
      return this.render(fused, opts.withIds, {
        callerScopes: opts.callerScopes,
        userId: opts.userId,
      });
    } catch (e) {
      // Fence 6: degrade to an empty section, never fail the answer.
      this.logger.warn(
        `fragment lane failed (companyId=${opts.companyId}): ${(e as Error).message}`,
      );
      return EMPTY_RESULT;
    }
  }

  /** Dense leg: brute cosine over derived_representation.embedding. Its
   *  own degrade: an embedder failure must not kill the lexical leg. */
  private async denseLeg(db: LaneDb, query: string, leg: LegArgs): Promise<FragmentReprRow[]> {
    let queryVector: number[] | null = null;
    try {
      queryVector = await this.embedder.embed(query);
    } catch (e) {
      this.logger.warn(`fragment lane dense leg unavailable: ${(e as Error).message}`);
    }
    if (!queryVector) return [];
    const [dense] = await db.query<[FragmentReprRow[]]>(
      `SELECT ${REPR_SELECT},
                    vector::similarity::cosine(embedding, $q) AS score
               FROM derived_representation
              WHERE embedding != NONE AND array::len(embedding) = array::len($q) AND ${reprWhere(leg)}
              ORDER BY score DESC
              LIMIT $k`,
      { q: queryVector, k: leg.k, ...leg.userFence.params },
    );
    return dense ?? [];
  }

  /** Lexical leg over the 0124 lowercase FULLTEXT index. */
  private async bm25Leg(db: LaneDb, query: string, leg: LegArgs): Promise<FragmentReprRow[]> {
    const [bm25] = await db.query<[FragmentReprRow[]]>(
      `SELECT ${REPR_SELECT}, search::score(1) AS score
               FROM derived_representation
              WHERE content @1@ $q AND ${reprWhere(leg)}
              ORDER BY score DESC
              LIMIT $k`,
      { q: query, k: leg.k, ...leg.userFence.params },
    );
    return bm25 ?? [];
  }

  /**
   * One line per FRAGMENT (a fragment with several representations —
   * caption + OCR — keeps its best-fused row), chronological, capped at
   * FRAGMENT_LANE_TOP_K. Line shape:
   *   `[capability:<kind>] [<fragmentId>] (<modality> <reprKind>, <day>) <excerpt>`
   * with the `[<fragmentId>]` header only under `withIds` (the L3
   * episode-header idiom — flag off renders byte-identical lines with
   * no citable surface). The capability tag leads every line — the
   * VerifyRequest.capabilityEvidenceLines contract. Each kept row also
   * records its ZoomCandidate (which repr row the excerpt came from +
   * whether the cap truncated it) — bookkeeping only, no byte change.
   *
   * The fence stack is re-applied here in JS (fragmentVisible, the
   * scene/belief lanes' re-check idiom): an out-of-contract row the WHERE
   * let through never renders, and — load-bearing — the answer cache runs
   * the SAME predicate on every cached serve, so the caller who reads a
   * cached media line is one who would have been served it fresh.
   */
  private render(
    fused: FragmentReprRow[],
    withIds: boolean,
    caller: EvidenceCaller,
  ): FragmentLaneResult {
    const byFragment = new Map<string, FragmentReprRow>();
    for (const row of fused) {
      // mediaConsent: fence 4 already passed lane-level above (EMPTY_RESULT
      // otherwise), so it is settled for every row of this read.
      if (!fragmentVisible(row, caller, { mediaConsent: true })) continue;
      const fragmentId = row.fragmentId === undefined ? '' : String(row.fragmentId);
      const content = typeof row.content === 'string' ? row.content : '';
      if (!fragmentId || !content.trim()) continue;
      if (!byFragment.has(fragmentId)) byFragment.set(fragmentId, row);
      if (byFragment.size >= FRAGMENT_LANE_TOP_K) break;
    }
    const kept = [...byFragment.entries()].sort(
      ([, a], [, b]) => toMs(a.occurredAt) - toMs(b.occurredAt),
    );
    const lines: string[] = [];
    const byId = new Map<string, CitableFragment>();
    const zoom: ZoomCandidate[] = [];
    for (const [fragmentId, row] of kept) {
      const modality = String(row.modality ?? 'unknown');
      const capability = capabilityForModality(modality);
      const content = String(row.content);
      const excerpt = content.slice(0, FRAGMENT_EXCERPT_MAX_CHARS);
      const day = isoDay(row.occurredAt);
      const linePrefix =
        `[capability:${capability}] ` +
        (withIds ? `[${fragmentId}] ` : '') +
        `(${modality} ${String(row.kind ?? 'text')}${day ? `, ${day}` : ''}) `;
      zoom.push({
        fragmentId,
        reprId: String(row.id ?? ''),
        lineIndex: lines.length,
        linePrefix,
        truncated: content.length > FRAGMENT_EXCERPT_MAX_CHARS,
      });
      lines.push(linePrefix + excerpt);
      if (withIds) {
        byId.set(fragmentId, {
          fragmentId,
          assetId: String(row.assetId ?? ''),
          capability,
          excerpt,
          ...(day ? { occurredAt: isoInstant(row.occurredAt) } : {}),
          stamp: fragmentStamp(row),
        });
      }
    }
    return { lines, byId, zoom };
  }

  /**
   * Fuller derived TEXT for the given derived_representation rows — the
   * FOVEA_FRAGMENT_ZOOM read (MM-zoom PR3). Re-applies the lane's OWN
   * fence stack per read (defense in depth — the rows passed it seconds
   * ago in the same request, but rows can change): tenant (withCompany),
   * 0112 modality consent, asset-join user fence, media PII, and
   * availability. Content is capped at `maxChars` per row. DERIVED TEXT
   * ONLY: this reads derived_representation.content — original media
   * bytes stay exclusively behind the raw-read gateway
   * (EVIDENCE_RAW_READ_ENABLED, EvidenceReadService). Errors PROPAGATE:
   * the zoom runner (fragment-zoom.ts) owns the fail-safe-to-static
   * catch and the 'error' outcome count.
   */
  async fullerTexts(opts: {
    companyId: string;
    reprIds: string[];
    maxChars: number;
    callerScopes: string[];
    userId?: string | undefined;
  }): Promise<Map<string, string>> {
    if (opts.reprIds.length === 0) return new Map();
    const { piiGate, userFence } = this.rowFences(opts.callerScopes, opts.userId);
    const rows = await this.surreal.withCompany(opts.companyId, async (db) => {
      const [consentRows] = await db.query<[ModalityConsentRow[]]>(
        // ACTIVE installs only — same fence as fragmentLines above.
        `SELECT manifest, acceptedModalities, acceptedModalitiesChecksum FROM domain_pack
          WHERE status = 'active'`,
      );
      if (!hasCurrentModalityConsent(consentRows ?? [])) return [];
      const [reprRows] = await db.query<[Array<{ id?: unknown; content?: unknown }>]>(
        `SELECT id, content FROM derived_representation
            WHERE id INSIDE $ids AND subjectKind = 'fragment'
            ${userFence.clause}
            ${piiGate}
            AND subjectId.assetId.availability != 'gone'`,
        { ids: opts.reprIds.map((id) => new StringRecordId(id)), ...userFence.params },
      );
      return reprRows ?? [];
    });
    const out = new Map<string, string>();
    for (const row of rows) {
      if (typeof row.content !== 'string') continue;
      out.set(String(row.id ?? ''), row.content.slice(0, opts.maxChars));
    }
    return out;
  }

  /** The lane's row-level fences (2: asset-join user fence, 3: media
   *  PII), shared verbatim by the retrieval read and the zoom read. */
  private rowFences(
    callerScopes: string[],
    userId: string | undefined,
  ): {
    piiGate: string;
    userFence: { clause: string; params: Record<string, string> };
  } {
    // Fence 3: the fragment's own piiClasses, through the record link.
    const piiGate = mediaPiiGate(callerScopes, 'subjectId.piiClasses');
    // Fence 2: asset-join user fence (single-owner 0055 gate — see class doc).
    const userFence =
      userId === undefined
        ? { clause: 'AND subjectId.assetId.userId IS NONE', params: {} }
        : {
            clause:
              'AND (subjectId.assetId.userId IS NONE OR subjectId.assetId.userId = $scopeUserId)',
            params: { scopeUserId: userId },
          };
    return { piiGate, userFence };
  }
}

function toMs(v: Date | string | undefined): number {
  if (v === undefined) return 0;
  const t = v instanceof Date ? v.getTime() : Date.parse(String(v));
  return Number.isNaN(t) ? 0 : t;
}

function isoDay(v: Date | string | undefined): string {
  if (v === undefined) return '';
  const ms = toMs(v);
  return ms === 0 ? '' : new Date(ms).toISOString().slice(0, 10);
}

function isoInstant(v: Date | string | undefined): string {
  return new Date(toMs(v)).toISOString();
}
