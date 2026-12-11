import { Injectable, Logger, Optional } from '@nestjs/common';
import { StringRecordId } from 'surrealdb';
import { SurrealService } from '../db/surreal.service';
import { retryingQueries } from '../db/surreal-retry';
import { runsOwnedBy } from '../auth/run-scope';
import { EvidenceStoreService } from '../evidence/evidence-store.service';
import {
  deleteDocumentIdentityRows,
  planDocumentCascade,
  purgeExclusiveDocContent,
  type QueryHandle,
} from '../documents/document-purge.util';
import { recordUserTombstone } from '../common/user-tombstone';
import { forgetCommunitiesOf } from '../communities/community-forget';
import { experienceOwnerCondition, sharedStrategiesCiting } from '../auth/experience-scope';
import { planSharedStrategyForget, type ForgetPlan } from '../strategy/client-strategy';

/** A tenant-shared client strategy as the forget recompute reads it. */
interface CitingRow {
  id: unknown;
  sourceExperienceIds?: unknown[] | null;
  textExperienceIds?: unknown[] | null;
}

/**
 * UserForgetService — GDPR erasure for a per-user memory scope
 * (migration 0055).
 *
 * The scope-field design makes user-forget a filtered cascade instead of
 * a database drop: every personal fact (including personal facts sitting
 * on SHARED entities), every personal entity with its edges and dedup
 * refs, the usage/feedback side tables keyed by those facts, and the
 * materialised audit_event mirror rows for facts, entities AND edges.
 *
 * Ordering is load-bearing: side tables and refs traverse record links
 * into the rows being erased, so they go FIRST — the traversal dies with
 * the target.
 *
 * NOT covered (no per-user linkage to filter on — documented GDPR gap):
 *   - debug_trace: a per-request ring buffer keyed by requestId, no
 *     userId column; TraceBufferService TTL-prunes it (bounded window).
 *   - ingest_dead_letter rows with no link to the user: a rejected
 *     fact carries no userId (fn::resolve_fact writes it), so it is
 *     erased by what it does name: its entity when that entity is the
 *     user's own, or its source document when that document is stamped
 *     with the user (eraseDeadLetters). A rejected personal fact on a
 *     SHARED entity from an unstamped document stays; operators sweep
 *     those out of band.
 *
 * Document cascade — HONEST LIMITS. Two linkages reach a document:
 * knowledge_fact.source.documentId on the user's committed facts (the
 * fact-mediated contract, 0108) and, since 0128, the source_document
 * userId column itself (stamped on user-scoped ingests — the
 * mention-via-document route and user-scoped document ingests), which
 * reaches even documents that committed ZERO facts for the user. What
 * the cascade can NOT do:
 *   - SHARED documents (another subject still grounds facts in them)
 *     survive WITH their content — no per-chunk attribution to erase
 *     selectively. Mitigations: the retainUntil retention sweeper, and
 *     an operator DELETE /v1/documents/:id/content for targeted purges.
 *   - TENANT-GLOBAL documents that produced zero committed facts for
 *     the user stay unreachable (no column, no fact linkage).
 *   - candidate payloads mentioning the user in free text only are not
 *     attributable (no userId column on candidate).
 */
export interface UserForgetResult {
  companyId: string;
  userId: string;
  factsDeleted: number;
  entitiesDeleted: number;
  edgesDeleted: number;
  auditEventsDeleted: number;
  /** Semantic beliefs (0120): promoted belief rows erased with the user. */
  beliefsDeleted: number;
  /** Evidence substrate (0109): content-bearing rows erased with the user. */
  evidenceAssetsDeleted: number;
  evidenceFragmentsDeleted: number;
  representationsDeleted: number;
  /** Ownership rows (0122) hard-deleted — the user's own grants. */
  evidenceGrantsDeleted: number;
  /** source_document headers fully erased (EXCLUSIVE to this user). */
  purgedSourceDocs: number;
  /** source_chunk rows drained from those exclusive docs. */
  purgedSourceChunks: number;
  /** candidate rows erased with those exclusive docs. */
  purgedCandidates: number;
  /** indexer_run rows erased with those exclusive docs. */
  purgedIndexerRuns: number;
  /** memory_file rows (0146): the user's verbatim notes from the memory tool. */
  memoryFilesDeleted: number;
  /**
   * The user's links and connections outside memory proper: external
   * identities (0169), personal source connections with their catalogue
   * items, OAuth grants (stored credentials) and pending OAuth states.
   */
  accountRowsDeleted: number;
  /**
   * ingest_dead_letter rows: facts Brain refused, which keep the claim's
   * text. Those on the user's own entities or from the user's documents.
   */
  deadLettersDeleted: number;
  /**
   * Experience memory (0205/0206, #1059): the user's agent_experience rows,
   * every strategy_memory row stamped with them, their client_strategy rows,
   * and the tenant-shared client strategies retired because they rested on
   * the user's experiences.
   */
  experienceRowsDeleted: number;
}

@Injectable()
export class UserForgetService {
  private readonly logger = new Logger(UserForgetService.name);

  constructor(
    private readonly surreal: SurrealService,
    // Blob deletion only — the ROW cascade below runs inline SQL so a
    // fixture constructed without the evidence module still erases rows.
    @Optional() private readonly evidence?: EvidenceStoreService,
  ) {}

