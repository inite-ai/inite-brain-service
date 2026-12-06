import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { SurrealService } from '../db/surreal.service';
import { traceArtifact } from '../common/debug-trace';
import { envFlagNotDisabled } from '../common/env-validation';
import { detectLanguage } from '../ai/locale/language-detector';
import { redactPiiWithReport } from './ingest-utils';
import { scopeForUser } from '../auth/scope-tags';
import { actingRun, runScopeForWrite } from '../auth/acting-run';
import { sanitizeIngestText } from '../common/text-sanitizer';
import { markConversationDirty, type SceneDirtyDb } from '../common/scene-dirty';
import { sceneScheduledMaintenanceEnabled, sceneSegmentationEnabled } from '../common/scene-flags';
import type { IngestMentionDto, KnownEntity } from './dto/ingest-mention.dto';
import { acceptedBeforeForget } from '../common/user-tombstone';

/**
 * L0 episode capture (EPISODE_SUBSTRATE_ENABLED — P1 of
 * docs/roadmap/memory-substrate-redesign-2026-07.md).
 *
 * Writes the verbatim (P0-redacted) dialogue turn BEFORE extraction runs, so
 * an extractor failure no longer loses the turn forever. The write is:
 *  - LLM- and embedder-free (one INSERT; embedding is derived state,
 *    backfillable from text later);
 *  - idempotent (INSERT IGNORE against the UNIQUE (conversationId,
 *    messageId) index — retries and replays are safe);
 *  - non-fatal (any failure is a warn; the fact pipeline must not depend on
 *    the substrate, whatever the flag says).
 *
 * EPISODE_SUBSTRATE_ENABLED is DEFAULT ON. Retaining the source turn is
 * what makes a memory inspectable and the derived world rebuildable —
 * the two things the product claims — so it cannot be something an
 * operator has to discover. Set `EPISODE_SUBSTRATE_ENABLED=0` to stop
 * storing turns; the cost of leaving it on is storage, not behavior.
 *
 * Also the scene staleness seam (migration 0130, SCENES_SCHEDULED_MAINTENANCE,
 * default off): the same call marks the turn's conversation dirty so the
 * nightly scene pass recomposes what MOVED instead of enumerating every
 * conversation that exists. Own try/catch, own flag pair — see markSceneDirty.
 */
@Injectable()
export class EpisodeStoreService {
  private readonly logger = new Logger(EpisodeStoreService.name);

  constructor(private readonly surreal: SurrealService) {}

  isEnabled(): boolean {
    return envFlagNotDisabled(process.env.EPISODE_SUBSTRATE_ENABLED);
  }

