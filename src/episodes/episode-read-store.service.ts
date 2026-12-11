import { Injectable } from '@nestjs/common';
import { StringRecordId } from 'surrealdb';
import { SurrealService } from '../db/surreal.service';
import { scopeFenceSql } from '../auth/scope-visibility';
import { GENERAL_INDEXER_ID } from '../indexers/candidate.types';
import { idTailOf } from '../common/record-ref';
import { runFence } from '../auth/run-scope';

/**
 * Read port over the L0 episode substrate (raw-substrate driver v1,
 * docs/roadmap/raw-substrate-driver-2026-08.md, surface 2).
 *
 * Every internal reader goes through this service instead of issuing
 * its own `FROM episode` — the episode schema stops being load-bearing
 * across five files, the PII fence has ONE implementation, and the
 * storage engine becomes swappable in principle. The write side stays
 * in ingest's EpisodeStoreService (capture policy — redaction,
 * language detection — is ingest's concern, not storage's).
 *
 * Connection semantics: methods accept an optional `db` handle so
 * callers already inside a withCompany closure keep their connection
 * (the deriver/composer loops, multi-query lane reads); without one,
 * the method opens its own scoped connection.
 */

/** Minimal query surface of a scoped Surreal connection. */
export interface EpisodeDb {
  query: <T>(sql: string, params?: Record<string, unknown>) => Promise<T>;
}

export interface EpisodeTurnRow {
  id: unknown;
  speaker?: string;
  text: string;
  occurredAt: Date | string;
  piiClass?: string[];
  userId?: string;
  /** The turn's scope tags — derivers fold its trust circle into what they build. */
  scope?: string[];
}

export interface EpisodeQuoteRow {
  /** Present on byIds/windowAround reads (dedupe key); absent on BM25. */
  id?: unknown;
  /** Present on byIds/windowAround reads (window-expansion anchor). */
  conversationId?: string;
  speaker?: string;
  text: string;
  occurredAt: Date | string;
  /** The two fence columns, projected so a reader can re-check the SQL
   *  gates in JS (episodeVisible). Present on the BM25 search read. */
  piiClass?: unknown;
  userId?: unknown;
}

/** Full row shape served by the public episodes API. */
export interface EpisodePageRow {
  id: unknown;
  kind: string;
  conversationId?: string;
  messageId: string;
  speaker?: string;
  addressee?: string;
  text: string;
  piiClass?: string[];
  occurredAt: Date | string;
  recordedAt: Date | string;
  lang?: string;
  source: Record<string, unknown>;
}

/** Hard bound on a single conversation read (mirrors the historical cap). */
const CONVERSATION_TURNS_CAP = 5000;

@Injectable()
export class EpisodeReadStoreService {
  constructor(private readonly surreal: SurrealService) {}

  /** The one PII-fence implementation for episode reads. */
  private piiGate(includePii: boolean): string {
    return includePii ? '' : 'AND piiClass IS NONE';
  }

  /**
   * The one user-scope fence for episode reads (audit W1, finding #14).
   * Mirrors the fact read path (search/internals/where-builder.ts) and is
   * FAIL-CLOSED for exactly the same reason: no userId on the request →
   * tenant-global turns only; with one → global + that user's, never
   * anyone else's. Migration 0055's scope was previously bypassed by
   * every L0 surface, so personal verbatim leaked to any brain:read key.
   */
  private userGate(userId: string | undefined): string {
    return userId ? 'AND (userId IS NONE OR userId = $scopeUserId)' : 'AND userId IS NONE';
  }

  /** Param bag companion to userGate (empty when unscoped). */
  private userParams(userId: string | undefined): Record<string, unknown> {
    return userId ? { scopeUserId: userId } : {};
  }

  /**
   * G6 scope-tag fence (SCOPE_TAGS_ENABLED, default on). An ADDED
   * AND-condition mirroring userGate against the `scope` column, or an
   * empty fragment when the flag is off (userGate stays the sole
   * enforcement). Defense-in-depth — composed with AND, never replacing
   * userGate, so it can only narrow, never open. See scope-visibility.ts.
   */
  private scopeGate(userId: string | undefined): {
    clause: string;
    params: Record<string, unknown>;
  } {
    return scopeFenceSql(userId);
  }

  private async run<T>(
    companyId: string,
    db: EpisodeDb | undefined,
    fn: (db: EpisodeDb) => Promise<T>,
  ): Promise<T> {
    if (db) return fn(db);
    return this.surreal.withCompany(companyId, (scoped) => fn(scoped as unknown as EpisodeDb));
  }