  async forgetUser(companyId: string, userId: string): Promise<UserForgetResult> {
    return this.surreal.withCompany(companyId, async (conn) => {
      // Every statement below is idempotent and runs alongside the
      // background passes: retry each one on a read conflict, so erasure
      // completes instead of failing halfway.
      const db = retryingQueries(conn);
      // The tombstone goes first, before any row dies: from here on, work
      // accepted before this moment (a background extraction, a request
      // whose client gave up, a running job) is dropped at its write
      // instead of recreating what the cascade below erases
      // (src/common/user-tombstone.ts, migration 0200).
      await recordUserTombstone(db, companyId, userId);
      // Record ids first — the audit purge needs them AFTER the rows die.
      const [factIdRows] = await db.query<[unknown[]]>(
        `SELECT VALUE id FROM knowledge_fact WHERE userId = $u`,
        { u: userId },
      );
      const [entityIdRows] = await db.query<[unknown[]]>(
        `SELECT VALUE id FROM knowledge_entity WHERE userId = $u`,
        { u: userId },
      );
      const factIds = ((factIdRows as unknown[]) ?? []).map(String);
      const entityIds = ((entityIdRows as unknown[]) ?? []).map(String);

      // Rejected claims about this user, text included: before their
      // entities and documents die, while both are still the user's.
      const deadLettersDeleted = await this.eraseDeadLetters(db, userId, entityIdRows);

      // Every entity this user had a fact on — personal AND shared. Their
      // compiled dossiers (knowledge_artifact) may have baked in the
      // user's personal fact text, so they must go before the facts do.
      const [factEntityRows] = await db.query<[unknown[]]>(
        `SELECT VALUE entityId FROM knowledge_fact WHERE userId = $u`,
        { u: userId },
      );
      const touchedEntityIds = [...new Set(((factEntityRows as unknown[]) ?? []).map(String))];

      // Side tables keyed by fact records — traversal needs live facts.
      // fact_usage stays one-step: its factId carries a single-field
      // UNIQUE index, the verified-working shape on the pinned server.
      await db.query(`DELETE fact_usage WHERE factId.userId = $u`, {
        u: userId,
      });
      // Two-step (SELECT ids → DELETE $ids) DELIBERATELY: on SurrealDB
      // 3.2.4 a DELETE whose WHERE traverses through factId — covered by
      // the COMPOUND (factId, actor) UNIQUE index — silently matches
      // NOTHING (returns OK, deletes zero rows) while the same WHERE in
      // a SELECT matches fine — reproduced 12/12 against the pinned
      // server. Deleting by explicit ids sidesteps the planner entirely.
      // Same bug class as preSweepOutcomeRows (PR #372) / scene
      // membership (PR #370).
      const [feedbackIds] = await db.query<[unknown[]]>(
        `SELECT VALUE id FROM retrieval_feedback WHERE factId.userId = $u`,
        { u: userId },
      );
      if (((feedbackIds as unknown[]) ?? []).length > 0) {
        await db.query(`DELETE $ids`, { ids: feedbackIds });
      }
      // Outcome telemetry (0107): both tables traverse subjectId into
      // the user's facts — purge while the facts are alive, same as
      // fact_usage above. LET-then-DELETE-by-ids, NOT `DELETE … WHERE`:
      // on SurrealDB 3.2.4 a DELETE whose WHERE traverses through an
      // indexed record field (memory_outcome_subject_idx covers
      // subjectId) silently matches NOTHING, while the same WHERE in a
      // SELECT matches fine — verified against the pinned server.
      //
      // memory_decision (0119) goes FIRST: decision rows carry no
      // subject/user linkage by design (content-free decision context),
      // so their join keys (memory_outcome.decisionId) must be collected
      // while the user's outcome rows are still alive. Accepted
      // semantics: a decision row shared with another subject's outcomes
      // dies too — content-free telemetry, prunable at 30d, over-deletion
      // is the safe direction. Same two-step idiom.
      await db.query(
        `LET $decKeys = array::distinct((SELECT VALUE decisionId FROM memory_outcome
           WHERE subjectId.userId = $u AND decisionId IS NOT NONE));
         LET $decIds = (SELECT VALUE id FROM memory_decision WHERE decisionId INSIDE $decKeys);
         DELETE $decIds;
         LET $outIds = (SELECT VALUE id FROM memory_outcome WHERE subjectId.userId = $u);
         DELETE $outIds;
         LET $outStatIds = (SELECT VALUE id FROM memory_outcome_stat WHERE subjectId.userId = $u);
         DELETE $outStatIds;`,
        { u: userId },
      );
      // Edges touching a personal entity (either endpoint) or stamped
      // with the scope directly — before the entities go. Same two-step
      // idiom DEFENSIVELY: the in.userId/out.userId arms traverse record
      // fields with compound coverage (edge_unique_idx) into the indexed
      // entity_user_idx — the exact reproduced trigger combination; the
      // one-step form only works today because the OR keeps the planner
      // off the index, and that choice is plan-dependent.
      const [edgeIdRows] = await db.query<[unknown[]]>(
        `SELECT VALUE id FROM knowledge_edge
          WHERE userId = $u OR in.userId = $u OR out.userId = $u`,
        { u: userId },
      );
      const edgeRecordIds = (edgeIdRows as unknown[]) ?? [];
      if (edgeRecordIds.length > 0) {
        await db.query(`DELETE $ids`, { ids: edgeRecordIds });
      }
      // Edges are mirrored to audit_event (changefeed-drain), so their
      // mirror rows must be purged with the fact/entity ones below.
      const edgeIds = edgeRecordIds.map(String).filter((s) => s && s !== 'undefined');
      // Dedup refs traverse the entity link — before the entities go.
      await db.query(`DELETE entity_external_ref WHERE entity.userId = $u`, {
        u: userId,
      });
      // Compiled dossiers for every touched entity — personal ones die
      // with the entity, shared ones recompile clean (fenced to global
      // facts) on next read. Must precede the fact delete: entityId is a
      // record link the artifact carries independently, but doing it here
      // keeps the erasure atomic with the rest of the cascade.
      // Two-step: knowledge_artifact.entityId is covered ONLY by the
      // COMPOUND (entityId, artifactType) UNIQUE index — the risky 3.2.4
      // planner shape (see the retrieval_feedback comment above); the
      // one-step DELETE passed probes but the failure is plan-dependent,
      // so it is hardened defensively.
      for (const eid of touchedEntityIds) {
        const tail = eid.startsWith('knowledge_entity:')
          ? eid.slice('knowledge_entity:'.length)
          : eid;
        const [artifactIds] = await db.query<[unknown[]]>(
          `SELECT VALUE id FROM knowledge_artifact
             WHERE entityId = type::record('knowledge_entity', $tail)`,
          { tail },
        );
        if (((artifactIds as unknown[]) ?? []).length > 0) {
          await db.query(`DELETE $ids`, { ids: artifactIds });
        }
      }

      // ── Document cascade — see the file docblock's HONEST LIMITS and
      // cascadeDocuments below. MUST run BEFORE the fact delete: the
      // facts' source.documentId is one of the two user→document
      // linkages, dead once the facts die.
      const { purgedSourceChunks, docRows } = await this.cascadeDocuments(db, userId);

      // Communities (#1101) summarise their members, so any that held one
      // of this user's entities goes before the entities do.
      await forgetCommunitiesOf(db, entityIdRows as unknown[] | undefined);
      await db.query(`DELETE knowledge_fact WHERE userId = $u`, { u: userId });
      await db.query(`DELETE knowledge_entity WHERE userId = $u`, {
        u: userId,
      });
      await this.deleteUserRuns(db, userId);
      // L0 episode substrate (P1): user-scoped verbatim turns go with the
      // user. Episodes without a userId are tenant-global and follow the
      // tenant's own deletion path — the substrate redesign's forget≠
      // retention semantics (suppression list, derivation cascade) arrive
      // with the derivation registry (P3).
      const [epRows] = await db.query<[Array<{ id: unknown }>]>(
        `DELETE episode WHERE userId = $u RETURN BEFORE`,
        { u: userId },
      );
      // Segments quote those turns (audit W1, finding #13): a segment
      // carries userId only when the whole window is one user's, so
      // deleting by userId alone left mixed-user segments holding the
      // erased text plus dangling episodeIds. Delete by reference.
      const deletedEpisodeRefs = ((epRows as Array<{ id: unknown }>) ?? []).map(
        (r) => new StringRecordId(String(r.id)),
      );
      if (deletedEpisodeRefs.length > 0) {
        await db.query(`DELETE episode_segment WHERE episodeIds CONTAINSANY $eps`, {
          eps: deletedEpisodeRefs,
        });
      }
      await db.query(`DELETE episode_segment WHERE userId = $u`, { u: userId });

      // Scenes (0106, same finding-#13 class as segments): membership rows
      // traverse in.userId, so they go FIRST while their scene rows are
      // still alive. A user-scoped scene's members are all that user's by
      // the fold rule, so this clears them completely.
      //
      // Two-step (SELECT ids → DELETE $ids) DELIBERATELY: on SurrealDB
      // 3.2.4 a DELETE whose WHERE traverses through an indexed record
      // field silently matches NOTHING, while the same WHERE in a SELECT
      // matches fine — verified against the pinned server, and for `in`
      // (covered only by the COMPOUND scene_member_uq index) even a
      // direct `in INSIDE $ids` DELETE no-ops. Deleting by explicit ids
      // sidesteps the planner entirely. Same bug class as PR #372's
      // preSweepOutcomeRows in entity-forget.service.ts.
      const [ownMemberIds] = await db.query<[unknown[]]>(
        `SELECT VALUE id FROM memory_episode_member WHERE in.userId = $u`,
        { u: userId },
      );
      if (((ownMemberIds as unknown[]) ?? []).length > 0) {
        await db.query(`DELETE $ids`, { ids: ownMemberIds });
      }
      // Typed support graph (0116): every dying scene is a possible
      // supported_by edge target, so scene ids are collected BEFORE
      // their rows go (the edge erase below goes by these explicit
      // ids). User-scoped scenes here; mixed-user scenes join the list
      // in the by-reference branch below.
      const [ownSceneIdRows] = await db.query<[unknown[]]>(
        `SELECT VALUE id FROM memory_episode WHERE userId = $u`,
        { u: userId },
      );
      const supportSceneIds = ((ownSceneIdRows as unknown[]) ?? []).map(String);
      // Mixed-user scenes carry no userId stamp — resolve them BY
      // REFERENCE through the membership of the just-deleted episodes
      // (the `out` link keeps its record id after the episode row died).
      // Erasure wins over retention: a scene quoting an erased turn goes
      // whole, exactly like a mixed-user segment. Same two-step idiom:
      // the `in INSIDE` leg of a DELETE is dead on 3.2.4 (see above).
      if (deletedEpisodeRefs.length > 0) {
        const [sceneIdRows] = await db.query<[unknown[]]>(
          `SELECT VALUE in FROM memory_episode_member WHERE out INSIDE $eps`,
          { eps: deletedEpisodeRefs },
        );
        const sceneIds = [...new Set(((sceneIdRows as unknown[]) ?? []).map(String))].map(
          (id) => new StringRecordId(id),
        );
        supportSceneIds.push(...sceneIds.map(String));
        const [refMemberIds] = await db.query<[unknown[]]>(
          `SELECT VALUE id FROM memory_episode_member WHERE in INSIDE $sceneIds OR out INSIDE $eps`,
          { sceneIds, eps: deletedEpisodeRefs },
        );
        if (((refMemberIds as unknown[]) ?? []).length > 0) {
          await db.query(`DELETE $ids`, { ids: refMemberIds });
        }
        if (sceneIds.length > 0) {
          await db.query(`DELETE memory_episode WHERE id INSIDE $sceneIds`, { sceneIds });
        }
      }
      await db.query(`DELETE memory_episode WHERE userId = $u`, { u: userId });

      // Semantic beliefs (0120): ids pre-collected here so the
      // belief-side memory_support edges join the subject list below
      // BEFORE the rows die — see collectBeliefIds.
      const beliefIds = await this.collectBeliefIds(db, userId, supportSceneIds);

      // Typed support graph (0116): erase every memory_support edge
      // touching the user's facts (either endpoint), a dying scene
      // (edge target) or a dying belief (0120 edges: supported_by /
      // contradicted_by / derived_from with a belief endpoint). Runs
      // UNCONDITIONALLY — rows written while
      // PROVENANCE_SUPPORT_EDGES was on must stay erasable after it is
      // off (the EVIDENCE_SUBSTRATE_ENABLED precedent). Two-step
      // (SELECT ids → DELETE $ids) MANDATORY: `in` is covered by the
      // COMPOUND support_edge_uq index — `DELETE memory_support WHERE
      // in INSIDE …` is the reproduced 3.2.4 silent planner no-op (OK,
      // zero rows) while the same WHERE in a SELECT matches fine.
      const supportSubjects = [...factIds, ...new Set(supportSceneIds), ...beliefIds].map(
        (id) => new StringRecordId(id),
      );
      if (supportSubjects.length > 0) {
        await db.query(
          `LET $supIds = (SELECT VALUE id FROM memory_support
             WHERE in INSIDE $subjects OR out INSIDE $subjects);
           DELETE $supIds;`,
          { subjects: supportSubjects },
        );
      }

      // Belief rows go AFTER their edges (the edge SELECT above needs no
      // live row, but the order keeps the dependency reading honest).
      await this.eraseBeliefRows(db, beliefIds);

      // Evidence substrate (0109/0122) — see eraseEvidenceRows.
      const {
        evidenceAssetsDeleted,
        evidenceFragmentsDeleted,
        representationsDeleted,
        evidenceGrantsDeleted,
      } = await this.eraseEvidenceRows(db, companyId, userId);

      // answer_cache (0091/0136): a cached entry keeps the ANSWER TEXT
      // beside the record-id strings it was grounded in. Check-on-read
      // stops it serving, but erasure is about the bytes, so the rows go:
      // this user's own entries plus any tenant-global entry quoting one
      // of the user's facts or personal entities. LET-select-ids → DELETE
      // (the 3.2.4 compound-index planner contract).
      await db.query(
        `LET $ansIds = (SELECT VALUE id FROM answer_cache
           WHERE userId = $u OR citedFactIds CONTAINSANY $facts
              OR entityIds CONTAINSANY $ents);
         DELETE $ansIds;`,
        { u: userId, facts: factIds, ents: entityIds },
      );

      const { memoryFilesDeleted, accountRowsDeleted } = await this.eraseUserRows(db, userId);
      const experienceRowsDeleted = await this.eraseExperience(db, userId);

      // Purge the materialised audit mirror (same contract as entity
      // forget): recordId is the full `table:id` string. The changefeed
      // consumer's PII redaction covers any still-unconsumed lag.
      const recordIds = [...factIds, ...entityIds, ...edgeIds];
      let auditEventsDeleted = 0;
      if (recordIds.length > 0) {
        const [auditRows] = await db.query<[unknown[]]>(
          `DELETE audit_event WHERE recordId IN $ids RETURN BEFORE`,
          { ids: recordIds },
        );
        auditEventsDeleted = ((auditRows as unknown[]) ?? []).length;
      }

      const result: UserForgetResult = {
        companyId,
        userId,
        factsDeleted: factIds.length,
        entitiesDeleted: entityIds.length,
        edgesDeleted: edgeRecordIds.length,
        auditEventsDeleted,
        beliefsDeleted: beliefIds.length,
        evidenceAssetsDeleted,
        evidenceFragmentsDeleted,
        representationsDeleted,
        evidenceGrantsDeleted,
        purgedSourceDocs: docRows.docs,
        purgedSourceChunks,
        purgedCandidates: docRows.candidates,
        purgedIndexerRuns: docRows.indexerRuns,
        memoryFilesDeleted,
        accountRowsDeleted,
        deadLettersDeleted,
        experienceRowsDeleted,
      };
      this.logger.log(
        `user forget ${companyId}/${userId}: facts=${result.factsDeleted} entities=${result.entitiesDeleted} edges=${result.edgesDeleted} audit=${result.auditEventsDeleted} beliefs=${result.beliefsDeleted} ` +
          `evidenceAssets=${result.evidenceAssetsDeleted} evidenceFragments=${result.evidenceFragmentsDeleted} representations=${result.representationsDeleted} evidenceGrants=${result.evidenceGrantsDeleted} ` +
          `docs=${result.purgedSourceDocs} chunks=${result.purgedSourceChunks} candidates=${result.purgedCandidates} indexerRuns=${result.purgedIndexerRuns} ` +
          `memoryFiles=${result.memoryFilesDeleted} accountRows=${result.accountRowsDeleted} deadLetters=${result.deadLettersDeleted} ` +
          `experience=${result.experienceRowsDeleted}`,
      );
      return result;
    });
  }

