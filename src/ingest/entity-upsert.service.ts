import { Injectable, Logger, Optional } from '@nestjs/common';
import { StringRecordId, Surreal } from 'surrealdb';
import {
  dbCreate,
  queryFirst,
  queryRows,
  retryOnUniqueViolation,
  runTransaction,
} from '../db/surreal.service';
import { EntityResolverService } from './entity-resolver.service';
import { EmbedderService } from '../ai/embedder.service';
import { EntityRef, IngestFactDto } from './dto/ingest-fact.dto';
import { externalRefKey, idTailOf, scopedRefKey } from './ingest-utils';
import { isUserEntityRef } from './user-entity';
import { isCodeSymbolShaped, pathNeedlesForSymbol, symbolAliasForPath } from './code-alias';
import { scopeForUser } from '../auth/scope-tags';
import { scopeFenceSql } from '../auth/scope-visibility';
import { envFlagEnabled, envFlagNotDisabled } from '../common/env-validation';
import { analyzeConfusables } from '../common/text-sanitizer';
import { nameKey, nameKeysFor } from '../common/name-key';
import { traceArtifact } from '../common/debug-trace';
import { isPronounReference } from '../common/coreference';
import { entityTypeFields, normalizeEntityType } from '../common/entity-types';
import type { ParticipantHint } from './participants';
import { recordIdOf } from '../db/record-key';
import { runFence } from '../auth/run-scope';

/**
 * Leading English articles the extractor inconsistently keeps on coined
 * entity names. Only these three: any longer list drifts into semantic
 * guessing ("some", "that") the reuse fence must not do.
 */
const LEADING_ARTICLE_RE = /^(?:the|a|an)\s+/;

/**
 * Article-variant expansion for the INGEST_ARTICLE_NORMALIZATION lookup
 * (pure, exported for tests): all leading-article forms of a lowercased
 * name OTHER than the name itself (the exact form was already tried by
 * step 2). "the office lease" → ["office lease", "a office lease",
 * "an office lease"]; "office lease" → ["the office lease", …]. A name
 * that IS just an article ("the") expands to nothing. Grammatical
 * a-vs-an misuse is deliberately included — the goal is recall on
 * variants of the SAME words, and the IN-lookup can only hit names that
 * actually exist.
 */
export function articleNameVariants(nameLc: string): string[] {
  const stripped = nameLc.replace(LEADING_ARTICLE_RE, '').trim();
  if (stripped === '' || stripped === nameLc.trim()) {
    const base = stripped === '' ? null : stripped;
    if (base === null) return [];
    return ['the', 'a', 'an'].map((art) => `${art} ${base}`);
  }
  const out = [stripped];
  for (const art of ['the', 'a', 'an']) {
    const variant = `${art} ${stripped}`;
    if (variant !== nameLc.trim()) out.push(variant);
  }
  return out;
}

/**
 * The names a participant's entity is born with when the hint mints it:
 * the caller's display name first (canonical), then the mention's own
 * forms — unless the mention is a bare pronoun, which is why the hint
 * fired and names nothing. Pure, exported for tests.
 */
export function participantSurfaces(
  e: { name: string; canonical?: string | undefined },
  hint: { name?: string | undefined },
): { canonical: string; aliases: string[] } {
  const pronoun = isPronounReference(e.name);
  const forms = [hint.name, pronoun ? undefined : e.canonical, pronoun ? undefined : e.name]
    .map((n) => n?.trim())
    .filter((n): n is string => !!n);
  const canonical = forms[0] ?? e.canonical ?? e.name;
  return { canonical, aliases: [...new Set(forms.length > 0 ? forms : [canonical])] };
}

/**
 * Entity-resolution slice of the ingest pipeline: turn a caller-supplied
 * reference (externalRef / canonical name / bare entityId) into a concrete
 * knowledge_entity id, minting one when absent. Every method takes the live
 * `db` from the surrounding `withCompany` session, so this service carries no
 * SurrealService dep of its own — only the optional inline resolver.
 *
 * Shared by all three ingest paths: typed fact (resolveOrCreateEntity),
 * mention (resolveOrCreateNamedEntity), and link (resolveOrCreateBareRef).
 *
 * Plus ONE non-minting reader — `resolveExistingByName` — for DERIVED
 * surfaces that must point at entities the graph already knows without
 * ever creating one (the scene plane's 0106 `entityIds` backlinks). It
 * shares this service precisely so there is one place where the corpus's
 * naming conventions (exact canonical/alias, leading articles, code
 * path↔symbol) are interpreted, instead of a second, drifting copy.
 */
/** The rung of the naming ladder that settled an entity — see the trace
 *  artifact `ingest.entity.resolution`. */
type ResolutionStep =
  'hint' | 'known' | 'exact' | 'article-variant' | 'translit' | 'code-alias' | 'judge' | 'created';

@Injectable()
export class EntityUpsertService {
  private readonly logger = new Logger(EntityUpsertService.name);

  constructor(
    // @Optional: when the resolver isn't wired (or its flag is off), the
    // mention path simply skips inline resolution and creates new as before.
    @Optional() private readonly entityResolver?: EntityResolverService,
    // @Optional for the same reason: a caller without an embedder still
    // mints entities, they just carry no name embedding and are not
    // candidates for the embedding scans until the backfill runs.
    @Optional() private readonly embedder?: EmbedderService,
  ) {}