  /** Conversations present in the substrate, with turn counts. */
  async conversationCounts(db: EpisodeDb): Promise<Array<{ conversationId: string; n: number }>> {
    const [rows] = await db.query<[Array<{ conversationId?: string; n: number }>]>(
      `SELECT conversationId, count() AS n FROM episode
        WHERE conversationId IS NOT NONE ${runFence().clause}
        GROUP BY conversationId`,
    );
    return (rows ?? [])
      .filter((r) => r.conversationId !== undefined)
      .map((r) => ({ conversationId: String(r.conversationId), n: r.n }));
  }

  /**
   * All turns of one conversation, chronological, bounded. UNFENCED —
   * the internal derivation reads (window deriver / segment composer)
   * run tenant-wide over the full substrate and MUST see user-scoped
   * and PII turns to derive facts for every user; applying the read
   * fences here would silently drop those turns from derivation. The
   * PII/user-fenced whole-session read for the synthesis read path is
   * `conversationTurns()` below (G2 L3 escalation lane).
   *
   * Durable turns only (#1043): derivation (windows, segments, scenes)
   * never reads a run's scratch, or it would launder it into durable rows.
   */
  async conversationTurnsRaw(db: EpisodeDb, conversationId: string): Promise<EpisodeTurnRow[]> {
    const [rows] = await db.query<[EpisodeTurnRow[]]>(
      `SELECT id, speaker, text, occurredAt, piiClass, userId, scope FROM episode
        WHERE conversationId = $conv ${runFence().clause}
        ORDER BY occurredAt ASC LIMIT ${CONVERSATION_TURNS_CAP}`,
      { conv: conversationId },
    );
    return rows ?? [];
  }

  /**
   * G2 L3 escalation: ALL turns of ONE conversation, chronological,
   * PII- and user-fenced with the SAME gates `windowAround` uses, and
   * bounded by a turn cap. Where `windowAround` reads a bounded span
   * around an anchor moment, this is the whole-session variant the
   * full-raw-context escalation lifts when the extracted facts failed
   * to ground an answer. A conversation the fences hide returns only
   * the turns the caller may see (fail-closed, exactly like the fact
   * read path).
   */
  async conversationTurns(opts: {
    companyId: string;
    conversationId: string;
    includePii: boolean;
    /** Scope key of the asking end-user; omitted → tenant-global only. */
    userId?: string;
    db?: EpisodeDb;
    /** Turn cap for this read; clamped to the hard CONVERSATION_TURNS_CAP. */
    cap?: number;
  }): Promise<EpisodeTurnRow[]> {
    const cap =
      opts.cap && opts.cap > 0
        ? Math.min(Math.floor(opts.cap), CONVERSATION_TURNS_CAP)
        : CONVERSATION_TURNS_CAP;
    return this.run(opts.companyId, opts.db, async (db) => {
      const scope = this.scopeGate(opts.userId);
      const gates = `${this.piiGate(opts.includePii)} ${this.userGate(opts.userId)} ${scope.clause}`;
      const [rows] = await db.query<[EpisodeTurnRow[]]>(
        `SELECT id, speaker, text, occurredAt, piiClass, userId FROM episode
          WHERE conversationId = $conv ${gates}
          ORDER BY occurredAt ASC, id ASC LIMIT ${cap}`,
        {
          conv: opts.conversationId,
          ...this.userParams(opts.userId),
          ...scope.params,
        },
      );
      return rows ?? [];
    });
  }