  /**
   * Facts Brain refused (ingest_dead_letter, written by fn::resolve_fact)
   * keep the claim in `payload` with no userId. They are the user's when
   * they name the user's own entity (`payload.entityId`, a record) or come
   * from a document stamped with the user (`payload.source.documentId`,
   * stored as the record or its string). Select ids, then DELETE by id:
   * the 3.2.4 planner rule this cascade keeps everywhere.
   */
  private async eraseDeadLetters(
    db: QueryHandle,
    userId: string,
    entityIdRows: unknown,
  ): Promise<number> {
    const entityRefs = (entityIdRows as unknown[] | undefined) ?? [];
    const [docRows] = await db.query<[unknown[]]>(
      `SELECT VALUE id FROM source_document WHERE userId = $u`,
      { u: userId },
    );
    const docRefs = (docRows as unknown[]) ?? [];
    if (entityRefs.length === 0 && docRefs.length === 0) return 0;
    const [rows] = await db.query<[unknown[]]>(
      `SELECT VALUE id FROM ingest_dead_letter
        WHERE payload.entityId INSIDE $ents
           OR payload.source.documentId INSIDE $docs
           OR payload.source.documentId INSIDE $docKeys`,
      { ents: entityRefs, docs: docRefs, docKeys: docRefs.map(String) },
    );
    const ids = (rows as unknown[]) ?? [];
    if (ids.length > 0) await db.query(`DELETE $ids`, { ids });
    return ids.length;
  }