  /**
   * Resolve an entity by externalRef, creating it if absent. Atomic against
   * concurrent ingests — relies on UNIQUE on entity_external_ref.key. The
   * pattern is: indexed read first (the common path), and on miss enter a
   * transaction that re-reads under tx scope and creates both rows or neither.
   * On a unique violation (another caller created the same ref between our
   * read and write) we retry; the next read finds the row.
   */
  async resolveOrCreateEntity(db: Surreal, dto: IngestFactDto, userId?: string): Promise<string> {
    if ('entityId' in dto.entityRef && dto.entityRef.entityId) {
      // A bare entityId attaches to that entity whatever its scope — the
      // trusted caller can put a personal fact on a shared entity.
      return dto.entityRef.entityId;
    }
    const ref = dto.entityRef as { vertical: string; id: string };
    // IDENTITY IS TENANT-WIDE; SCOPE IS ON THE FACT. A (vertical, id)
    // reference names one thing for the whole tenant — the same node the
    // mention path resolves "Meridian" to — and a user's fact about it
    // is personal by its own userId (0055), not by living on a private
    // copy of the node. The one reference that IS private is the user's
    // own (`user:<userId>`): nobody else refers to it, so its key folds
    // the scope and the node carries it.
    //
    // Until 2026-09-20 every scoped ref minted its own copy
    // (`<key>::u::<user>`), which split one referent across two nodes:
    // the copy held the record_fact history, the tenant node the
    // mention facts, and the conflict machinery, the timeline and the
    // connections each saw half (memfit D2/D6 — "old value missing from
    // history", "no competing group"). ScopedEntityConsolidationService
    // folds the legacy copies back.
    const own = isUserEntityRef(ref, userId);
    const refKey = own
      ? scopedRefKey(ref.vertical, ref.id, userId)
      : externalRefKey(ref.vertical, ref.id);
    return this.upsertEntityByExternalRef(db, refKey, {
      factory: () => ({
        // The user's own node is a person, whatever else the reference
        // names is unknown here (0195: it used to be `other` too).
        type: own ? 'person' : 'other',
        canonicalName: ref.id,
        externalRefs: { [refKey]: ref.id },
        // G6 step 1: the user's own node carries the scope as userId +
        // scope tag (0093); every other reference mints tenant-global.
        ...(own && userId ? { userId, scope: scopeForUser(userId) } : {}),
      }),
      // The ref id IS a name the caller chose for this thing; if the
      // graph already knows exactly that name (tenant-global — the
      // lookup pins `userId IS NONE`, so nobody's private node is ever
      // adopted), it is the same thing. Not for the user's own node: its
      // identity is the key, never a name.
      ...(own ? {} : { adopt: () => this.adoptByReferenceId(db, ref.id) }),
    });
  }

  /**
   * `adopt` is the identity check that used to be missing here. The
   * external-ref key is the ONLY thing this path consulted, so a
   * structured `entityRef {vertical, id}` minted a brand-new entity even
   * when the tenant already knew that exact name — the two ingest paths
   * used different identity keys and never met. Measured: one tenant
   * holding `Meridian` (coined by extraction) AND `meridian` (minted by
   * `/v1/ingest/fact` with `id: 'meridian'`) as separate entities, with
   * the payout-cutoff facts split across both, which is why the
   * competing-facts surface could not find the disagreement it was
   * holding.
   *
   * On a miss, an adopted id gets ONLY the ref row — the existing entity
   * is left exactly as it is (its canonicalName is never rewritten, the
   * `resolveExistingByName` rule). Returning null keeps the historical
   * mint. The lookup itself is unique-match-only and scope-fenced, so an
   * ambiguous or cross-scope name adopts nothing.
   */
  async upsertEntityByExternalRef(
    db: Surreal,
    key: string,
    opts: { factory: () => Record<string, unknown>; adopt?: () => Promise<string | null> },
  ): Promise<string> {
    // SurrealDB v2.2.8 surfaces concurrent UNIQUE-key CREATEs as either
    // a unique-index violation or a commit-time read/write conflict;
    // both are caught by retryOnUniqueViolation. The retry's second
    // SELECT picks up the racing committer's row.
    return retryOnUniqueViolation(async () => {
      const fast = await this.lookupExternalRef(db, key);
      if (fast) return fast;

      const adopted = opts.adopt ? await opts.adopt() : null;
      if (adopted) {
        // Ref row only. A UNIQUE violation here means a concurrent caller
        // claimed the same key — retryOnUniqueViolation re-reads it.
        await dbCreate(db, 'entity_external_ref', { key, entity: new StringRecordId(adopted) });
        return adopted;
      }

      const content = opts.factory();
      const result = await runTransaction<{ id: unknown } | null>(db, (tx) => {
        tx.bind('content', content);
        tx.bind('key', key);
        tx.add('LET $new = (CREATE ONLY knowledge_entity CONTENT $content)');
        tx.add('CREATE entity_external_ref CONTENT { key: $key, entity: $new.id }');
        tx.add('RETURN $new');
      });
      return String(result?.id);
    });
  }

  /**
   * The entity a reference key names — FOLLOWING the merge chain.
   *
   * A reference row keeps pointing at the entity it was created for, and an
   * `identity_of` merge only stamps `mergedInto` on that entity. Without the
   * hop, every write arriving through the loser's key after the merge landed
   * on a husk that every read filters out (`mergedInto IS NONE`): the ingest
   * answered 201, the fact was stored, and nothing could ever serve it. The
   * chain is walked server-side, bounded at 32 hops like the cycle guard in
   * 0037, so a chain of merges resolves in one round trip.
   */
  private async lookupExternalRef(db: Surreal, key: string): Promise<string | null> {
    const row = await queryFirst<{ entity: unknown; chain?: unknown }>(
      db,
      // ONE statement: a LET + RETURN pair is a multi-statement query, and on
      // this path (inside the ref-upsert retry, next to the RELATE) 3.2.4
      // answered it with "read or write conflict" — a 500 on every link.
      `SELECT entity, entity.{1..32+collect}.mergedInto AS chain
         FROM entity_external_ref WHERE key = $key LIMIT 1`,
      { key },
    );
    if (!row?.entity) return null;
    const chain = Array.isArray(row.chain) ? row.chain : [];
    const survivor = chain.length > 0 ? chain[chain.length - 1] : row.entity;
    return String(survivor);
  }