  /** BM25 top-k over verbatim turns, best-score first, PII-fenced. */
  async searchText(opts: {
    companyId: string;
    query: string;
    limit: number;
    includePii: boolean;
    /** Scope key of the asking end-user; omitted → tenant-global only. */
    userId?: string;
    /**
     * Multiworld §10 role filter (assistant verbatim lane): keep only
     * turns whose speaker ENDS WITH this suffix, case-insensitive.
     * Suffix, not equality — eval harness speakers are
     * `<convSlug>__<role>` while production tenants stamp bare roles.
     */
    speakerSuffix?: string;
    /**
     * The lexical leg over `text`, composed by the caller (synthesize's
     * lex-leg.ts; this layer imports nothing above it). Omitted, the
     * matches operator is fed the whole query — AND over its tokens, so
     * a question matches only a turn containing every word of it; a
     * caller that must FIND the turn (an L3 anchor) passes the
     * recall-first disjunction.
     */
    lex?: { where: string; score: string; params: Record<string, string>; prelude?: string };
    /**
     * The question's point in time: no turn after it. A question asked
     * "as of March" must not be answered from April's conversation; the
     * fact legs already honour asOf, the verbatim lanes did not.
     */
    asOf?: Date | undefined;
    db?: EpisodeDb;
  }): Promise<Array<EpisodeQuoteRow & { score?: number }>> {
    const asOfGate = opts.asOf ? 'AND occurredAt <= $asOf' : '';
    const speakerGate = opts.speakerSuffix
      ? 'AND string::ends_with(string::lowercase(speaker), $speakerSuffix)'
      : '';
    const speakerParams = opts.speakerSuffix
      ? { speakerSuffix: opts.speakerSuffix.toLowerCase() }
      : {};
    const lex = opts.lex ?? {
      where: 'text @1@ $q',
      score: 'search::score(1)',
      params: { q: opts.query },
    };
    return this.run(opts.companyId, opts.db, async (db) => {
      const scope = this.scopeGate(opts.userId);
      // A stemmed leg runs its LETs first; the SELECT is the last result.
      const results = await db.query<unknown[]>(
        `${lex.prelude ?? ''}
         SELECT id, conversationId, speaker, text, occurredAt, piiClass, userId,
                ${lex.score} AS score
           FROM episode
          WHERE ${lex.where} ${this.piiGate(opts.includePii)} ${this.userGate(opts.userId)} ${scope.clause} ${speakerGate} ${asOfGate}
          ORDER BY score DESC
          LIMIT $k`,
        {
          ...lex.params,
          k: opts.limit,
          ...(opts.asOf ? { asOf: opts.asOf } : {}),
          ...this.userParams(opts.userId),
          ...scope.params,
          ...speakerParams,
        },
      );
      return (results.at(-1) as Array<EpisodeQuoteRow & { score?: number }> | undefined) ?? [];
    });
  }

  /**
   * L3 anchor independence (temporal aux source): the conversations
   * ACTIVE in an absolute [from, to) period, densest first — one
   * GROUP BY over the substrate with EXACTLY the same PII/user/scope
   * gate composition as the sibling reads (a conversation the fences
   * hide contributes no visible turns, so it ranks by — and may vanish
   * on — only what the caller may see). `atMs` is the earliest visible
   * turn's event time (the window center for the degrade path).
   */
  async conversationsInRange(opts: {
    companyId: string;
    fromIso: string;
    toIso: string;
    limit: number;
    includePii: boolean;
    /** Scope key of the asking end-user; omitted → tenant-global only. */
    userId?: string | undefined;
    db?: EpisodeDb | undefined;
  }): Promise<Array<{ conversationId: string; atMs: number | undefined; turns: number }>> {
    return this.run(opts.companyId, opts.db, async (db) => {
      const scope = this.scopeGate(opts.userId);
      const gates = `${this.piiGate(opts.includePii)} ${this.userGate(opts.userId)} ${scope.clause}`;
      const [rows] = await db.query<
        [Array<{ conversationId?: string; turns: number; firstAt?: Date | string }>]
      >(
        `SELECT conversationId, count() AS turns, time::min(occurredAt) AS firstAt FROM episode
          WHERE occurredAt >= $from AND occurredAt < $to
            AND conversationId IS NOT NONE ${gates}
          GROUP BY conversationId
          ORDER BY turns DESC
          LIMIT $k`,
        {
          from: new Date(opts.fromIso),
          to: new Date(opts.toIso),
          k: opts.limit,
          ...this.userParams(opts.userId),
          ...scope.params,
        },
      );
      return (rows ?? [])
        .filter((r) => r.conversationId !== undefined)
        .map((r) => ({
          conversationId: String(r.conversationId),
          atMs: toEpochMs(r.firstAt),
          turns: r.turns,
        }));
    });
  }