  /**
   * The user's rows that hold no fact but are theirs: the memory tool's
   * verbatim notes (memory_file), the links from this user to accounts
   * elsewhere (external_identity), and their personal source connections
   * with every catalogue item, OAuth grant (a stored credential) and
   * pending OAuth state, the stored responses of writes made for them
   * under an Idempotency-Key, and their consents and contested inferences
   * (0187). Each was written with the user's id and was
   * missing from this cascade (ground rule 4: a table holding user content
   * is wired into forget). Select ids, then DELETE by id: the 3.2.4
   * planner contract every step above follows.
   */
  private async eraseUserRows(
    db: QueryHandle,
    userId: string,
  ): Promise<{ memoryFilesDeleted: number; accountRowsDeleted: number }> {
    const [files, links, conns] = await db.query<[unknown[], unknown[], unknown[]]>(
      `SELECT VALUE id FROM memory_file WHERE userId = $u;
       SELECT VALUE id FROM external_identity WHERE userId = $u;
       SELECT VALUE id FROM source_connection WHERE userId = $u;`,
      { u: userId },
    );
    const connIds = conns ?? [];
    const [
      items,
      grants,
      states,
      idempotency,
      consents,
      contests,
      observations,
      readings,
      ages,
      guardians,
      risks,
      voiceReadings,
    ] = await db.query<
      [
        unknown[],
        unknown[],
        unknown[],
        unknown[],
        unknown[],
        unknown[],
        unknown[],
        unknown[],
        unknown[],
        unknown[],
        unknown[],
        unknown[],
      ]
    >(
      `SELECT VALUE id FROM source_item WHERE userId = $u OR connectionId INSIDE $conns;
       SELECT VALUE id FROM source_oauth_grant WHERE userId = $u;
       SELECT VALUE id FROM source_oauth_state WHERE userId = $u;
       SELECT VALUE id FROM idempotency_key WHERE userId = $u;
       SELECT VALUE id FROM consent_record WHERE userId = $u;
       SELECT VALUE id FROM affect_contest WHERE userId = $u;
       SELECT VALUE id FROM affect_observation WHERE userId = $u;
       SELECT VALUE id FROM affect_reading WHERE userId = $u;
       SELECT VALUE id FROM user_age WHERE userId = $u;
       SELECT VALUE id FROM guardian_link WHERE userId = $u;
       SELECT VALUE id FROM risk_signal WHERE userId = $u;
       SELECT VALUE id FROM voice_affect_reading WHERE userId = $u;`,
      { u: userId, conns: connIds },
    );
    const account = [
      ...(links ?? []),
      ...(items ?? []),
      ...connIds,
      ...(grants ?? []),
      ...(states ?? []),
      // Stored write responses (0179) of requests made for this user.
      ...(idempotency ?? []),
      // #909 (0187): the person's consents and the inferences they contested.
      ...(consents ?? []),
      ...(contests ?? []),
      // #909 (0188): how the person seemed to feel, and which turns were read.
      ...(observations ?? []),
      ...(readings ?? []),
      // #916 (0189): age assurance and the guardian reference.
      ...(ages ?? []),
      ...(guardians ?? []),
      // #916 (0190): risk signals read from the person's words.
      ...(risks ?? []),
      // #916 (0192): which of the person's recordings voice affect read.
      ...(voiceReadings ?? []),
    ];
    // #916 (0190): the safety protocol record keeps its identifier-free
    // counts (the law's report) — the person is removed from it, not the rows.
    await db.query(
      `LET $events = (SELECT VALUE id FROM safety_event WHERE userId = $u);
       UPDATE $events SET userId = NONE;`,
      { u: userId },
    );
    const memoryFiles = files ?? [];
    if (memoryFiles.length > 0) await db.query(`DELETE $ids`, { ids: memoryFiles });
    if (account.length > 0) await db.query(`DELETE $ids`, { ids: account });
    return { memoryFilesDeleted: memoryFiles.length, accountRowsDeleted: account.length };
  }