  async resolveOrCreateNamedEntity({
    db,
    e,
    hint,
    _contextRef,
    incomingFacts = [],
    prejudged,
    onStep,
  }: {
    db: Surreal;
    e: {
      name: string;
      type: string;
      /** The type as extracted, when an upstream normaliser folded it (0195). */
      typeRaw?: string | undefined;
      canonical?: string | undefined;
      known?: string | undefined;
      /** Known entities the extractor saw under this name and did not pin (ExtractedEntity.declined). */
      declined?: string[] | undefined;
    };
    hint: ParticipantHint | undefined;
    _contextRef: { vertical: string };
    incomingFacts?: string[];
    /**
     * The judge's verdict for this mention, asked ahead (prejudge) while
     * the other mentions of the same document were being judged too. Used
     * in place of asking again at step 3 — valid only while nothing was
     * created since it was asked, which the caller guarantees.
     */
    prejudged?: Promise<string | null> | undefined;
    /** Which rung resolved the mention — `created` means a new entity exists now. */
    onStep?: ((step: ResolutionStep) => void) | undefined;
  }): Promise<string> {
    // INGEST_CONFUSABLES_CHECK (Tier 3, default on): a homoglyph/mixed-
    // script RISK SIGNAL over the entity name, logged for review. It NEVER
    // blocks resolution and NEVER auto-merges — off ⇒ nothing computed.
    this.flagConfusables(e.name);

    // Every exit of the ladder names the rung it took. A trace that shows
    // "Артём Соколов → knowledge_entity:x" without saying whether that was
    // an exact hit, a transliteration key or a judge's verdict cannot be
    // audited, and this ladder is where cross-script identity is decided.
    const resolved = (step: ResolutionStep, entityId: string): string => {
      onStep?.(step);
      traceArtifact('ingest.entity.resolution', {
        name: e.name,
        type: normalizeEntityType(e.type),
        step,
        entityId,
      });
      return entityId;
    };

    // 1. Caller hint wins — same atomic upsert as fact ingest. The
    // user's own reference (participants.ts) carries the user's scope:
    // its key is the scoped one and the entity is personal (0055), the
    // same node a typed fact on {vertical: 'user', id: <userId>} lands on.
    if (hint) {
      const hintKey = scopedRefKey(hint.vertical, hint.id, hint.userId);
      // The participant's name is the caller's and authoritative; the
      // mention that anchored here is a surface of it — or a pronoun,
      // which names nothing (isPronounReference) and is kept off the
      // entity. Without a caller name the mention's own form stands.
      const named = participantSurfaces(e, hint);
      const id = await this.upsertEntityByExternalRef(db, hintKey, {
        factory: () => ({
          ...entityTypeFields(e.type, e.typeRaw),
          canonicalName: named.canonical,
          aliases: named.aliases,
          nameKeys: nameKeysFor(named.aliases),
          externalRefs: { [hintKey]: hint.id },
          ...(hint.userId ? { userId: hint.userId, scope: scopeForUser(hint.userId) } : {}),
        }),
        // Same identity check as the structured path: a hint says WHICH
        // key to file this under, not that the name is new. Without it
        // step 2's canonical-name match — the thing that would have found
        // the existing entity — is skipped whenever a hint is present.
        // Tenant-global hints only — a scoped ref never adopts a shared
        // node (the resolveOrCreateEntity rule).
        ...(hint.userId === undefined
          ? { adopt: () => this.resolveExistingByName(db, { name: e.canonical ?? e.name }) }
          : {}),
      });
      await this.nameParticipant(db, id, hint);
      return resolved('hint', id);
    }

    // 1a. The extractor's own pin (memory context): the mention was
    // written with the entity in front of it and refers to it by
    // handle — "Ana" after "Ana Costa", "Rui" after "Rui Almeida", a
    // transliteration, a role the conversation tied to them. That is
    // the resolution decision, made where the sentence was read; the
    // ladder below exists for mentions the memory did not hold. The
    // row is re-read so a stale or merged id cannot be filed under.
    if (e.known) {
      const pinned = await this.followKnown(db, e.known);
      if (pinned) {
        await this.stampNameKeys(db, pinned, [e.name, e.canonical]);
        // The surface form that named it this time becomes an alias, so
        // the next exact lookup hits without a model in the loop.
        await this.stampAlias(db, pinned, e.name);
        return resolved('known', pinned);
      }
    }

    // 2, 2a, 2a-bis. The deterministic name rungs (exact, article variant,
    // transliterated key). `distinct` means the mention's facts contradicted
    // every entity carrying its very name (#815): it is someone else who
    // shares the name, and it is created below without consulting the
    // remaining rungs — they would only find the same entities again.
    const byName = await this.resolveByNameRungs(db, { e, incomingFacts });
    if (byName && byName !== 'distinct') return resolved(byName.step, byName.id);
    const sameNameDistinct = byName === 'distinct';

    // 2b. Code-identifier alias resolution (INGEST_CODE_ALIAS_RESOLUTION,
    // default off). A module mentioned by file path and by the symbol it
    // defines is ONE entity; the path↔symbol mapping is a deterministic
    // naming convention, so it resolves here — BEFORE the probabilistic
    // inline resolver — with no embeddings and no LLM. On a unique match
    // the existing entity is reused (and the new surface stamped into its
    // aliases); anything ambiguous or not clearly code-shaped falls
    // through to create-new. Same tenant-global fence as step 2.
    const viaCodeAlias = sameNameDistinct ? null : await this.resolveByCodeAlias(db, e);
    if (viaCodeAlias) return resolved('code-alias', viaCodeAlias);

    // 3. Inline entity resolution (graphiti-style, opt-in). Before minting
    // a new entity, look for a near-duplicate that already exists and let
    // an LLM judge confirm same-as using the incoming facts. A confirmed
    // match reuses the existing entity, so the duplicate is never created.
    // Falls through to create-new when disabled, no match, or any error.
    if (!sameNameDistinct && this.entityResolver?.isEnabled()) {
      // The form the entity is known by, not the surface it was mentioned
      // in: the key scans and the judge's name hint work on "Мария
      // Петрова", never on "Марией Петровой".
      const judged = await (prejudged ?? this.prejudge({ db, e, incomingFacts }));
      if (judged) {
        // A verdict the judge has given is a verdict the ladder should
        // not ask for twice. Stamping the new spelling's key means the
        // next mention of it resolves at step 2a-bis, deterministically,
        // instead of paying another candidate scan and LLM call for a
        // question already answered.
        await this.stampNameKeys(db, judged, [e.name, e.canonical]);
        return resolved('judge', judged);
      }
    }

    const aliases = this.seedAliases(e);
    const created = await dbCreate<{ id: unknown }>(db, 'knowledge_entity', {
      // The core type, and what was extracted when it is not that (0195).
      ...entityTypeFields(e.type, e.typeRaw),
      canonicalName: e.canonical ?? e.name,
      aliases,
      // Every spelling this entity is born knowing, keyed by script-folded
      // transliteration so the next script finds it (migration 0148).
      nameKeys: nameKeysFor([e.canonical, ...aliases]),
      // And its name by meaning, for the scans that catch what a string
      // comparison cannot — a name rendered by sound in another script.
      ...(await this.embeddingFor(e.canonical ?? e.name)),
      externalRefs: {},
    });
    return resolved('created', String(created?.id));
  }