  /**
   * The turns remembered but not yet READ — those of documents whose
   * generalist extraction is still waiting (documents/extraction-batch):
   * a mention's own turn (the episode its document header names) and a
   * posted document's turns (conversation `document:<id>`). Newest first,
   * under the same PII / user / team fences as every other read here. The
   * working memory of both the transcript lane and the L3 raw path.
   */
  async pendingTurns(opts: {
    companyId: string;
    limit: number;
    includePii: boolean;
    /** Scope key of the asking end-user; omitted → tenant-global only. */
    userId?: string | undefined;
    db?: EpisodeDb | undefined;
  }): Promise<EpisodeQuoteRow[]> {
    return this.run(opts.companyId, opts.db, async (db) => {
      // The asker's own waiting documents and the tenant's, newest first:
      // a backlog of other scopes (a source import) must not crowd out
      // what this user just said.
      const [runs] = await db.query<[Array<{ docId: unknown; ep?: unknown }>]>(
        `SELECT docId, docId.meta.episodeId AS ep, createdAt FROM indexer_run
          WHERE packId = $pack AND status IN ['pending', 'running'] AND external != true
            AND ${opts.userId ? '(docId.userId IS NONE OR docId.userId = $scopeUserId)' : 'docId.userId IS NONE'}
          ORDER BY createdAt DESC
          LIMIT ${PENDING_DOCS_CAP}`,
        { pack: GENERAL_INDEXER_ID, ...this.userParams(opts.userId) },
      );
      if (!runs || runs.length === 0) return [];
      const ids = runs
        .map((r) => (typeof r.ep === 'string' ? r.ep : ''))
        .filter((id) => id.startsWith('episode:'));
      const conversations = runs.map((r) => `document:${idTailOf(String(r.docId))}`);
      const scope = this.scopeGate(opts.userId);
      const [rows] = await db.query<[EpisodeQuoteRow[]]>(
        `SELECT id, conversationId, speaker, text, occurredAt FROM episode
          WHERE kind = 'turn' AND (id INSIDE $ids OR conversationId INSIDE $convs)
            ${this.piiGate(opts.includePii)} ${this.userGate(opts.userId)} ${scope.clause}
          ORDER BY occurredAt DESC LIMIT $k`,
        {
          ids: ids.map((id) => new StringRecordId(id)),
          convs: conversations,
          k: opts.limit,
          ...this.userParams(opts.userId),
          ...scope.params,
        },
      );
      return rows ?? [];
    });
  }

  /** Quote rows for specific episode ids, PII-fenced, order unspecified. */
  async byIds(opts: {
    companyId: string;
    ids: string[];
    includePii: boolean;
    /** Scope key of the asking end-user; omitted → tenant-global only. */
    userId?: string | undefined;
    db?: EpisodeDb | undefined;
  }): Promise<EpisodeQuoteRow[]> {
    if (opts.ids.length === 0) return [];
    return this.run(opts.companyId, opts.db, async (db) => {
      const scope = this.scopeGate(opts.userId);
      const [rows] = await db.query<[EpisodeQuoteRow[]]>(
        `SELECT id, conversationId, speaker, text, occurredAt FROM episode
          WHERE id INSIDE $ids ${this.piiGate(opts.includePii)} ${this.userGate(opts.userId)} ${scope.clause}`,
        {
          ids: opts.ids.map((id) => new StringRecordId(id)),
          ...this.userParams(opts.userId),
          ...scope.params,
        },
      );
      return rows ?? [];
    });
  }

  /**
   * V13 raw-turn window (RETRIEVAL_RAW_WINDOW): the turns immediately
   * around an anchor moment of one conversation — `span` before the
   * anchor (inclusive) and `span` after, chronological. Two bounded
   * ORDER BY occurredAt queries, both PII- and user-fenced; an anchor
   * the fences hide returns only what the caller may see.
   */
  async windowAround(opts: {
    companyId: string;
    conversationId: string;
    centerIso: string;
    span: number;
    includePii: boolean;
    /** Scope key of the asking end-user; omitted → tenant-global only. */
    userId?: string;
    db?: EpisodeDb;
  }): Promise<EpisodeQuoteRow[]> {
    return this.run(opts.companyId, opts.db, async (db) => {
      const scope = this.scopeGate(opts.userId);
      const gates = `${this.piiGate(opts.includePii)} ${this.userGate(opts.userId)} ${scope.clause}`;
      const params = {
        conv: opts.conversationId,
        c: new Date(opts.centerIso),
        ...this.userParams(opts.userId),
        ...scope.params,
      };
      const [before, after] = await Promise.all([
        db
          .query<[EpisodeQuoteRow[]]>(
            `SELECT id, conversationId, speaker, text, occurredAt FROM episode
              WHERE conversationId = $conv AND occurredAt <= $c ${gates}
              ORDER BY occurredAt DESC, id DESC LIMIT ${Math.max(1, opts.span + 1)}`,
            params,
          )
          .then(([rows]) => rows ?? []),
        db
          .query<[EpisodeQuoteRow[]]>(
            `SELECT id, conversationId, speaker, text, occurredAt FROM episode
              WHERE conversationId = $conv AND occurredAt > $c ${gates}
              ORDER BY occurredAt ASC, id ASC LIMIT ${Math.max(1, opts.span)}`,
            params,
          )
          .then(([rows]) => rows ?? []),
      ]);
      return [...before.reverse(), ...after];
    });
  }