  /**
   * Experience memory (0205, #1059): the tasks the user's agents recorded
   * (agent_experience, run rows included: forget is run-blind) and the
   * strategies distilled for them (strategy_memory rows stamped with the
   * user; admin rows carry no user and tenant-shared client rows were
   * distilled only from experiences shared at write time). Select ids,
   * then DELETE by id: the 3.2.4 planner rule this cascade keeps everywhere.
   */
  private async eraseExperience(db: QueryHandle, userId: string): Promise<number> {
    const own = experienceOwnerCondition('u');
    const [experiences, strategies] = await db.query<[unknown[], unknown[]]>(
      `SELECT VALUE id FROM agent_experience WHERE ${own};
       SELECT VALUE id FROM strategy_memory WHERE ${own};`,
      { u: userId },
    );
    const clientRows = await this.eraseClientStrategies(db, {
      userId,
      experienceIds: experiences ?? [],
    });
    const ids = [...(experiences ?? []), ...(strategies ?? [])];
    if (ids.length > 0) await db.query(`DELETE $ids`, { ids });
    return ids.length + clientRows;
  }

  /**
   * Client strategies (0206, #1059 N+1; maintainer decision 2). The user's
   * own client_strategy rows go. Every tenant-shared strategy that cites
   * one of the user's experiences is recomputed without them
   * (planSharedStrategyForget): retired (deleted) when its text was written
   * from any of their experiences or no supporter remains,
   * otherwise their ids are dropped and nSupport recounted. Nothing of the
   * forgotten user survives in a strategy. Ids first, then by id: the 3.2.4
   * planner rule this cascade keeps everywhere. Returns the rows deleted.
   */
  private async eraseClientStrategies(
    db: QueryHandle,
    args: { userId: string; experienceIds: unknown[] },
  ): Promise<number> {
    const own = experienceOwnerCondition('u');
    const [owned] = await db.query<[unknown[]]>(
      `SELECT VALUE id FROM client_strategy WHERE ${own}`,
      { u: args.userId },
    );
    let plan: ForgetPlan = { retire: [], recount: [] };
    if (args.experienceIds.length > 0) {
      const [citing] = await db.query<[CitingRow[]]>(
        `SELECT id, sourceExperienceIds, textExperienceIds FROM client_strategy
          WHERE ${sharedStrategiesCiting('xs')}`,
        { xs: args.experienceIds },
      );
      plan = planSharedStrategyForget(
        (citing ?? []).map((r) => ({
          id: String(r.id),
          sourceExperienceIds: (r.sourceExperienceIds ?? []).map(String),
          textExperienceIds: (r.textExperienceIds ?? []).map(String),
        })),
        args.experienceIds.map(String),
      );
    }
    for (const r of plan.recount) {
      await db.query(
        `UPDATE $id SET sourceExperienceIds = $keep, nSupport = $n, updatedAt = time::now()`,
        {
          id: new StringRecordId(r.id),
          keep: r.sourceExperienceIds.map((x) => new StringRecordId(x)),
          n: r.nSupport,
        },
      );
    }
    const gone = [...(owned ?? []), ...plan.retire.map((id) => new StringRecordId(id))];
    if (gone.length > 0) await db.query(`DELETE $ids`, { ids: gone });
    return gone.length;
  }