  /**
   * The deterministic name rungs of `resolveOrCreateNamedEntity`: a
   * resolved `{ step, id }`, `distinct` when the name matched but the
   * mention's facts contradicted it, or null when no rung matched.
   */
  private async resolveByNameRungs(
    db: Surreal,
    {
      e,
      incomingFacts,
    }: {
      e: {
        name: string;
        type: string;
        canonical?: string | undefined;
        declined?: string[] | undefined;
      };
      incomingFacts: string[];
    },
  ): Promise<{ step: ResolutionStep; id: string } | 'distinct' | null> {
    // 2. Canonical-name match. Hits `entity_canonical_lc_idx` directly
    // via the stored `canonicalNameLc` VALUE field — no per-row
    // `string::lowercase()` evaluation needed. Two concurrent ingests
    // of the same name can still both miss and both create; we accept
    // the rare alias-only dup (same legal entity, two records) since
    // name canonicalisation is heuristic. Identity merge via
    // ingestLink consolidates downstream.
    const target = (e.canonical ?? e.name).toLowerCase();
    // This is the tenant-GLOBAL naming path (mention/document ingest never
    // stamps a userId). Pin `userId IS NONE` so a same-named PERSONAL
    // entity never matches — otherwise global facts attach to a user's
    // private entity and leak its identity (externalRefs, canonicalName)
    // onto the global surface. Mirrors the scope fence on the embedding
    // resolver (entity-resolver.service.ts).
    //
    // A same name is not yet the same person (#815): the rows found here go
    // through `sameName`, which reuses one unless the mention's facts
    // contradict every one of them.
    const nRows = await queryRows<{ id: unknown; canonicalName?: string }>(
      db,
      `SELECT id, canonicalName FROM knowledge_entity
       WHERE (canonicalNameLc = $name
          OR aliases CONTAINS $rawName)
          AND userId IS NONE ${runFence().clause}
       LIMIT 3`,
      { name: target, rawName: e.name },
    );
    if (nRows.length > 0) {
      const id = await this.sameName(db, { e, rows: nRows, incomingFacts });
      if (!id) return 'distinct';
      await this.stampNameKeys(db, id, [e.name, e.canonical]);
      return { step: 'exact', id };
    }

    // 2a. Article-insensitive reuse (INGEST_ARTICLE_NORMALIZATION, default
    // off). The extractor coins entity names with and without a leading
    // English article across turns ("the office lease" vs "office lease"),
    // splitting ONE referent into two entities — and every slot-keyed
    // consumer downstream (conflict formation, timelines, competing pairs)
    // goes blind to the collision. The lookup is widened to the leading-
    // article VARIANTS of the name (stripped + the/a/an re-prefixed); the
    // stored canonicalName is never rewritten, and a UNIQUE match only —
    // two same-named-modulo-article entities existing already is exactly
    // the ambiguity we refuse to guess about. Same tenant-global fence.
    if (envFlagNotDisabled(process.env.INGEST_ARTICLE_NORMALIZATION)) {
      const variants = articleNameVariants(target);
      if (variants.length > 0) {
        const vRows = await queryRows<{ id: unknown }>(
          db,
          `SELECT id FROM knowledge_entity
           WHERE canonicalNameLc IN $variants
             AND userId IS NONE ${runFence().clause}
           LIMIT 2`,
          { variants },
        );
        // A variant the extractor declined is no unique match to take on
        // a name alone (see `sameName`).
        if (vRows.length === 1 && vRows[0] && !e.declined?.includes(String(vRows[0].id))) {
          return { step: 'article-variant', id: String(vRows[0].id) };
        }
      }
    }

    // 2a-bis. Script-independent name match (migration 0148). Step 2 compares
    // surfaces as strings, so it unifies "ACME" with "Acme" and stops at the
    // first change of script: "Иван Петров" shares no character with "Ivan
    // Petrov" and reads as a new entity. Everything past this point used to
    // be the embedding + LLM judge, and measurement says that signal cannot
    // decide a NAME — a different person who shares a given name scores
    // ABOVE most true cross-script pairs, because an embedding measures
    // meaning and a name has none (see common/name-key.ts for the table).
    //
    // So the comparison happens where it belongs: both spellings are
    // transliterated into one script and compared as strings. Deterministic,
    // free, reversible, and right on the exact pair the embedding gets
    // wrong. UNIQUE match only — two entities sharing a key (a person and
    // the company named after them; two real Ivan Petrovs) is an ambiguity,
    // and guessing at it is what this whole ladder refuses to do.
    // An identical key is an identical name, so the same contradiction
    // check as step 2 runs before the unique match is reused.
    const key = nameKey(e.canonical ?? e.name);
    if (key !== '') {
      const kRows = await queryRows<{ id: unknown; canonicalName?: string }>(
        db,
        `SELECT id, canonicalName FROM knowledge_entity
         WHERE nameKeys CONTAINS $key
           AND userId IS NONE ${runFence().clause}
         LIMIT 2`,
        { key },
      );
      if (kRows.length === 1 && kRows[0]) {
        const id = await this.sameName(db, { e, rows: kRows, incomingFacts });
        if (!id) return 'distinct';
        // The new spelling joins the entity's keys, so the NEXT one
        // resolves on the index rather than re-deriving it.
        await this.stampNameKeys(db, id, [e.name, e.canonical]);
        return { step: 'translit', id };
      }
    }
    return null;
  }

  /**
   * Which of the entities found under the mention's very name it is —
   * the first the mention's facts do not contradict (the resolver's
   * `confirmSameName`), or null when they contradict every one. Without a
   * resolver this is the first row, the reuse the ladder always made — the
   * first one the extractor did not decline: a known entity it read the
   * sentence beside and chose not to pin is someone else until facts or a
   * judge say otherwise (ExtractedEntity.declined).
   */
  private async sameName(
    db: Surreal,
    {
      e,
      rows,
      incomingFacts,
    }: {
      e: { name: string; canonical?: string | undefined; declined?: string[] | undefined };
      rows: Array<{ id: unknown; canonicalName?: string }>;
      incomingFacts: string[];
    },
  ): Promise<string | null> {
    const candidates = rows.map((r) => ({
      entityId: String(r.id),
      canonicalName: r.canonicalName,
    }));
    if (!this.entityResolver) {
      return candidates.find((c) => !e.declined?.includes(c.entityId))?.entityId ?? null;
    }
    const outcome = await this.entityResolver.confirmSameName({
      db,
      name: e.canonical ?? e.name,
      candidates,
      incomingFacts,
      declined: e.declined,
    });
    return outcome.kind === 'reuse' ? outcome.entityId : null;
  }