  /**
   * Metadata rows newer than a watermark, for the subscription
   * dispatcher (surface 4). NO text and NO pii filtering — the payload
   * carries only ids/attribution/timestamps, so every row is safe to
   * announce and subscribers never silently miss PII-classed episodes.
   * Ordered by recordedAt (ingest time, monotone) — occurredAt can be
   * backdated and would leak rows past the watermark.
   */
  async metaSince(opts: { companyId: string; sinceIso: string; limit: number }): Promise<
    Array<{
      id: unknown;
      conversationId?: string;
      messageId: string;
      speaker?: string;
      occurredAt: Date | string;
      recordedAt: Date | string;
    }>
  > {
    return this.run(opts.companyId, undefined, async (db) => {
      const [rows] = await db.query<
        [
          Array<{
            id: unknown;
            conversationId?: string;
            messageId: string;
            speaker?: string;
            occurredAt: Date | string;
            recordedAt: Date | string;
          }>,
        ]
      >(
        `SELECT id, conversationId, messageId, speaker, occurredAt, recordedAt
           FROM episode
          WHERE recordedAt > <datetime> $since ${runFence().clause}
          ORDER BY recordedAt ASC
          LIMIT $k`,
        { since: opts.sinceIso, k: opts.limit },
      );
      return rows ?? [];
    });
  }

  /**
   * Keyset page for the public episodes API (surface 1): stable
   * (occurredAt, id) order, filters composed in code, PII fence via
   * the shared gate. `after` resumes past the last row of the previous
   * page — offset-free, so a growing substrate never skips or repeats.
   */
  async page(opts: {
    companyId: string;
    includePii: boolean;
    limit: number;
    conversationId?: string | undefined;
    speaker?: string | undefined;
    sinceIso?: string | undefined;
    untilIso?: string | undefined;
    /** Scope key of the asking end-user; omitted → tenant-global only. */
    userId?: string | undefined;
    after?: { occurredAtIso: string; id: string } | undefined;
  }): Promise<EpisodePageRow[]> {
    return this.run(opts.companyId, undefined, async (db) => {
      const where: string[] = [];
      const params: Record<string, unknown> = { k: opts.limit };
      if (opts.conversationId !== undefined) {
        where.push('conversationId = $conv');
        params.conv = opts.conversationId;
      }
      if (opts.speaker !== undefined) {
        where.push('speaker = $speaker');
        params.speaker = opts.speaker;
      }
      if (opts.sinceIso !== undefined) {
        where.push('occurredAt >= $since');
        params.since = new Date(opts.sinceIso);
      }
      if (opts.untilIso !== undefined) {
        where.push('occurredAt <= $until');
        params.until = new Date(opts.untilIso);
      }
      if (opts.after) {
        where.push('(occurredAt > $afterT OR (occurredAt = $afterT AND id > $afterId))');
        params.afterT = new Date(opts.after.occurredAtIso);
        params.afterId = new StringRecordId(opts.after.id);
      }
      if (!opts.includePii) where.push('piiClass IS NONE');
      // Fail-closed user scope (0055) — see userGate.
      if (opts.userId) {
        where.push('(userId IS NONE OR userId = $scopeUserId)');
        params.scopeUserId = opts.userId;
      } else {
        where.push('userId IS NONE');
      }
      // G6 scope-tag fence (SCOPE_TAGS_ENABLED) — ADDED alongside the
      // userId fence, inert when off. The scopeFenceSql clause carries a
      // leading `AND `; strip it since this builder joins with ` AND `.
      const scope = scopeFenceSql(opts.userId);
      if (scope.clause) {
        where.push(scope.clause.replace(/^AND\s+/, ''));
        Object.assign(params, scope.params);
      }
      const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
      const [rows] = await db.query<[EpisodePageRow[]]>(
        `SELECT id, kind, conversationId, messageId, speaker, addressee,
                text, piiClass, occurredAt, recordedAt, lang, source
           FROM episode ${whereSql}
          ORDER BY occurredAt ASC, id ASC
          LIMIT $k`,
        params,
      );
      return rows ?? [];
    });
  }
}

/** Defensive Date|string → epoch-ms (undefined when unparseable). */
function toEpochMs(v: Date | string | undefined): number | undefined {
  if (v === undefined) return undefined;
  const t = v instanceof Date ? v.getTime() : Date.parse(String(v));
  return Number.isNaN(t) ? undefined : t;
}

/** Documents still waiting that one read of the working memory looks at. */
const PENDING_DOCS_CAP = 50;