  /**
   * Capture one mention as an episode. Never throws; returns the episode
   * record id (as a string) when the turn is stored — fresh insert OR
   * idempotent duplicate — and null when disabled or failed. The
   * fail-closed DECISION lives in the caller (mention-ingest under
   * EVIDENCE_FAIL_CLOSED_CAPTURE); this store stays advisory.
   *
   * Duplicate handling: INSERT IGNORE against the UNIQUE
   * (ownerKey, conversationKey, messageId) index (0193/0198) returns no row for an ignored
   * duplicate (the row id is server-generated, not derivable), so the
   * existing row is recovered by a fallback SELECT on the same unique
   * key. The INSERT statement itself is byte-identical to before.
   */
  async captureTurn(companyId: string, dto: IngestMentionDto): Promise<string | null> {
    if (!this.isEnabled()) return null;
    try {
      // G9 ingest sanitization (INGEST_SANITIZE_UNICODE, default on):
      // NFC-normalize + strip bidi/zero-width/control chars BEFORE
      // redaction and language detection, so the stored turn text, the
      // PII spans computed over it, and the detected language all see the
      // same de-obfuscated text. Flag off → dto.text is used verbatim
      // (byte-identical capture). Layout (\n \t) is preserved.
      const rawText = envFlagNotDisabled(process.env.INGEST_SANITIZE_UNICODE)
        ? sanitizeIngestText(dto.text)
        : dto.text;
      const { text, classes } = redactPiiWithReport(rawText);
      const participant = (role: string): KnownEntity | undefined =>
        dto.knownEntities?.find((k) => k.role === role);
      const nameOf = (k?: KnownEntity): string | undefined =>
        k ? (k.name ?? `${k.vertical}:${k.id}`) : undefined;
      // Deliberately NOT behind MULTILINGUAL_LANG_STAMP_CONFIDENCE_GATE:
      // episode.lang is descriptive metadata only — no read surface hard-
      // filters on it (the gate exists for knowledge_fact.lang, the input
      // of the search WHERE exclusion), and a full dialogue turn is the
      // detector's best-case input, not the short-object failure mode.
      // Revisit if an episode read path ever grows a lang filter.
      const lang = detectLanguage(rawText).language;
      // #1043: a turn said while acting in a run is that run's (or the
      // slot's) working memory, fenced like every run row.
      const run = runScopeForWrite();
      const row = {
        kind: 'turn',
        conversationId: dto.contextRef.conversationId,
        messageId: this.turnKey(dto),
        speaker: nameOf(participant('speaker')),
        addressee: nameOf(participant('addressee')),
        text,
        piiClass: classes.length > 0 ? classes : undefined,
        occurredAt: new Date(dto.emittedAt),
        // Audit 2026-08-21 P0: the per-user scope rides the episode row —
        // every L0 read surface fences on it (fail-closed, 0055 model).
        userId: dto.userId,
        // G6 step 1: mirror it as a scope tag (0093) so the scope fence
        // and the userId fence stay in lockstep going forward.
        scope: scopeForUser(dto.userId),
        ...(run ? { runId: run.runId } : {}),
        ...(run?.runAgent !== undefined ? { runAgent: run.runAgent } : {}),
        lang: lang === 'und' ? undefined : lang,
        source: {
          vertical: dto.contextRef.vertical,
          ...(dto.contextRef.eventId ? { eventId: dto.contextRef.eventId } : {}),
          ...(dto.contextRef.messageId ? { messageId: dto.contextRef.messageId } : {}),
          ...(dto.contextRef.recorder ? { recorder: dto.contextRef.recorder } : {}),
        },
      };
      return await this.surreal.withCompany(companyId, async (db) => {
        // A turn accepted before the user's forget is not captured after
        // it (user-tombstone.ts): the forget already erased its episodes.
        if (await acceptedBeforeForget(db, companyId, dto.userId)) return null;
        const [rows] = await db.query<[Array<{ id?: unknown }>]>(
          `INSERT IGNORE INTO episode $row`,
          {
            row,
          },
        );
        // Scene staleness trigger (migration 0130): this is the one place
        // that already knows "conversation X just received a turn", which
        // is exactly the predicate the nightly scene pass needs so it can
        // recompose what moved instead of the whole corpus. One UPSERT on a
        // primary key, and only when BOTH the scenes master flag and
        // SCENES_SCHEDULED_MAINTENANCE are on — marks must never accumulate
        // for a composer that is switched off, and with either flag off no
        // scene_dirty_conversation row is ever written.
        //
        // Marked on the duplicate path too, deliberately: an INSERT IGNORE
        // that matched an existing turn tells us nothing about whether the
        // SCENE world already covers it (a replay after a failed compose is
        // the normal case), and a redundant recompose is idempotent.
        await this.markSceneDirty(db, row.conversationId);
        const created = rows?.[0]?.id;
        if (created !== undefined && created !== null) {
          // The conveyor's `capture` stage, on the trace: the one place a
          // full-chain run can see that the episodic plane received its
          // input (it did not, on the document path, for months).
          traceArtifact('ingest.episode.captured', {
            episodeId: String(created),
            conversationId: row.conversationId,
            messageId: row.messageId,
          });
          return String(created);
        }
        // Duplicate (INSERT IGNORE returned no row): recover the existing
        // row via the unique (ownerKey, conversationKey, messageId) key
        // (0193/0198). The user is part of the key: another user's turn
        // with the same client ids is a different turn and must never be
        // returned here. The key fields are never NONE (userId ?? '',
        // conversationId ?? ''), so the lookup is plain equality.
        const [found] = await db.query<[Array<unknown>]>(
          `SELECT VALUE id FROM episode
            WHERE ownerKey = $owner AND conversationKey = $conv AND messageId = $mid LIMIT 1`,
          {
            owner: row.userId ?? '',
            conv: row.conversationId ?? '',
            mid: row.messageId,
          },
        );
        const existing = found?.[0];
        return existing !== undefined && existing !== null ? String(existing) : null;
      });
    } catch (e) {
      this.logger.warn(`episode capture failed (companyId=${companyId}): ${(e as Error).message}`);
      return null;
    }
  }