  /**
   * Step 3's question — does a near-duplicate of this mention already
   * exist, per the judge — asked on its own. Read-only (the resolver
   * scans and judges, it writes nothing), so a commit asks it for every
   * mention of a document at once instead of one mention after another;
   * the ladder then consumes the answers in order. Null = no match, the
   * resolver off, or any failure (the ladder then creates, as it would).
   */
  async prejudge(p: {
    db: Surreal;
    e: { name: string; type: string; canonical?: string | undefined };
    incomingFacts?: string[] | undefined;
  }): Promise<string | null> {
    if (!this.entityResolver?.isEnabled()) return null;
    // A mention the deterministic rungs will resolve (exact, alias,
    // article, transliteration, code alias) never reaches the judge in
    // the ladder — asking it ahead would only add judge calls.
    if (
      (await this.resolveExistingByName(p.db, { name: p.e.canonical ?? p.e.name }).catch(
        () => null,
      )) !== null
    ) {
      return null;
    }
    return this.entityResolver
      .resolveByName({
        db: p.db,
        name: p.e.canonical ?? p.e.name,
        type: normalizeEntityType(p.e.type),
        incomingFacts: p.incomingFacts ?? [],
      })
      .catch(() => null);
  }

  /**
   * RESOLVE-ONLY name lookup: the deterministic half of
   * `resolveOrCreateNamedEntity` with the minting, the alias stamping, the
   * merge-log audit and the probabilistic LLM judge all removed. Returns
   * an existing knowledge_entity id or null — it NEVER creates a row and
   * NEVER writes anything at all.
   *
   * WHO NEEDS THIS. A RECONSTRUCTION surface — the scene plane's
   * `entityIds` backlinks (0106, SCENES_ENTITY_LINKS) is the first — wants
   * to point at entities the graph already knows, and must not be able to
   * mint them: a scene is derived from turns that were already ingested,
   * so any entity it legitimately names was already created by the ingest
   * path. Letting a derived pass mint would make a summary a source of
   * truth and would let an LLM's paraphrase of a name ("the Lisbon trip")
   * become a permanent node nothing else references.
   *
   * MATCH LADDER — the same deterministic steps the naming path uses, in
   * the same order, riding the SAME env flags so the corpus's naming
   * conventions are read identically wherever they are read:
   *   1. exact `canonicalNameLc` / `aliases` match;
   *   1-bis. transliterated `nameKeys` match (migration 0148);
   *   2. leading-article variants (INGEST_ARTICLE_NORMALIZATION);
   *   3. code path↔symbol convention (INGEST_CODE_ALIAS_RESOLUTION).
   * The probabilistic step 3 of the naming path (the embedding + LLM judge
   * resolver) is deliberately EXCLUDED: it exists to avoid minting a
   * duplicate at ingest time, and a low-confidence fuse is the wrong
   * trade-off for a backlink nobody asked for.
   *
   * UNIQUE MATCHES ONLY, at every step — including step 1, where the
   * minting path takes `LIMIT 1` because it must produce SOME id. Here two
   * same-named candidates mean the identity is ambiguous, and the honest
   * answer for a backlink is no link at all. `mergedInto IS NONE` excludes
   * entities already folded into another identity.
   *
   * SCOPE (0055 + 0093). `userId` is the scope key of the asking surface
   * when it has exactly ONE; undefined means it has none (or more than
   * one), and then ONLY tenant-global entities are visible — mirroring the
   * `userId IS NONE` pin the naming path uses, so a personal entity can
   * never be linked from a shared row. A scoped caller additionally sees
   * its OWN entities and nobody else's; the 0093 scope-tag fence ANDs
   * alongside (inert while SCOPE_TAGS_ENABLED is off, and it can only ever
   * narrow).
   *
   * NEVER THROWS: any failure returns null. A backlink is an enrichment,
   * never a reason to fail the pass that asked for it.
   */
  async resolveExistingByName(
    db: Surreal,
    e: { name: string },
    opts: { userId?: string | undefined } = {},
  ): Promise<string | null> {
    const raw = e.name.trim();
    if (raw === '') return null;
    const target = raw.toLowerCase();
    const fence = this.readFence(opts.userId);
    try {
      // 1. Exact canonical-name / alias match.
      const exact = await this.uniqueEntity(
        db,
        `SELECT id FROM knowledge_entity
          WHERE (canonicalNameLc = $name OR aliases CONTAINS $rawName)
            AND mergedInto IS NONE
            ${fence.clause}
          LIMIT 2`,
        { name: target, rawName: raw, ...fence.params },
      );
      if (exact) return exact;

      // 1-bis. Script-independent name match (migration 0148). Step 1 is a
      // string comparison and stops at a change of script; this one compares
      // the transliterations, so a scene naming "Иван Петров" can link the
      // entity that was ingested as "Ivan Petrov". Read-only like everything
      // else here — it never stamps a key back.
      const key = nameKey(raw);
      if (key !== '') {
        const viaKey = await this.uniqueEntity(
          db,
          `SELECT id FROM knowledge_entity
            WHERE nameKeys CONTAINS $key
              AND mergedInto IS NONE
              ${fence.clause}
            LIMIT 2`,
          { key, ...fence.params },
        );
        if (viaKey) return viaKey;
      }

      // 2. Leading-article variants (INGEST_ARTICLE_NORMALIZATION).
      if (envFlagNotDisabled(process.env.INGEST_ARTICLE_NORMALIZATION)) {
        const variants = articleNameVariants(target);
        if (variants.length > 0) {
          const viaArticle = await this.uniqueEntity(
            db,
            `SELECT id FROM knowledge_entity
              WHERE canonicalNameLc IN $variants
                AND mergedInto IS NONE
                ${fence.clause}
              LIMIT 2`,
            { variants, ...fence.params },
          );
          if (viaArticle) return viaArticle;
        }
      }

      // 3. Code path↔symbol convention (INGEST_CODE_ALIAS_RESOLUTION).
      return await this.resolveExistingByCodeAlias(db, raw, fence);
    } catch (err) {
      this.logger.warn(
        `[entity.resolve_only] lookup failed for "${raw}": ${(err as Error).message}`,
      );
      return null;
    }
  }