  /**
   * The document cascade. Sequence per exclusive doc: provenance flag
   * FIRST, then the batched chunk drain + header purge (a mid-failure
   * rests in the defined purgeContent state), then the bounded identity
   * rows — candidates, indexer_runs, headers — by pre-selected ids
   * (3.2.4 planner contract, see document-purge.util).
   *
   * Two seeds (see the file docblock's HONEST LIMITS): the fact-mediated
   * predicate (0108) plus the user's COLUMN-scoped documents (0128) — a
   * user-scoped mention that committed zero facts still left its text in
   * source_document/source_chunk, unreachable fact-mediatedly.
   */
  /**
   * The user's orchestration runs (#1043, 0203): the row holds the run's
   * purpose text, so it goes with the user; its scratch rows carry the
   * userId and fall to the fact/entity/episode deletes. Ids first, then
   * DELETE $ids (the 3.2.4 DELETE-through-index trap noted above). The
   * coverage gate missed this table because 0203 aligns
   * `userId       ON agent_run`.
   */
  private async deleteUserRuns(db: QueryHandle, userId: string): Promise<void> {
    const owned = runsOwnedBy(userId);
    const [runIds] = await db.query<[unknown[]]>(
      `SELECT VALUE id FROM agent_run WHERE ${owned.clause}`,
      owned.params,
    );
    if (Array.isArray(runIds) && runIds.length > 0) {
      await db.query(`DELETE $ids`, { ids: runIds });
    }
  }

  private async cascadeDocuments(
    db: QueryHandle,
    userId: string,
  ): Promise<{
    purgedSourceChunks: number;
    docRows: { candidates: number; indexerRuns: number; docs: number };
  }> {
    const [userDocIdRows] = await db.query<[unknown[]]>(
      `SELECT VALUE id FROM source_document WHERE userId = $u`,
      { u: userId },
    );
    const docPlan = await planDocumentCascade(
      db,
      {
        predicate: 'userId = $u',
        params: { u: userId },
      },
      { seedDocIds: ((userDocIdRows as unknown[]) ?? []).map(String) },
    );
    const purgedSourceChunks = await purgeExclusiveDocContent(db, docPlan);
    const docRows = await deleteDocumentIdentityRows(db, docPlan.exclusiveDocRefs);
    return { purgedSourceChunks, docRows };
  }