  /**
   * Mark the conversation for the nightly scene pass. Its own try/catch,
   * NOT the caller's: capture already succeeded at this point, and a mark
   * failure must not turn a stored turn into a `null` return — that return
   * is what the EVIDENCE_FAIL_CLOSED_CAPTURE path reads to reject the whole
   * mention. Worst case of a swallowed failure is a conversation whose
   * scenes are one pass stale; the operator's full rebuild still fixes it.
   *
   * A turn with no conversationId (the field is optional) has nothing to
   * mark — scenes are keyed by conversation.
   */
  private async markSceneDirty(db: SceneDirtyDb, conversationId?: string): Promise<void> {
    if (conversationId === undefined) return;
    if (!sceneSegmentationEnabled() || !sceneScheduledMaintenanceEnabled()) return;
    try {
      await markConversationDirty(db, conversationId);
    } catch (e) {
      this.logger.warn(
        `scene dirty mark failed (conversationId=${conversationId}): ${(e as Error).message}`,
      );
    }
  }

  /**
   * The turn keys among `keys` this user already has captured in this
   * conversation — the read side of the unique (ownerKey, conversationKey,
   * messageId) index, for a batch writer that must not re-extract a turn
   * it has already stored (remember_conversation). The episode INSERT is
   * idempotent on that key, but the extraction behind it is not: a replayed
   * turn would be read by the model again. Empty when the substrate is off
   * or the read fails — the caller then ingests, and the INSERT IGNORE still
   * keeps the episode single.
   */
  async capturedTurnKeys(
    companyId: string,
    turn: { userId: string | undefined; conversationId: string; keys: string[] },
  ): Promise<Set<string>> {
    if (!this.isEnabled() || turn.keys.length === 0) return new Set();
    try {
      const rows = await this.surreal.withCompany(companyId, async (db) => {
        const [found] = await db.query<[Array<unknown>]>(
          `SELECT VALUE messageId FROM episode
            WHERE ownerKey = $owner AND conversationKey = $conv AND messageId IN $mids`,
          { owner: turn.userId ?? '', conv: turn.conversationId, mids: turn.keys },
        );
        return found ?? [];
      });
      return new Set(rows.filter((m): m is string => typeof m === 'string'));
    } catch (e) {
      this.logger.warn(
        `captured-turn lookup failed (companyId=${companyId}): ${(e as Error).message}`,
      );
      return new Set();
    }
  }

  /**
   * Stable idempotency key: caller-provided messageId/eventId when present,
   * else a content hash — a retried mention with identical text+time maps to
   * the same episode row either way.
   */
  turnKey(dto: Pick<IngestMentionDto, 'contextRef' | 'emittedAt' | 'text'>): string {
    return runTurnKey(this.baseTurnKey(dto));
  }

  private baseTurnKey(dto: Pick<IngestMentionDto, 'contextRef' | 'emittedAt' | 'text'>): string {
    if (dto.contextRef.messageId) return dto.contextRef.messageId;
    if (dto.contextRef.eventId) return dto.contextRef.eventId;
    return createHash('sha256').update(`${dto.emittedAt}${dto.text}`).digest('hex').slice(0, 24);
  }
}

/**
 * A run's turn is keyed inside its run and slot (#1043). The turn's unique
 * key is (owner, conversation, messageId): unprefixed, a run turn and a
 * durable turn with the same client ids would be ONE row, so a later
 * durable turn could be deduplicated onto scratch that retention deletes,
 * or a run turn onto a durable row outside the run.
 */
function runTurnKey(key: string): string {
  const run = actingRun();
  if (!run) return key;
  const slot = run.layer === 'private' && run.agent ? `${run.agent}:` : '';
  return `run:${run.runId}:${slot}${key}`;
}