  /**
   * The read fence for a resolve-only lookup: the 0055 userId rule plus
   * the 0093 scope-tag fence. No scope key ⇒ tenant-global rows only (the
   * naming path's `userId IS NONE` pin, verbatim); a scope key ⇒ its own
   * rows too, and never a third party's.
   */
  /**
   * A short mention of a longer known name: "the Ninja" for "Kawasaki
   * Ninja", "ThinkPad" for "ThinkPad X1 Carbon". The ladder above compares
   * whole names, so a later turn that calls a thing by part of its name
   * found nothing, and the memory context showed neither the entity nor
   * its facts — the turn could not supersede "kept in the garage" after
   * "I sold the Ninja" (key-less stand, 2026-10-29). Every word of the
   * mention must be a word of the name (the BM25 matcher is AND over its
   * words); unique matches only, read-only. For the memory context: the
   * extractor still decides whether the mention is that entity.
   */
  async resolveExistingByNamePart(
    db: Surreal,
    e: { name: string },
    opts: { userId?: string | undefined } = {},
  ): Promise<string | null> {
    const raw = e.name.trim();
    if (raw.length < 3) return null;
    const fence = this.readFence(opts.userId);
    try {
      return await this.uniqueEntity(
        db,
        `SELECT id FROM knowledge_entity
          WHERE canonicalName @1@ $name
            AND canonicalNameLc != $lc
            AND mergedInto IS NONE
            ${fence.clause}
          LIMIT 2`,
        { name: raw, lc: raw.toLowerCase(), ...fence.params },
      );
    } catch {
      return null;
    }
  }

  private readFence(userId: string | undefined): {
    clause: string;
    params: Record<string, unknown>;
  } {
    const scope = scopeFenceSql(userId, 'entityScopeTag');
    if (userId === undefined) {
      return { clause: `AND userId IS NONE ${scope.clause}`, params: { ...scope.params } };
    }
    return {
      clause: `AND (userId IS NONE OR userId = $scopeUserId) ${scope.clause}`,
      params: { scopeUserId: userId, ...scope.params },
    };
  }

  /** Run a 2-row probe and return the id only when it is UNAMBIGUOUS. */
  private async uniqueEntity(
    db: Surreal,
    sql: string,
    params: Record<string, unknown>,
  ): Promise<string | null> {
    const rows = await queryRows<{ id: unknown }>(db, sql, params);
    const ids = [...new Set(rows.map((r) => String(r.id)))];
    return ids.length === 1 ? ids[0]! : null;
  }

  /**
   * Read-only twin of `resolveByCodeAlias`: the same deterministic
   * path↔symbol convention, both directions, unique matches only — but it
   * never stamps the new surface into the reused entity's aliases. A
   * derived backlink must not mutate the entity it points at; the alias
   * seeding is the ingest path's job, where the surface was actually
   * observed as a name.
   */
  private async resolveExistingByCodeAlias(
    db: Surreal,
    name: string,
    fence: { clause: string; params: Record<string, unknown> },
  ): Promise<string | null> {
    if (!envFlagEnabled(process.env.INGEST_CODE_ALIAS_RESOLUTION)) return null;
    const symbol = symbolAliasForPath(name);
    if (symbol !== null) {
      return this.uniqueEntity(
        db,
        `SELECT id FROM knowledge_entity
          WHERE (canonicalNameLc = $sym OR aliases CONTAINS $symRaw)
            AND mergedInto IS NONE
            ${fence.clause}
          LIMIT 2`,
        { sym: symbol.toLowerCase(), symRaw: symbol, ...fence.params },
      );
    }
    if (!isCodeSymbolShaped(name)) return null;
    const matched = new Set<string>();
    for (const needle of pathNeedlesForSymbol(name)) {
      const rows = await queryRows<{ id: unknown; canonicalName: string }>(
        db,
        `SELECT id, canonicalName FROM knowledge_entity
          WHERE string::contains(canonicalNameLc, $needle)
            AND mergedInto IS NONE
            ${fence.clause}
          LIMIT $k`,
        { needle, k: 16, ...fence.params },
      );
      for (const r of rows) {
        if (symbolAliasForPath(String(r.canonicalName)) === name) matched.add(String(r.id));
      }
      if (matched.size > 1) break; // already ambiguous — stop scanning
    }
    return matched.size === 1 ? [...matched][0]! : null;
  }

  /**
   * Adoption for a STRUCTURED reference `{vertical, id}`: the id is the name
   * the caller chose for the thing, so the graph's own name index decides
   * whether it already knows it — with ONE exclusion.
   *
   * An external id is not a name. When the only thing tying this id to the
   * candidate is that the candidate was itself minted from ANOTHER vertical's
   * reference spelled the same way, the two are not the same referent:
   * `rent/jonas` and `events/jonas` are two id-spaces that happen to collide
   * on a key. Adopting across that collision fuses two people into a node no
   * reader can take apart again — and it silently turned the operator's own
   * `identity_of` declaration between them into a 400 self-merge, since both
   * ends already resolved to one entity (the nightly quality eval has been
   * failing on exactly that since the adoption rung landed).
   *
   * So adoption needs a name the graph LEARNED — coined by extraction, stated
   * by a `name` fact, carried as an alias — never a sibling key. The check is
   * script-independent (`nameKey`) for the same reason the lookup is: a
   * transliterated key collides just as blindly as an ASCII one.
   */
  private async adoptByReferenceId(db: Surreal, refId: string): Promise<string | null> {
    const candidate = await this.resolveExistingByName(db, { name: refId });
    if (!candidate) return null;
    const token = EntityUpsertService.token(refId);
    const siblings = await this.externalRefIdsOf(db, candidate);
    // `null` = the candidate's keys could not be read. No evidence that this
    // is not a key collision is not evidence that it is a name, so decline.
    if (siblings === null || siblings.some((s) => EntityUpsertService.token(s) === token)) {
      this.logger.log(
        `[entity.adopt_declined] "${refId}" matches ${candidate} only through its own external ` +
          `reference id — an id-space collision is not an identity`,
      );
      return null;
    }
    return candidate;
  }