  /**
   * Semantic beliefs (0120): a belief ALWAYS carries the single-user
   * scope of its scenes (the promotion skips mixed-user/legacy scene
   * groups fail-closed, #387), so the userId leg is the primary erase;
   * the sourceSceneIds leg defensively catches any belief referencing a
   * scene dying in this cascade (erasure wins over retention —
   * CONTAINSANY over an empty ref list matches nothing, so the userId
   * leg carries a scene-less cascade). Runs UNCONDITIONALLY — rows
   * written while SCENES_BELIEF_PROMOTION was on must stay erasable
   * after it is off (the EVIDENCE_SUBSTRATE_ENABLED precedent).
   */
  private async collectBeliefIds(
    db: { query: <T>(sql: string, params?: Record<string, unknown>) => Promise<T> },
    userId: string,
    sceneIds: string[],
  ): Promise<string[]> {
    const [rows] = await db.query<[unknown[]]>(
      `SELECT VALUE id FROM semantic_belief
        WHERE userId = $u OR sourceSceneIds CONTAINSANY $scenes`,
      {
        u: userId,
        scenes: [...new Set(sceneIds)].map((id) => new StringRecordId(id)),
      },
    );
    return ((rows as unknown[]) ?? []).map(String);
  }

  /**
   * Two-step leg of the belief erase (0120 pins a repo-wide
   * `DELETE semantic_belief WHERE` prohibition — the 3.2.4 planner
   * class): the ids were pre-collected by collectBeliefIds.
   */
  private async eraseBeliefRows(
    db: { query: <T>(sql: string, params?: Record<string, unknown>) => Promise<T> },
    beliefIds: string[],
  ): Promise<void> {
    if (beliefIds.length === 0) return;
    await db.query(`DELETE $ids`, {
      ids: beliefIds.map((id) => new StringRecordId(id)),
    });
  }