  /**
   * The ids this entity is externally keyed by (the VALUES of `externalRefs`).
   * `null` when the row could not be read — the caller must not read that as
   * "keyed by nothing".
   */
  private async externalRefIdsOf(db: Surreal, entityId: string): Promise<string[] | null> {
    try {
      const [res] = await db.query<[unknown]>(
        `SELECT VALUE externalRefs FROM ONLY type::record('knowledge_entity', $tail)`,
        { tail: idTailOf(entityId) },
      );
      const refs = (Array.isArray(res) ? res[0] : res) as Record<string, unknown> | undefined;
      if (refs === undefined || refs === null) return [];
      if (typeof refs !== 'object') return [];
      return Object.values(refs).filter((v): v is string => typeof v === 'string');
    } catch (err) {
      this.logger.warn(
        `[entity.adopt] external-ref lookup failed for ${entityId}: ${(err as Error).message}`,
      );
      return null;
    }
  }

  /**
   * The comparison token for an id-space collision check: case- and
   * script-independent, so `Jonas`/`jonas` and `Иван`/`Ivan` collide the same
   * way the name lookup itself does. Falls back to the lowercased raw id for
   * strings `nameKey` cannot key (pure punctuation, digits).
   */
  private static token(raw: string): string {
    return nameKey(raw) || raw.trim().toLowerCase();
  }

  async resolveOrCreateBareRef(db: Surreal, ref: EntityRef): Promise<string> {
    if ('entityId' in ref && ref.entityId) {
      return ref.entityId.includes(':') ? ref.entityId : `knowledge_entity:${ref.entityId}`;
    }
    const r = ref as { vertical: string; id: string };
    const refKey = externalRefKey(r.vertical, r.id);
    return this.upsertEntityByExternalRef(db, refKey, {
      factory: () => ({
        type: 'other',
        canonicalName: r.id,
        externalRefs: { [refKey]: r.id },
      }),
      // Link endpoints get the same identity check: a relation drawn to
      // "meridian" must land on the Meridian the graph already has, or
      // the edge points at a node nothing else references.
      adopt: () => this.adoptByReferenceId(db, r.id),
    });
  }

  /**
   * INGEST_CODE_ALIAS_RESOLUTION (default off): deterministic alias-aware
   * resolution for code identifiers, both directions:
   *   - incoming PATH ("src/gateway/webhook-dispatcher.ts") → derive the
   *     conventional symbol ("WebhookDispatcher") and match it against
   *     existing canonical names / aliases;
   *   - incoming SYMBOL → scan for an existing path-named entity whose
   *     derived symbol equals it exactly.
   * Exact-normalized matches only, and only a UNIQUE match is reused — two
   * distinct candidates mean the identity is ambiguous and a fresh entity
   * is minted instead. CREATION-TIME reuse only: two twins that already
   * exist are never merged retroactively (that stays with the dreams
   * dedup). Scope-local by construction: every query runs on the tenant's
   * own DB (withCompany) and pins `userId IS NONE`, mirroring step 2 — a
   * same-named personal entity never matches. NEVER throws: any failure
   * falls through to create-new, resolution must not block ingest. The
   * flag is read per-call so a live flip lands without restart; off ⇒
   * byte-identical (nothing computed, no extra query).
   */
  private async resolveByCodeAlias(
    db: Surreal,
    e: { name: string; type: string; canonical?: string | undefined },
  ): Promise<string | null> {
    if (!envFlagEnabled(process.env.INGEST_CODE_ALIAS_RESOLUTION)) return null;
    try {
      const target = e.canonical ?? e.name;
      const symbol = symbolAliasForPath(target);
      if (symbol !== null) {
        return await this.reuseSymbolEntityForPath(db, { pathName: target, symbol });
      }
      if (isCodeSymbolShaped(target)) return await this.reusePathEntityForSymbol(db, target);
      return null;
    } catch (err) {
      this.logger.warn(`[ingest.code_alias] resolution failed: ${(err as Error).message}`);
      return null;
    }
  }

  /** Forward direction: an incoming code PATH reuses the entity already
   *  known by the derived symbol (canonical name or alias, exact
   *  normalized match, unique). */
  private async reuseSymbolEntityForPath(
    db: Surreal,
    p: { pathName: string; symbol: string },
  ): Promise<string | null> {
    const { pathName, symbol } = p;
    const rows = await queryRows<{ id: unknown }>(
      db,
      `SELECT id FROM knowledge_entity
        WHERE (canonicalNameLc = $sym OR aliases CONTAINS $symRaw)
          AND userId IS NONE ${runFence().clause}
          AND mergedInto IS NONE
        LIMIT 2`,
      { sym: symbol.toLowerCase(), symRaw: symbol },
    );
    const ids = [...new Set(rows.map((r) => String(r.id)))];
    if (ids.length !== 1) {
      if (ids.length > 1) {
        this.logger.warn(
          `[ingest.code_alias] "${pathName}" derives "${symbol}" but ` +
            `${ids.length} entities carry that name — ambiguous, creating new`,
        );
      }
      return null;
    }
    const entityId = ids[0]!;
    await this.stampAlias(db, entityId, pathName);
    this.logger.log(
      `[ingest.code_alias] reused ${entityId} for path "${pathName}" (symbol "${symbol}")`,
    );
    return entityId;
  }

  /** Reverse direction: an incoming PascalCase SYMBOL reuses the entity
   *  already known by a code path whose derived symbol equals it. Needle
   *  candidates are verified exactly by re-deriving, and only a unique
   *  verified entity is reused. */
  private async reusePathEntityForSymbol(db: Surreal, symbol: string): Promise<string | null> {
    const matched = new Set<string>();
    for (const needle of pathNeedlesForSymbol(symbol)) {
      const rows = await queryRows<{ id: unknown; canonicalName: string }>(
        db,
        `SELECT id, canonicalName FROM knowledge_entity
          WHERE string::contains(canonicalNameLc, $needle)
            AND userId IS NONE ${runFence().clause}
            AND mergedInto IS NONE
          LIMIT $k`,
        { needle, k: 16 },
      );
      for (const r of rows) {
        if (symbolAliasForPath(String(r.canonicalName)) === symbol) matched.add(String(r.id));
      }
      if (matched.size > 1) break; // already ambiguous — stop scanning
    }
    if (matched.size !== 1) {
      if (matched.size > 1) {
        this.logger.warn(
          `[ingest.code_alias] symbol "${symbol}" derives from ${matched.size} ` +
            `existing path entities — ambiguous, creating new`,
        );
      }
      return null;
    }
    const entityId = [...matched][0]!;
    await this.stampAlias(db, entityId, symbol);
    this.logger.log(`[ingest.code_alias] reused ${entityId} for symbol "${symbol}"`);
    return entityId;
  }

  /**
   * The display name a caller gave a participant reaches the entity it
   * anchored: an alias the next exact lookup hits, its transliteration
   * key — and, when the entity was minted from its reference and is still
   * named by the reference id (`canonicalName: ref.id`, the fact path's
   * and the user entity's birth name), the name itself. A reference id is
   * not a name; the first name a caller gives becomes the canonical one.
   * The hint path used to stamp nothing, so a speaker anchored under a
   * ref for months kept the ref id as its name. Idempotent; called from
   * the hint rung here and, for the user's own entity, by
   * UserEntityService when the caller names the user on a turn whose
   * extraction did not pass through the hint (a `known` pin, say).
   */
  async nameParticipant(
    db: Surreal,
    entityId: string,
    hint: { id: string; name?: string | undefined },
  ): Promise<void> {
    const name = hint.name?.trim();
    if (!name || name === hint.id) return;
    await this.stampAlias(db, entityId, name);
    await this.stampNameKeys(db, entityId, [name]);
    try {
      await db.query(`UPDATE $id SET canonicalName = $name WHERE canonicalName = $refId`, {
        id: new StringRecordId(entityId),
        name,
        refId: hint.id,
      });
    } catch (err) {
      this.logger.warn(`[ingest.participant] naming ${entityId} failed: ${(err as Error).message}`);
    }
  }

  /** Append the newly-seen surface to the reused entity's aliases so the
   *  NEXT mention of it hits the step-2 exact match directly. Best-effort:
   *  a stamp failure never blocks resolution (the reuse already stands). */
  private async stampAlias(db: Surreal, entityId: string, alias: string): Promise<void> {
    try {
      await db.query(`UPDATE $id SET aliases = array::union(aliases ?? [], $add)`, {
        id: recordIdOf('knowledge_entity', entityId),
        add: [alias],
      });
    } catch (err) {
      this.logger.warn(
        `[ingest.code_alias] alias stamp failed on ${entityId}: ${(err as Error).message}`,
      );
    }
  }

  /** Aliases for a freshly-minted entity. Under INGEST_CODE_ALIAS_RESOLUTION
   *  a path-named entity is born carrying its derived symbol alias, so the
   *  later symbol phrasing resolves via the step-2 exact alias match. Flag
   *  off ⇒ exactly the pre-flag `[e.name]`. */
  /**
   * Add the transliteration keys of `names` to an entity, keeping what is
   * already there. Called on every deterministic reuse, which makes the
   * index self-healing: an entity written before migration 0148 gains its
   * keys the first time any of its spellings is seen again, and a brand-new
   * spelling of a known entity is indexed the moment it resolves.
   *
   * NEVER THROWS. This is an index refresh, not the reuse decision — the
   * caller has already chosen the entity, and failing the ingest over a
   * bookkeeping write would trade a working memory for a tidy one.
   */
  private async stampNameKeys(
    db: Surreal,
    entityId: string,
    names: ReadonlyArray<string | undefined>,
  ): Promise<void> {
    const keys = nameKeysFor(names);
    if (keys.length === 0) return;
    try {
      await db.query(
        `UPDATE $id SET nameKeys = array::distinct(array::concat(nameKeys ?? [], $keys))`,
        { id: new StringRecordId(entityId), keys },
      );
    } catch (err) {
      this.logger.warn(
        `[ingest.name_keys] failed to stamp ${keys.join(', ')} on ${entityId}: ` +
          `${(err as Error).message}`,
      );
    }
  }

  /**
   * `{ embedding, embeddingSpaceId }` for a new entity, or `{}` when it
   * cannot be had. The column has existed since the 0001 baseline as "the
   * entity-name/description vector" (0101) and never had a writer; the
   * resolvers that should have read it read `name` facts instead, which
   * the mention path never writes either. This is the writer.
   *
   * Goes through `embedForWrite` so the embedding-space guard applies —
   * a vector from the fallback provider must never land next to vectors
   * from the primary. When that guard refuses (primary still warming up)
   * or there is no embedder at all, the entity is created WITHOUT one:
   * a missing candidate is the failure mode this field existed to fix,
   * and it is strictly better than a failed ingest. The backfill fills
   * the gap later.
   */
  private async embeddingFor(
    name: string,
  ): Promise<{ embedding?: number[]; embeddingSpaceId?: string }> {
    if (!this.embedder) return {};
    try {
      return {
        embedding: await this.embedder.embedForWrite(`name: ${name}`),
        embeddingSpaceId: this.embedder.activeSpaceId(),
      };
    } catch (err) {
      this.logger.warn(
        `[ingest.name_embedding] entity created without one: ${(err as Error).message}`,
      );
      return {};
    }
  }

  private seedAliases(e: { name: string; canonical?: string | undefined }): string[] {
    const aliases = [e.name];
    if (envFlagEnabled(process.env.INGEST_CODE_ALIAS_RESOLUTION)) {
      const symbol = symbolAliasForPath(e.canonical ?? e.name);
      if (symbol !== null && !aliases.includes(symbol)) aliases.push(symbol);
    }
    return aliases;
  }

  /** INGEST_CONFUSABLES_CHECK: log a homoglyph/mixed-script name for review.
   *  RISK SIGNAL ONLY — never blocks, never auto-merges. Off ⇒ no-op. */
  private flagConfusables(name: string): void {
    if (!envFlagNotDisabled(process.env.INGEST_CONFUSABLES_CHECK)) return;
    const risk = analyzeConfusables(name);
    if (!risk.flagged) return;
    // The name and its skeleton are a person's or a thing's name (memory
    // content, ground rule 6): the signal is logged, the text is not.
    this.logger.warn(
      `[ingest.confusables] an entity name is a homoglyph risk ` +
        `(mixedScript=${risk.mixedScript}, hasConfusables=${risk.hasConfusables}) — ` +
        'flagged for review; resolution NOT blocked',
    );
  }

  /**
   * The entity an extractor pin names, or null when the id is stale.
   * A merged row forwards to its survivor.
   */
  private async followKnown(db: Surreal, known: string): Promise<string | null> {
    try {
      const row = await queryFirst<{ id: unknown; mergedInto?: unknown }>(
        db,
        `SELECT id, mergedInto FROM $id`,
        { id: new StringRecordId(known) },
      );
      if (!row) return null;
      return row.mergedInto ? String(row.mergedInto) : String(row.id);
    } catch (err) {
      this.logger.warn(`[entity.known] ${known} unreadable: ${(err as Error).message}`);
      return null;
    }
  }
}