  /**
   * Evidence substrate (0109/0122), grant-aware. Ownership lives in
   * evidence_grant rows; the asset row is content identity (byteHash
   * UNIQUE). Erasure order:
   *   1. HARD-DELETE the user's grant rows — live AND revoked, both name
   *      the erased principal (administrative revokeGrant keeps rows for
   *      audit; GDPR must not).
   *   2. Candidate assets = those grants' assets ∪ the legacy
   *      `userId = $u` stamp (pre-0122-backfill belt-and-braces).
   *   3. Candidates with ZERO live grants remaining are SOLE-OWNED and
   *      die exactly like before: blob refs into the durable
   *      evidence_blob_gc outbox (0114) BEFORE the rows go, then
   *      representations → fragments → residual (revoked) grant rows →
   *      assets, then best-effort blob deletes.
   *   4. Candidates with live grants remaining SURVIVE whole — asset,
   *      fragments, representations, and blob all stay: they ground the
   *      other owners' citations. Only the legacy userId stamp is
   *      scrubbed where it names the erased user — the 0108/#384
   *      EXCLUSIVE-document semantics applied to bytes, documented in
   *      the 0122 header.
   * LET/SELECT-ids-then-DELETE-by-ids everywhere, NOT `DELETE … WHERE`:
   * the fragment/representation/grant WHEREs traverse indexed record
   * fields — the reproduced 3.2.4 planner no-op class (see the
   * memory_outcome comment in forgetUser). Blobs go AFTER the rows (an
   * aborted cascade must not leave rows pointing at deleted bytes): an
   * immediate failure remains queued for the nightly reconciliation pass.
   */
  private async eraseEvidenceRows(
    db: { query: <T>(sql: string, params?: Record<string, unknown>) => Promise<T> },
    companyId: string,
    userId: string,
  ): Promise<{
    evidenceAssetsDeleted: number;
    evidenceFragmentsDeleted: number;
    representationsDeleted: number;
    evidenceGrantsDeleted: number;
  }> {
    // 1. The user's own grant rows, collected then hard-deleted by ids.
    const [grantRows] = await db.query<[Array<{ id: unknown; assetId: unknown }>]>(
      `SELECT id, assetId FROM evidence_grant WHERE ownerKind = 'user' AND ownerId = $u`,
      { u: userId },
    );
    const userGrants = (grantRows as Array<{ id: unknown; assetId: unknown }>) ?? [];
    if (userGrants.length > 0) {
      await db.query(`DELETE $ids RETURN BEFORE`, { ids: userGrants.map((g) => g.id) });
    }
    // 2. Candidate assets: grant-referenced ∪ legacy-stamped.
    const [legacyIdRows] = await db.query<[unknown[]]>(
      `SELECT VALUE id FROM evidence_asset WHERE userId = $u`,
      { u: userId },
    );
    const candidates = new Map<string, unknown>();
    for (const g of userGrants) candidates.set(String(g.assetId), g.assetId);
    for (const id of (legacyIdRows as unknown[]) ?? []) candidates.set(String(id), id);
    const candidateIds = [...candidates.values()];
    if (candidateIds.length === 0) {
      return {
        evidenceAssetsDeleted: 0,
        evidenceFragmentsDeleted: 0,
        representationsDeleted: 0,
        evidenceGrantsDeleted: userGrants.length,
      };
    }
    // 3. Classify: the user's grants are already gone, so any live grant
    // left on a candidate belongs to ANOTHER owner — that asset survives.
    const [liveRows] = await db.query<[unknown[]]>(
      `SELECT VALUE assetId FROM evidence_grant
        WHERE assetId INSIDE $ids AND revokedAt = NONE`,
      { ids: candidateIds },
    );
    const stillOwned = new Set(((liveRows as unknown[]) ?? []).map(String));
    const dyingIds = candidateIds.filter((id) => !stillOwned.has(String(id)));
    const survivorIds = candidateIds.filter((id) => stillOwned.has(String(id)));
    // 4. Survivors: content survives for other owners; the erased user's
    // grant and identity stamp are gone — the #384 exclusive-document
    // semantics applied to bytes. Targeted UPDATE by explicit ids.
    if (survivorIds.length > 0) {
      await db.query(`UPDATE $ids SET userId = NONE WHERE userId = $u`, {
        ids: survivorIds,
        u: userId,
      });
    }
    // 5. Sole-owned assets die exactly like pre-0122: refs first (the
    // row is the only pointer), then rows, then blobs. Processing runs
    // (0121) key off assetId only — no ordering hazard with the
    // repr/frag legs; reprs-before-frags stays exactly as is. Runs on
    // SURVIVING shared assets stay too: lineage is asset-scoped, like
    // the fragments it produced.
    // Scene-evidence zoom edges (0123): a dying asset/fragment is a
    // possible reconstructed_from edge TARGET whose scene may SURVIVE
    // this cascade (a scene without this user's turns can still
    // reference this user's evidence), so the out-side leg runs here,
    // keyed on the same pre-collected dying ids, BEFORE the endpoint
    // rows die. Two-step LET-select-ids → DELETE (the 0116 planner
    // no-op idiom); runs UNCONDITIONALLY (the
    // EVIDENCE_SUBSTRATE_ENABLED precedent).
    let deleted = { reprs: 0, frags: 0, assets: 0 };
    let storageRefs: string[] = [];
    if (dyingIds.length > 0) {
      const [refRows] = await db.query<[unknown[]]>(
        `SELECT VALUE storageRef FROM evidence_asset
          WHERE id INSIDE $ids AND storageRef != NONE`,
        { ids: dyingIds },
      );
      storageRefs = [...new Set(((refRows as unknown[]) ?? []).map(String))];
      if (storageRefs.length > 0) {
        await db.query(`INSERT INTO evidence_blob_gc $rows`, {
          rows: storageRefs.map((storageRef) => ({ storageRef, reason: 'user_forget' })),
        });
      }
      const [, , , , , , , reprsGone, fragsGone, , assetsGone] = await db.query<
        [
          unknown,
          unknown,
          unknown,
          unknown,
          unknown,
          unknown[],
          unknown[],
          unknown[],
          unknown[],
          unknown[],
          unknown[],
        ]
      >(
        `LET $fragIds = (SELECT VALUE id FROM evidence_fragment WHERE assetId INSIDE $assetIds);
         LET $reprIds = (SELECT VALUE id FROM derived_representation
           WHERE subjectId INSIDE $assetIds OR subjectId INSIDE $fragIds);
         LET $residualGrantIds = (SELECT VALUE id FROM evidence_grant WHERE assetId INSIDE $assetIds);
         LET $runIds = (SELECT VALUE id FROM processing_run WHERE assetId INSIDE $assetIds);
         LET $supEvIds = (SELECT VALUE id FROM memory_support
           WHERE out INSIDE $assetIds OR out INSIDE $fragIds);
         DELETE $supEvIds;
         DELETE $runIds RETURN BEFORE;
         DELETE $reprIds RETURN BEFORE;
         DELETE $fragIds RETURN BEFORE;
         DELETE $residualGrantIds RETURN BEFORE;
         DELETE $assetIds RETURN BEFORE;`,
        { assetIds: dyingIds },
      );
      deleted = {
        reprs: ((reprsGone as unknown[]) ?? []).length,
        frags: ((fragsGone as unknown[]) ?? []).length,
        assets: ((assetsGone as unknown[]) ?? []).length,
      };
      // Access audit (0125): the raw-read trail dies with its asset —
      // this cascade is one of the two places assets die (the other,
      // retention/quarantine whole-asset death, carries its own leg in
      // purgeAssetDependents). evidence_access keys the asset as a plain
      // STRING (audit rows must not dangle), so match the stringified
      // ids; SURVIVING shared assets keep their trail — it names the
      // ACCESSOR's hashed key, not the erased owner. LET-select-ids →
      // DELETE, the 3.2.4 planner discipline like every leg above.
      await db.query(
        `LET $accessIds = (SELECT VALUE id FROM evidence_access WHERE assetId INSIDE $strs);
         DELETE $accessIds RETURN BEFORE;`,
        { strs: dyingIds.map(String) },
      );
    }
    let blobFailures = 0;
    for (const ref of storageRefs) {
      const ok = (await this.evidence?.deleteBlobBestEffort(ref)) ?? false;
      if (!ok) {
        blobFailures++;
        continue;
      }
      const [gcIds] = await db.query<[unknown[]]>(
        `SELECT VALUE id FROM evidence_blob_gc WHERE storageRef = $ref`,
        { ref },
      );
      if (((gcIds as unknown[]) ?? []).length > 0) {
        await db.query(`DELETE $ids`, { ids: gcIds });
      }
    }
    if (blobFailures > 0) {
      this.logger.error(
        `user forget ${companyId}/${userId}: ${blobFailures}/${storageRefs.length} evidence blob delete(s) failed — queued for durable retry`,
      );
    }
    return {
      evidenceAssetsDeleted: deleted.assets,
      evidenceFragmentsDeleted: deleted.frags,
      representationsDeleted: deleted.reprs,
      evidenceGrantsDeleted: userGrants.length,
    };
  }
}
